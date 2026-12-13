# Sprint 3: Roommate swap (US-12 to US-16, US-18)

Goal: a roommate who leaves mid-lease hands their share to a replacement the landlord has approved. The landlord gets a short window to charge damage to the person leaving, and the newcomer pays the leaver through the contract in the same transaction that moves the tokens. The newcomer starts with a clean share.

Status: done 2026-12-13 (T1–T7). All four decisions answered 2026-12-11 (see the log at the end). The contract-size question below was answered at the start of sprint 4: move the views into a `LeaseLens` contract (see [sprint-4-move-out.md](sprint-4-move-out.md)).

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-12 | Departing tenant starts a swap naming the replacement and price | Must | Request stored with incoming wallet and price (default face value); `SwapRequested` event |
| US-13 | Landlord approves or rejects the incoming tenant | Must | Swap can't complete without approval; rejection cancels the request |
| US-14 | Landlord files damage claims against the departing share | Must | Only during the window (3 days); each claim has an amount, description, evidence hash and optional evidence URI |
| US-15 | Newcomer pays the leaver through the contract, tokens move in the same transaction | Must | Payment and token move are atomic; claims come off the leaver's payout |
| US-16 | Newcomer starts with a clean share | Must | Earlier claims don't attach to the new holder; no claims against the old share after completion |
| US-18 | Departing tenant cancels the swap before it completes | Could | Allowed until the newcomer pays |

US-17 (dispute a swap-time claim) moves to the disputes sprint, with US-23/24, because it needs the arbitrator flow. Until then, swap claims go straight to the landlord at completion.

## Proposed roadmap after this sprint

| Sprint | Stories |
| --- | --- |
| 3 (this one) | Roommate swap: US-12 to US-16, US-18 |
| 4 | Move-out and redemption: US-19 to US-22 |
| 5 | Disputes and admin: US-17, US-23, US-24, emergency pause |
| 6 | Dashboard: US-10 and the UI parts held back so far (sprint 1 T7, US-07 "visible in the UI") |

This moves the arbitrator's first on-chain action from sprint 4 to sprint 5.

## Decisions

1. **Contract size: switch to OpenZeppelin `Clones` now?** Answered: switch now, as T1. The factory carries a full copy of `LeaseEscrow` and is at 14.4 KB of the 22 KB budget. The swap should add about 4–5 KB and sprint 4 about as much again, so the factory will go over during sprint 4 at the latest.
   - **(Recommended) Switch at the start of this sprint (T1).** `LeaseEscrow` is deployed once as an implementation. Each lease becomes a 45-byte EIP-1167 clone that calls `initialize(...)` instead of a constructor (`ERC20Upgradeable` from `@openzeppelin/contracts-upgradeable` 5.6.1). The factory shrinks to a few KB, and `LeaseEscrow` gets the full 24 KB to itself. Creating a lease costs less gas (measured in T1: 658k instead of 2.24M), which matters on Sepolia. A clone is **not** an upgradeable proxy: there is no admin and no way to change a lease's code after creation. Etherscan recognises clones and links them to the verified implementation, so leases no longer need verifying one by one.
   - **Wait until the size test fails.** Less work now, but the refactor then lands in the middle of the move-out work, with more tests to port.
2. **Swap price floor.** Answered: at least face value. The newcomer pays the agreed price; claims come out of that payment before the leaver gets the rest.
   - **(Recommended) Price must be at least the share's face value** (no ceiling). Claims are capped at the share, so they always fit inside the payment. A leaver can't dodge damage claims by putting a low price on-chain and taking the rest in cash.
   - **Any price; claims capped at the price.** More freedom, but a $0 price makes the claim window pointless.
3. **Rounding a deduction spread across shares (US-20, needed in sprint 4).** Answered: round each tenant's part down. $100 across 333.34 / 333.33 / 333.33 doesn't split into whole cents.
   - **(Recommended) Round each tenant's part down.** Simplest code, no tie-break rule, and errs toward the tenant, as NY law does. The landlord recovers at most 4 cents less than filed (one per extra tenant), and the statement shows both the filed and the applied amounts.
   - **Exact total: the leftover cent goes to the largest share, ties to the lowest slot.** What sprint 1 suggested. The landlord gets the exact amount, at the cost of a tie-break rule to test and explain.
4. **Roadmap.** Answered: the sprint split above stands.

## Design (assuming the recommended options)

### Flow

```
departing tenant      requestSwap(incoming, price)        → Requested    US-12
landlord              approveSwap(slot)                   → Approved; claim window opens (3 days)   US-13
   or                 rejectSwap(slot)                    → request deleted                         US-13
landlord              fileSwapClaim(slot, amount, description, evidenceHash, evidenceURI)   during the window    US-14
landlord (optional)   closeClaims(slot)                   → window ends early
incoming tenant       approve(lease, price) on the coin, then completeSwap(slot)   after the window  US-15/16
departing tenant      cancelSwap(slot)                    → any time before completion              US-18
```

### Storage on `LeaseEscrow`

```solidity
enum SwapStatus { None, Requested, Approved }
struct Swap {
    address incoming;
    uint256 price;          // stablecoin units, whole cents, >= the slot's share
    SwapStatus status;
    uint64 claimsCloseAt;   // approval time + SWAP_CLAIM_WINDOW, or now if closed early
    uint256 claimsTotal;    // <= the slot's share
}
mapping(uint256 slot => Swap) swaps;
mapping(address => bool) isIncoming;   // one open swap per incoming wallet
```

Each claim's amount, description, evidence hash and evidence URI go only in the `SwapClaimFiled` event (readable on Etherscan); storage keeps only the running `claimsTotal`. Evidence follows the move-in report's shape (sprint 1, decision 7): the SHA-256 hash is the proof, and the URI (e.g. `ipfs://…`, may be empty) only tells the UI where to fetch the file. Sprint 4 deductions use the same shape, so a later evidence locker needs no contract change (see [backlog.md](backlog.md)). A completed or cancelled swap is deleted, so a slot can swap again later.

### Where the money goes

`completeSwap` pulls from the newcomer straight to the two recipients: `price − claimsTotal` to the leaver and `claimsTotal` to the landlord. The lease never holds swap money, so the sprint 2 invariant (`coin balance == fundedAmount == totalSupply × CENT`) is unchanged. The deposit stays in the lease, and the leaver's tokens move to the newcomer through the internal `_transfer`. Public `transfer` stays blocked (US-11). The slot's tenant becomes the newcomer, the slot stays paid, and nothing about earlier claims is recorded against the new holder (US-16).

### Rules

| Function | Rule | Error |
| --- | --- | --- |
| all | lease is `Active` | `WrongState` |
| `requestSwap` | caller is a current tenant; their slot has no open swap | `NotTenant`, `SwapExists` |
| `requestSwap` | incoming is not zero, the landlord, the arbitrator, a current tenant, or in another open swap | `InvalidTenant` |
| `requestSwap` | price is whole cents and at least the slot's share | `NotWholeCents`, `PriceTooLow` |
| `approveSwap` / `rejectSwap` | landlord only; swap is `Requested` | `NotLandlord`, `WrongSwapStatus` |
| `fileSwapClaim` | landlord only; swap `Approved`; before `claimsCloseAt` | `ClaimWindowClosed` |
| `fileSwapClaim` | nonzero whole cents; description not empty; evidence hash nonzero (URI may be empty); `claimsTotal + amount <= share` | `ZeroAmount`, `NotWholeCents`, `EmptyDescription`, `ZeroHash`, `ClaimsExceedShare` |
| `closeClaims` | landlord only; swap `Approved`; window still open; sets `claimsCloseAt` to now | `WrongSwapStatus`, `ClaimWindowClosed` |
| `completeSwap` | caller is the named incoming; swap `Approved`; at or after `claimsCloseAt` | `NotIncoming`, `ClaimWindowOpen` |
| `cancelSwap` | caller is the departing tenant of that slot; swap exists | `NotTenant`, `WrongSwapStatus` |

`completeSwap` and anything that moves money is `nonReentrant` and follows checks → effects → interactions.

### Events

```solidity
event SwapRequested(uint256 indexed slot, address indexed departing, address indexed incoming, uint256 price);
event SwapApproved(uint256 indexed slot, uint64 claimsCloseAt);
event SwapRejected(uint256 indexed slot);
event SwapCancelled(uint256 indexed slot);
event SwapClaimFiled(uint256 indexed slot, uint256 amount, string description, bytes32 evidenceHash, string evidenceURI);
event SwapClaimsClosed(uint256 indexed slot, uint64 closedAt);
event SwapCompleted(uint256 indexed slot, address indexed departing, address indexed incoming, uint256 paidToDeparting, uint256 paidToLandlord);
```

### Reads for the UI

`swapOf(slot)` returns the swap, and `termsFor(account)` gains the caller's open swap (as leaver or incoming), so the dashboard can show "waiting for landlord", "claim window ends in 2 days" and so on.

## Tasks, in order

- [x] **T1 Clones refactor (decision 1).** `LeaseEscrow` becomes an implementation with `initialize`; `LeaseFactory` takes its address and clones it. All 90 existing tests port unchanged in behaviour; new tests that the implementation can't be initialized and a clone can't be initialized twice. Deploy scripts updated. Done 2026-12-11: `LeaseEscrow` uses `ERC20Upgradeable` (`@openzeppelin/contracts-upgradeable` 5.6.1) and `ReentrancyGuardTransient`, which needs no setup in a clone. Its former immutables are packed storage. `LeaseFactory(stablecoin, implementation)` clones and initializes in one transaction. Tests that built a lease outside the factory (any landlord or coin, the reentrancy mocks) now initialize their own clone through `test-helpers/deploy.ts`. 4 new tests in `test/LeaseFactory.ts` (94 total): leases are 45-byte EIP-1167 clones, the implementation and a lease can't be initialized again, and leases don't share state. Sizes after: `LeaseEscrow` 11.2 KB, `LeaseFactory` 2.3 KB. Creating the sample lease: 658k gas, down from 2.24M. `deploy.ts` and `deploy-sepolia.ts` deploy the implementation and record it as `LeaseEscrow`. `verify-sepolia.ts` verifies it, drops the per-lease `LEASE=` option, and refuses the old-format `sepolia.json`. The Sepolia contracts are still the pre-clone set until T7.
- [x] **T2 Request and cancel (US-12, US-18).** `requestSwap`, `cancelSwap`, `swapOf`. Done 2026-12-13: `SwapStatus` and `Swap` live in `LeaseTypes.sol`, with the struct packed so incoming, status and `claimsCloseAt` share a slot. `requestSwap` returns the caller's slot, which identifies the swap from then on; `cancelSwap(slot)` deletes the swap and frees the incoming wallet. New errors: `SwapExists`, `PriceTooLow(price, share)`, `WrongSwapStatus`. A price of 0 reverts `PriceTooLow`. 12 tests in `test/Swap.ts` (106 total); removing the one-swap-per-wallet check or the release on cancel each fails a test. Sizes after: `LeaseEscrow` 12.7 KB, `LeaseFactory` 2.3 KB. For sprint 4: move-out has to cancel any open swaps when the lease leaves `Active`.
- [x] **T3 Landlord approval (US-13).** `approveSwap`, `rejectSwap`; approval opens the claim window. Done 2026-12-13: approval sets `claimsCloseAt` to the approval time + 3 days and emits `SwapApproved(slot, claimsCloseAt)`. Rejection deletes the request through `_clearSwap`, now shared with `cancelSwap`, and emits `SwapRejected`. Only a `Requested` swap can be approved or rejected, so the landlord can't reject after approving; the departing tenant can still cancel, before or after the window closes. 6 tests added to `test/Swap.ts` (18 there, 112 total); allowing a reject after approval, or not setting the window, each fails a test. The swap tests now give each tenant their share from the faucet per lease, since every test funds a new one. Sizes after: `LeaseEscrow` 13.4 KB.
- [x] **T4 Damage claims (US-14).** `fileSwapClaim`, `closeClaims`. Done 2026-12-13: `fileSwapClaim(slot, amount, description, evidenceHash, evidenceURI)` adds to `claimsTotal`, and the `SwapClaimFiled` event is the itemized record; storage keeps no per-claim data. Two additions to the design: a claim needs a non-empty description (an itemized deduction says what it is for, `EmptyDescription`), and `closeClaims` emits `SwapClaimsClosed(slot, closedAt)` so the UI sees the early close. The two functions share an `_openClaimWindow` check. 10 tests added to `test/Swap.ts` (28 there, 122 total), including claims at one second before the close and at it; an off-by-one in the share cap or the window, or dropping the evidence-hash check, each fails a test. Sizes after: `LeaseEscrow` 14.4 KB.
- [x] **T5 Atomic completion (US-15, US-16).** `completeSwap`: payout split, token move, slot handover, reentrancy test. Done 2026-12-13: checks run in the order status (`WrongSwapStatus`), caller (`NotIncoming`), window (`ClaimWindowOpen(claimsCloseAt)`). The swap is cleared and the slot handed over (tenant, index, share tokens through the internal `_transfer`) before the coin moves; then the newcomer's payment goes straight to the leaver and the landlord, and a zero amount is skipped. The slot stays paid, and the lease's coin balance and the invariant don't change. `SwapCompleted` reports both payouts. `ReentrantTenant` gained two attacks, run when the coin calls a departing contract tenant back while paying it: re-entering `completeSwap` (stopped by the guard) and listing the slot it is selling (`requestSwap` has no guard, so only the handover-first order stops it). 14 tests added to `test/Swap.ts` (42 there, 136 total). Removing the guard, handing over after paying, ignoring claims in the payout, an off-by-one at the window, or not moving the tokens each fails a test. Sizes after: `LeaseEscrow` 15.2 KB.
- [x] **T6 Reads.** Swap info in `termsFor`; size check. Done 2026-12-13: `LeaseTerms` gains `mySwap`, `mySwapSlot` and `isIncoming`, so the departing tenant and the incoming one both see the swap from their side; anyone else sees status None. To find an incoming wallet's slot, the one-swap-per-wallet map now stores slot + 1 (`_incomingSlotPlusOne`) instead of a flag. 4 tests added to `test/Swap.ts` (46 there, 140 total), using slot 1 so a slot mix-up shows; recording the wrong slot or never setting `isIncoming` each fails a test. Size: `LeaseEscrow` 15.8 KB of the 22 KB budget, up 4.6 KB across the sprint. Optimizer `runs: 1` instead of 200 saves only 288 bytes. See the open question below.
- [x] **T7 Sepolia redeploy.** New implementation, factory and a sample lease with your MetaMask tenant and arbitrator addresses; verify on Etherscan. Done 2026-12-13: MockUSDC `0x12D8…A9a0`, the `LeaseEscrow` implementation `0x6579…801a` and `LeaseFactory` `0xeA9E…0D18` deployed at block 12329835 and verified, with all 6 post-deploy checks passing. New `scripts/sample-lease-sepolia.ts` (`npm run sample:sepolia`) tops each tenant up to 0.02 ETH and 2,000 MockUSDC, sending only the shortfall, then creates a $1,500 lease split between the tenants when `ARBITRATOR` is set, checks it and records it. Both tenants (`0x5fa0…89C0`, `0xd1dE…D0F3`) are topped up. Sample lease id 0 at `0x889F…74B8` (arbitrator `0x35Be…7D5C`), created through the factory for 2.74M gas, with all 7 post-creation checks passing; it waits in `Funding` for the tenants to fund from MetaMask. Gas: Sepolia runs Glamsterdam (EIP-8037 state-creation repricing), so deployments cost about 6.5–7× the local chain's figure (`LeaseEscrow` 25.4M gas on Sepolia vs 3.58M locally). Our contracts hardcode no gas, so nothing breaks, but local gas figures understate Sepolia's.

## Test plan

US-12
- a tenant requests a swap: stored, `SwapRequested` emitted
- a second request on the same slot reverts `SwapExists`; a stranger reverts `NotTenant`
- an incoming wallet that is zero, the landlord, the arbitrator, a tenant, or in another open swap reverts `InvalidTenant`
- a price below the share reverts `PriceTooLow`; a price above it is fine; a non-cent price reverts
- requesting on a lease that isn't `Active` reverts `WrongState`

US-13
- only the landlord can approve or reject
- `completeSwap` before approval reverts
- rejection deletes the request; the tenant can request again

US-14
- claims during the window are recorded; `SwapClaimFiled` carries the description, hash and URI
- a claim with an empty URI is accepted
- a claim at `claimsCloseAt` reverts `ClaimWindowClosed`; `closeClaims` ends the window early
- total claims above the share revert `ClaimsExceedShare`; zero amount or zero hash revert

US-15
- after the window, the newcomer completes: leaver gets `price − claims`, landlord gets `claims`, tokens move, slot shows the newcomer
- only the named incoming can complete; completing during the window reverts `ClaimWindowOpen`
- a short allowance or balance reverts and nothing moves
- the invariant holds before and after; the lease's coin balance doesn't change
- reentrancy through a hooked coin is blocked

US-16
- after completion, the old swap is gone and `fileSwapClaim` on that slot reverts
- the newcomer can redeem (sprint 4) and swap again like any tenant; the leaver is no longer a tenant
- the leaver's `transfer` of tokens still reverts (US-11 holds)

US-18
- the leaver cancels while `Requested` or `Approved`; claims filed so far are dropped
- someone else can't cancel; cancel after completion reverts

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-12-11 | Contract size | Switch to OpenZeppelin `Clones` now (T1); leases are EIP-1167 clones of one `LeaseEscrow` implementation |
| 2026-12-11 | Swap price floor | Price must be at least the share's face value; claims are capped at the share |
| 2026-12-11 | Rounding a deduction across shares (sprint 4) | Round each tenant's part down; the statement shows filed and applied amounts |
| 2026-12-11 | Roadmap | 4 move-out (US-19–22), 5 disputes and admin (US-17, US-23, US-24, pause), 6 dashboard (US-10) |

## Open questions

1. **`LeaseEscrow` size for sprints 4 and 5.** It is at 15.8 KB of the 22 KB budget after the swap added 4.6 KB. Move-out with deductions (sprint 4) and disputes with pause (sprint 5) are likely to add about as much each, which would pass 22 KB during sprint 5 and could pass the 24 KB hard limit (EIP-170). Lowering optimizer `runs` saves only 288 bytes. Options to decide at the start of sprint 4:
   - Move the read-only views (`termsFor`, `getTenants`, `swapOf`, ...) into a separate lens contract that reads the lease. Frees some space; the UI calls the lens.
   - Put the dispute and deduction logic in an external library, deployed once and called by every clone. Frees the most space, at a little gas per call.
   - Leave it until the size test fails, then decide. Riskier: the refactor lands mid-sprint, as the Clones decision noted.

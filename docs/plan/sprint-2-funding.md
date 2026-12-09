# Sprint 2: Funding (US-06 to US-09)

Goal: tenants pay their shares into the lease, receive share tokens they can't sell, and the lease activates once fully funded. Anyone who backs out (cancel, walk-away, missed deadline) gets 100% back. The sprint ends with the first Sepolia deploy.

Status: done 2026-12-09, T1–T9 complete. The "visible in the UI" half of US-07 waits for the dashboard (US-10), like sprint 1 T7. All decisions answered 2026-12-09 (see the log at the end).

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-06 | Tenant deposits their share in stablecoin | Must | Exact share amount required; a second deposit from the same wallet is rejected |
| US-07 | Tenant receives share tokens equal to what they paid | Must | Tokens minted 1:1 with the amount deposited; visible in the wallet and UI |
| US-08 | Lease activates once fully funded | Must | State moves to `Active` when total funded = deposit; `LeaseActivated` event |
| US-09 | Refund if the lease isn't fully funded by the deadline | Should | After the funding deadline, each depositor can withdraw and their tokens are burned |
| US-11 | Share tokens can't be transferred outside the swap | Must | Ordinary transfers revert; only the escrow's own swap path (sprint 3) can move them |
| US-25 *(refunds)* | Paid tenants get their money back after a cancel | Must | Each paid tenant withdraws 100%; tokens burned |
| US-26 *(refunds)* | A paid tenant who walks away gets their money back | Must | 100% refunded in the same transaction; tokens burned |

US-11 is pulled forward from "During the lease". Minting tokens in US-07 without blocking transfers would leave a window where deposit claims can be sold.

Carried over from sprint 1: the test that the move-in report locks at the first deposit (US-05).

## Decisions

1. **Share token design.** Answered: the lease is the ERC-20. The research doc allows either form.
   - **(Recommended) The lease contract is itself an ERC-20 with 2 decimals.** One token unit = $0.01, so a $600 share shows as "600.00" in MetaMask after importing the lease address. No separate token contract and no cross-contract permissions. The token is named "Lease #0 Deposit Share" with symbol `DEP0`.
   - **One ERC-1155 for all leases, token ID = lease ID.** This matches the doc's first suggestion and keeps each lease smaller. But MetaMask shows ERC-1155 only as NFTs with raw counts (60000 for $600), which weakens "visible in the wallet". It also needs a permission link between the token and each lease.
2. **Missed funding deadline (US-09).** Answered: both. Anyone (admin, landlord, a tenant) can call `expireFunding()` once the deadline has passed, and a tenant's `withdrawRefund()` also closes the lease if nobody has yet. Nobody depends on the admin, and the admin still can't touch funds.
   - **(Recommended) The first `withdrawRefund()` after the deadline moves the lease to `Cancelled` automatically** and emits `FundingExpired`. Tenants make one call, and nobody has to "close" the lease first.
   - **An explicit `expireFunding()`** that anyone can call, followed by `withdrawRefund()`.
3. **Paying in one or two transactions.** Answered: two.
   - **(Recommended for now) Two transactions:** `approve` on the coin, then `fund()`. This is standard and works with any ERC-20.
   - **Add EIP-2612 `permit` to MockUSDC** so `fundWithPermit()` is one transaction. Real USDC supports permit, so this is realistic. Marked Could.
4. **Sepolia wallets.** Answered: separate MetaMask accounts. The admin can be the landlord's account. The arbitrator needs only an address until disputes (sprint 4), so it needs no ETH yet. Minimum for this sprint: landlord/admin + 2–3 tenants with Sepolia ETH, plus 1 arbitrator address.

## Design (assuming the recommended options)

### New state and storage on `LeaseEscrow`

```
is ERC20 (decimals 2), ReentrancyGuard
mapping(uint256 slot => bool) paid;       // per slot, since walk-away can refill a slot
uint256 fundedAmount;                     // already exists; now actually moves
bool reportLocked;                        // set at the first deposit, never cleared
```

Payment is tracked per slot, not per address, because a slot's tenant can change after a walk-away. A refilled slot starts unpaid.

### Functions

```solidity
function fund() external;              // US-06/07/08: pull exactly my share, mint tokens, maybe activate
function expireFunding() external;     // US-09: anyone, once the deadline has passed and the lease isn't full
function withdrawRefund() external;    // US-09/25: after a cancel or a missed deadline (expires first if needed)
// walkAway() (sprint 1) now refunds in the same call if the caller has paid
// transfer / transferFrom / approve: always revert TransfersDisabled (US-11)

event Funded(address indexed tenant, uint256 slot, uint256 amount);
event LeaseActivated(uint256 depositTotal);
event FundingExpired(uint256 fundedAtExpiry);
event Refunded(address indexed tenant, uint256 amount);
```

### Rules

| Function | Rule | Error |
| --- | --- | --- |
| `fund` | state is `Funding` | `WrongState` |
| `fund` | `block.timestamp < fundingDeadline` | `FundingClosed` |
| `fund` | caller is a current tenant | `NotTenant` |
| `fund` | this slot hasn't paid | `AlreadyPaid` |
| `fund` | pulls exactly the slot's share via `safeTransferFrom`; a short allowance or balance reverts | (coin's own error) |
| `fund` | mints `share / CENT` tokens; when `fundedAmount == depositTotal`, state becomes `Active` | |
| `walkAway` | if paid: burn tokens, `fundedAmount -= share`, send the share back | |
| `expireFunding` | state is `Funding` and `block.timestamp >= fundingDeadline`; moves to `Cancelled`, emits `FundingExpired` | `WrongState`, `FundingStillOpen` |
| `withdrawRefund` | state is `Cancelled`, or `Funding` past the deadline (which expires it first) | `WrongState` |
| `withdrawRefund` | caller paid and hasn't been refunded | `NothingToRefund` |
| `fillSlot` | also requires `block.timestamp < fundingDeadline` | `FundingClosed` |
| token | `transfer`, `transferFrom` and `approve` always revert | `TransfersDisabled` |

Every function that moves money is `nonReentrant` and follows checks → effects → interactions: state and balances update before the coin transfer.

### Invariant

At every point: `stablecoin.balanceOf(lease) == fundedAmount == totalSupply() * CENT`. Every test that moves money checks it.

### Contract size

The ERC-20 adds about 3 KB to `LeaseEscrow`, and the factory carries a copy of it. Sprint 1 ended at 10 KB for the factory (limit 24 KB). A test will fail if the factory goes over 22 KB. If it does, switch to OpenZeppelin `Clones` plus `@openzeppelin/contracts-upgradeable` (`ERC20Upgradeable`), with an `initialize` function instead of the constructor.

## Tasks, in order

- [x] **T1 Share token (US-07, US-11).** `LeaseEscrow is ERC20`, 2 decimals, name and symbol from the lease ID; `transfer`, `transferFrom` and `approve` revert. Done 2026-12-09: 4 tests in `test/ShareToken.ts`. Sizes after: `LeaseEscrow` 5.6 KB, `LeaseFactory` 11.2 KB.
- [x] **T2 `fund()` (US-06, US-07).** SafeERC20 pull of the exact share, per-slot paid flag, mint, `Funded` event, `ReentrancyGuard`. Done 2026-12-09: also `hasPaid(account)`, `myPaid` in `termsFor`, and a third `paid[]` array from `getTenants`. 15 tests in `test/Funding.ts`, each money test checking the invariant. Sizes after: `LeaseEscrow` 7.6 KB, `LeaseFactory` 13.3 KB.
- [x] **T3 Activation (US-08).** The last deposit moves the lease to `Active` and emits `LeaseActivated`. Done 2026-12-09: inside `fund()`, before the coin transfer. 4 tests added to `test/Funding.ts` (now 18).
- [x] **T4 Refunds for walk-away and cancel (US-26, US-25).** Refund inside `walkAway`; `withdrawRefund` after `cancelLease`; burn tokens. Walk-away half done in T2. Done 2026-12-09: `withdrawRefund` with a `Refunded` event; reentrancy tested with two test-only mocks (`HookCoin` calls the recipient back on transfer, `ReentrantTenant` tries to take the refund twice). Removing the guard makes the test fail, and the check-effects order still blocks the second refund. 8 tests in `test/Refunds.ts`.
- [x] **T5 Deadline refund (US-09).** `expireFunding()` for anyone after the deadline; `withdrawRefund` past the deadline also expires the lease; `fund` and `fillSlot` closed after the deadline. Done 2026-12-09: also a `fundingExpired()` view so the UI can show an expired lease before anyone closes it. After the deadline a tenant can still walk away and the landlord can still cancel; both just refund. 10 tests in `test/Deadline.ts`. Sizes after: `LeaseEscrow` 8.6 KB, `LeaseFactory` 14.4 KB.
- [x] **T6 Carry-over test (US-05).** The move-in report can't change after the first deposit. Done in T2: one-way `reportLocked` flag set by `fund()`; 2 tests in `test/Funding.ts`.
- [x] **T7 Size guard.** A test fails if `LeaseFactory` exceeds 22 KB. Done 2026-12-09: `test/ContractSize.ts` checks both contracts against the 22 KB budget and the 49,152-byte init-code limit (EIP-3860), and names the size in the failure message. Checked that it fails with a 10 KB budget.
- [x] **T8 Sepolia deploy.** A `scripts/deploy-sepolia.ts` script with a preflight check of `.env` and the chain ID, plus contract verification on Etherscan (`@nomicfoundation/hardhat-verify`) so the TA can read the contracts on the block explorer. Needs your test wallet(s) and an RPC URL. Done 2026-12-09: `npm run deploy:sepolia` checks `.env`, the key format, the chain ID and the balance (2x the estimated cost) before sending anything, and refuses to overwrite `deployments/sepolia.json` unless `REDEPLOY=1`. It deploys MockUSDC and LeaseFactory, runs 4 post-deploy checks, records the addresses, then verifies on Etherscan with retries (`npm run verify:sepolia` retries verification alone, and `LEASE=<address>` verifies a lease). Deployed at block 12305053: MockUSDC `0xa87fF367777f2Ec79ffbFd53faa0f5026048E981`, LeaseFactory `0x951b0aD27393d2EA0ab419e1f9B85B3510B14993`, both verified, about 0.026 Sepolia ETH. No sample lease yet: it needs the tenant and arbitrator MetaMask addresses.
- [x] **T9 Update the local deploy script.** The sample tenants fund the sample lease, so it starts `Active`. Done 2026-12-09: each tenant approves and pays its share in `scripts/deploy.ts`, and the post-deploy checks grew from 7 to 10 (state Active, lease holds $1,500, funded amount, t1 holds 600.00 share tokens, t3 has $550 left).

## Test plan

US-06
- a tenant funds exactly their share: the lease's coin balance and `fundedAmount` go up by the share
- a second `fund` from the same tenant reverts `AlreadyPaid`
- a stranger, the landlord and the arbitrator can't fund (`NotTenant`)
- funding without enough allowance or balance reverts, and nothing changes
- `fund` at `fundingDeadline - 1` works; at `fundingDeadline` it reverts `FundingClosed`
- `fund` reverts on a cancelled lease

US-07
- tokens minted = share / CENT (600.00 → 60000 units, shown as 600.00 with 2 decimals)
- `balanceOf`, `totalSupply`, `name`, `symbol` and `decimals` are correct
- the 333.34 / 333.33 / 333.33 split mints 33334 / 33333 / 33333

US-08
- the lease stays `Funding` until the last share arrives, then becomes `Active` with `LeaseActivated`
- after activation, `fund`, `walkAway`, `cancelLease`, `fillSlot` and `withdrawRefund` all revert
- a refilled slot must pay before the lease can activate

US-11
- `transfer`, `transferFrom` and `approve` revert `TransfersDisabled` for any holder

US-25 / US-26 / US-09 refunds
- a paid tenant walks away: refunded 100%, tokens burned, `fundedAmount` back down, slot reopens
- an unpaid tenant walks away: no transfer, `refunded = 0` (sprint 1 behaviour still holds)
- after `cancelLease`, each paid tenant withdraws 100%; a second withdrawal reverts `NothingToRefund`
- an unpaid tenant can't withdraw anything
- after the deadline (lease not full), the admin, landlord or a stranger can call `expireFunding`; before the deadline it reverts `FundingStillOpen`
- if nobody expired it, the first `withdrawRefund` emits `FundingExpired` and moves the lease to `Cancelled`; the others still withdraw
- before the deadline on a lease still `Funding`, `withdrawRefund` reverts
- reentrancy: a malicious coin that calls back into the lease during a refund is blocked (test-only mock)
- the invariant holds after every step

US-05 carry-over
- `setMoveInReport` reverts `ReportLocked` after the first deposit
- it stays locked even if that payer walks away and is refunded (one-way `reportLocked` flag replaces the `fundedAmount == 0` check)

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-12-09 | Closing a lease that missed its deadline | Both: anyone can call `expireFunding()`, and `withdrawRefund()` also expires it |
| 2026-12-09 | Share token design | The lease contract is an ERC-20 with 2 decimals |
| 2026-12-09 | One or two transactions to pay | Two (`approve`, then `fund`); `permit` maybe later |
| 2026-12-09 | Sepolia wallets | Separate MetaMask accounts; arbitrator needs no ETH until sprint 4 |
| 2026-12-09 | Report lock after the only payer walks away | Stays locked (one-way flag) |
| 2026-12-09 | Landlord extends the funding deadline | No; cancel and create a new lease instead |

## Open questions

None right now.

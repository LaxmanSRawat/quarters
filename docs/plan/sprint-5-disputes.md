# Sprint 5: Disputes and admin (US-17, US-23, US-24, emergency pause)

Goal: a tenant who thinks a move-out deduction is wrong disputes their part of that line, and a departing roommate disputes swap-time damage claims. Only the contested amount is locked; everything else pays out as before. The arbitrator named at lease creation splits each locked amount between the landlord and the tenant. If the arbitrator never decides, the tenant gets the amount back after 30 days. Separately, the platform admin can pause new lease creation in an emergency without touching any existing lease.

Source of the stories: the "Prior Art & Design Research" doc, sections *User stories → 3. Roommate swap* (US-17) and *6. Redemption and disputes* (US-23, US-24), and the *Platform admin (Could)* line.

Status: done 2026-12-13 (T1–T8). All four decisions answered 2026-12-13 with the recommended options (see the log at the end).

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-17 | Departing tenant disputes a swap-time damage claim | Should | Disputed amount is locked for the arbitrator; the rest is paid out |
| US-23 | Tenant disputes a specific deduction, so only the contested amount is held back | Should | Only that line's amount is locked; undisputed funds stay redeemable |
| US-24 | Arbitrator splits a disputed amount between landlord and tenant | Should | Only the arbitrator can call it; split must equal the locked amount; funds released; `DisputeResolved` event |
| Admin | Platform admin pauses new lease creation in an emergency | Could | Only the factory owner; `createLease` reverts while paused; existing leases and their funds are untouched |

Carried over:
- Sprint 4 decision 1: if the dispute code doesn't fit the 22 KB budget, move it into a library. `LeaseEscrow` starts this sprint at 17,578 bytes, with 4,950 bytes left.
- Sprint 4 open question 1 (tenants who never redeem) stays open. This sprint's timeout covers disputes only.

## Decisions

Each decision lists its options, with the recommended one first. The one chosen is in the log at the end.

1. **Until when can a tenant dispute a deduction, and when does the landlord collect?** Today the landlord collects at day 14, so a line filed on day 13 leaves no time to dispute it.
   - **(Recommended) 7 more days.** Tenants may dispute until `DISPUTE_WINDOW` (7 days) after the deduction window closes, and `collectDeductions` opens only then. Tenants still redeem at day 14 (NY law). The landlord's undisputed money waits up to 7 extra days.
   - **Inside the 14-day window only.** Collection timing is unchanged, but a line filed at the last minute can't be disputed in practice.
2. **A deduction line spread across several roommates: who disputes what?**
   - **(Recommended) Each tenant disputes their own part.** Only that part is locked, and the arbitrator splits it between the landlord and that one tenant.
   - **Any named tenant locks the whole line.** The arbitrator then has to split it across the landlord and several tenants.
3. **Swap claims are stored only as a running total. How does the departing tenant dispute them (US-17)?**
   - **(Recommended) Dispute an amount** up to the claims total, before the newcomer pays, with a reason that names the claim or claims. At completion that amount is paid into the lease and locked; the undisputed claims go to the landlord.
   - **Dispute all claims** with one flag; undisputed claims are held up too.
   - **Store each claim** with an ID and dispute by ID; more gas per claim and more contract space.
4. **What if the arbitrator never decides?** Without a rule the locked money stays in the lease forever and the lease never settles.
   - **(Recommended) The tenant gets it after 30 days.** After `ARBITRATION_WINDOW` (30 days) from the lock, anyone can release the locked amount to the tenant. The landlord picked the arbitrator, so the landlord bears the risk, much as a landlord who misses the 14-day deadline loses the deductions.
   - **No timeout.**
   - **50/50 after 30 days.**

Taken without a question, following the earlier sprints:
- **A ruling pays both sides in the same call** (`resolveDispute` sends the tenant's part and the landlord's part). A ruling pays exactly two known parties, so the reason for pull payments elsewhere (one bad address blocking a loop over many tenants, sprint 1 decision 10) doesn't apply, and "funds released" happens in one transaction. `nonReentrant`, checks then effects then interactions.
- **The pause lives on `LeaseFactory` only**, through OpenZeppelin `Pausable`. Leases have no admin (sprint 3, decision 1), so a pause can't freeze anyone's deposit.
- **Tenant evidence is optional.** A dispute needs a reason; its evidence hash may be zero, because the tenant's evidence is often the move-in report already on-chain.

## Design

### Flow

```
Move-out deduction (US-23)
tenant, while vacated, before deductionsCloseAt + 7 days   disputeDeduction(line, reason, evidenceHash, evidenceURI)
                                                            → the tenant's part of that line moves from deductionsOwed to disputesLocked
tenants, from deductionsCloseAt                             redeem()             unchanged: undisputed funds stay redeemable
landlord, from deductionsCloseAt + 7 days                   collectDeductions()  only what is not disputed

Swap claims (US-17)
departing tenant, swap Approved, before completion          disputeSwapClaims(slot, amount, reason, evidenceHash, evidenceURI)
incoming tenant                                             completeSwap(slot)
                                                            → leaver gets price − claims; landlord gets claims − disputed;
                                                              the disputed amount is paid into the lease and locked

Ruling (US-24)
arbitrator, within 30 days of the lock                      resolveDispute(id, toTenant, toLandlord)   toTenant + toLandlord == locked
anyone, from 30 days after the lock                         releaseDispute(id)   → all of it to the tenant
```

### Storage on `LeaseEscrow`

```solidity
uint64 constant DISPUTE_WINDOW = 7 days;       // after deductionsCloseAt
uint64 constant ARBITRATION_WINDOW = 30 days;  // after a dispute is locked

enum DisputeKind { Deduction, SwapClaims }
enum DisputeStatus { Open, Resolved, TimedOut }
struct Dispute {                // 2 storage slots
    address tenant;             // who gets the tenant side: the slot's tenant, or the departing tenant
    uint64 openedAt;            // when the amount was locked; the arbitrator decides before openedAt + 30 days
    uint8 slot;
    DisputeKind kind;
    DisputeStatus status;
    uint96 amount;              // locked
    uint96 toTenant;            // what the tenant got; set when it closes
    uint64 line;                // deduction line ID; 0 for swap claims
}
Dispute[] public disputes;                      // dispute ID = index
uint256 public disputesLocked;                  // in open disputes
mapping(uint256 line => uint8 slots) public disputedSlots;   // which slots' parts of a line are disputed
// Swap gains: uint256 disputed;                // amount the leaver disputes, locked at completion
```

### Where the money goes

The funding invariant gains one term:

```
stablecoin.balanceOf(lease) == fundedAmount == totalSupply() × CENT + deductionsOwed + disputesLocked
```

- **Disputing a deduction** moves the tenant's part of the line from `deductionsOwed` to `disputesLocked`. No coin moves. The tenant's token balance doesn't change: the part was burned when the line was filed, and what they redeem is still `share − deducted`. The part is computed the same way as at filing (`amount × share / named shares`, rounded down to whole cents), from the stored line.
- **Completing a disputed swap** pulls the disputed amount from the newcomer into the lease: `fundedAmount` and `disputesLocked` both grow by it.
- **A ruling or a timeout** takes the amount off `disputesLocked` and `fundedAmount` and pays it out. If that empties a vacated lease, it becomes `Settled`. A lease can't settle while a dispute is open, because the locked amount is part of `fundedAmount`.

### Rules

| Function | Rule | Error |
| --- | --- | --- |
| `disputeDeduction` | lease is `Vacated`; before `deductionsCloseAt + DISPUTE_WINDOW` | `WrongState`, `DisputeWindowClosed` |
| `disputeDeduction` | caller is a tenant; reason not empty | `NotTenant`, `EmptyDescription` |
| `disputeDeduction` | the line exists, names the caller's slot, and charged it a nonzero part | `NothingToDispute` |
| `disputeDeduction` | the caller hasn't disputed this line already | `AlreadyDisputed` |
| `collectDeductions` | from `deductionsCloseAt + DISPUTE_WINDOW` (was `deductionsCloseAt`) | `DisputeWindowOpen(closesAt)` |
| `disputeSwapClaims` | lease is `Active`; caller is the slot's tenant; swap is `Approved` | `WrongState`, `NotTenant`, `WrongSwapStatus` |
| `disputeSwapClaims` | nonzero whole cents, at most the claims total; reason not empty; a second call replaces the amount | `ZeroAmount`, `NotWholeCents`, `DisputeExceedsClaims`, `EmptyDescription` |
| `completeSwap` | also pulls `disputed` into the lease and opens a dispute | |
| `resolveDispute` | arbitrator only; dispute `Open`; before `openedAt + ARBITRATION_WINDOW` | `NotArbitrator`, `DisputeNotOpen(id)`, `ArbitrationClosed` |
| `resolveDispute` | `toTenant + toLandlord == amount`; `toTenant` whole cents | `SplitMismatch`, `NotWholeCents` |
| `releaseDispute` | dispute `Open`; at or after `openedAt + ARBITRATION_WINDOW`; anyone | `DisputeNotOpen(id)`, `ArbitrationOpen(deadline)` |
| `LeaseFactory.pause` / `unpause` | owner only | `OwnableUnauthorizedAccount` |
| `LeaseFactory.createLease` | not paused | `EnforcedPause` |

The arbitrator decides disputes only. It has no other power: it can't move undisputed money, act on a lease with no open dispute, or change a ruling.

### Events

```solidity
event DeductionDisputed(uint256 indexed id, uint256 indexed line, uint256 slot, address indexed tenant,
                        uint256 amount, string reason, bytes32 evidenceHash, string evidenceURI);
event SwapClaimsDisputed(uint256 indexed slot, uint256 amount, string reason, bytes32 evidenceHash, string evidenceURI);
event SwapDisputeLocked(uint256 indexed id, uint256 indexed slot, address indexed departing, uint256 amount);
event DisputeResolved(uint256 indexed id, address indexed tenant, uint256 toTenant, uint256 toLandlord);
event DisputeTimedOut(uint256 indexed id, address indexed tenant, uint256 amount);
// LeaseFactory: Paused(address) and Unpaused(address) from OpenZeppelin Pausable
```

### Reads for the UI (in `LeaseLens`)

`termsFor(lease, account)` gains `disputeWindow`, `arbitrationWindow`, `disputesCloseAt` (0 until vacated), `disputeCount`, `disputesLocked` and `myDisputed` (what is locked in the account's open disputes). `mySwap` carries the swap's `disputed` amount. `LeaseLens.getDisputes(lease)` returns every dispute.

## Tasks, in order

- [x] **T1 Pause new leases (admin).** `Pausable` on `LeaseFactory`: `pause`, `unpause`, and `whenNotPaused` on `createLease`. Existing leases keep working while paused. Done 2026-12-13: only the owner can pause or unpause (`OwnableUnauthorizedAccount`). A paused factory reverts `createLease` with `EnforcedPause` and registers nothing. Pausing twice reverts `EnforcedPause`, and unpausing an unpaused factory reverts `ExpectedPause`. A lease created before the pause is funded, vacated and redeemed while the factory is paused. 6 tests in the new `test/Pause.ts`. Removing `whenNotPaused` fails one of them. Size: `LeaseFactory` 2,681 bytes (+353).
- [x] **T2 Dispute a deduction (US-23).** `DISPUTE_WINDOW`, the dispute types and storage, `disputeDeduction`, `collectDeductions` waits for the dispute window, the extended invariant. Done 2026-12-13: `disputeDeduction(line, reason, evidenceHash, evidenceURI)` returns the dispute ID. The part is computed with the same `_part` and `_namedShares` helpers that `_chargeSlots` now uses, so filing and disputing can't round differently. An unknown line, a line that doesn't name the caller, and a part that rounded to 0 all revert `NothingToDispute`. A new public `disputesCloseAt()` (0 until vacated) is used by `disputeDeduction`, `collectDeductions` and the lens; an early `closeDeductions` brings it forward too. `collectDeductions` now reverts `DisputeWindowOpen(closesAt)` until then, so the move-out tests' `closeWindow` helper, their reentrancy setup and the move-out demo wait the extra 7 days before collecting. The sprint 4 timing test now checks both boundaries: redeem at `deductionsCloseAt`, collect at `disputesCloseAt`. 9 tests in the new `test/Disputes.ts`, checking the extended invariant. An off-by-one at the window, not taking the part out of `deductionsOwed`, skipping the slot check or the already-disputed check, or collecting at the old time each fails a test.
- [x] **T3 Arbitrator ruling (US-24).** `resolveDispute` with the split check, payouts, settling, and a reentrancy test. Done 2026-12-13: the checks run in this order: caller (`NotArbitrator`), dispute open (`DisputeNotOpen(id)`, which also covers an unknown ID), deadline (`ArbitrationClosed`), split (`SplitMismatch`), then cents (`NotWholeCents`). The dispute is closed and taken off `disputesLocked` and `fundedAmount` before either payout, and a zero part is skipped. `_settleIfDone` runs after the event, so a ruling that empties a vacated lease settles it. `ReentrantTenant` gained a `ReleaseDispute` attack; a contract tenant paid by a ruling can't re-enter `redeem`. 6 tests plus 3 reentrancy tests. Removing either guard, dropping the cents check, or not settling each fails a test.
- [x] **T4 Dispute swap claims (US-17).** `Swap.disputed`, `disputeSwapClaims`, and `completeSwap` locking the disputed amount. Done 2026-12-13: `completeSwap` pays the leaver `price − claimsTotal` as before, pays the landlord `claimsTotal − disputed`, and pulls the disputed amount from the newcomer into the lease. There it becomes a `SwapClaims` dispute in the leaver's name, with a `SwapDisputeLocked` event. `SwapCompleted` keeps its signature; its `paidToLandlord` now excludes the locked part. Without a dispute nothing changes, and all 46 swap tests pass unchanged. An open swap dispute keeps a vacated lease from settling until it is decided. 6 tests. Ignoring the dispute in the landlord's payout, not adding the locked amount to `fundedAmount`, or dropping the claims-total cap each fails a test.
- [x] **T5 Timeout (decision 4).** `ARBITRATION_WINDOW`, `releaseDispute`, and the arbitrator's deadline. Done 2026-12-13: `releaseDispute(id)` works from `openedAt + 30 days` for any caller, pays the whole amount to the tenant, and marks the dispute `TimedOut` with a `DisputeTimedOut` event. At that same second `resolveDispute` starts reverting, so exactly one of them can act at any time. 3 tests plus the reentrancy test (a contract tenant re-entering `releaseDispute` from its payout). An off-by-one on either side of the deadline fails a test.
- [x] **T6 Reads.** The dispute fields in `termsFor`, `getDisputes`, and a size check. Done 2026-12-13: `myDisputed` is found by scanning the disputes, so a departing tenant who has left the lease still sees their locked swap dispute. 2 tests (29 in `test/Disputes.ts`, 208 in total). Counting closed disputes in `myDisputed` fails one of them. 16 mutations across T1–T6 were each caught by at least one test. Sizes at the end of the contract work: `LeaseEscrow` 21,460 bytes (21.0 KB), up 3,882 bytes over the sprint, with 1,068 bytes left in the 22 KB budget, so the library fallback from sprint 4 wasn't needed. `LeaseLens` 8,423 bytes. `LeaseFactory` 2,681 bytes.
- [x] **T7 Local dispute demo.** `scripts/demo-disputes.ts` on the local chain: a disputed spread line, a ruling, a timeout, a disputed swap claim, and the pause. Done 2026-12-13: `npm run demo:disputes`, which refuses any chain but the local one, like the move-out demo. In lease A, Tenant B disputes a $120.50 line and Tenant C their $33.33 of a $100 spread line. Everyone redeems the undisputed rest on day 14, and the landlord is refused a collect then. The arbitrator gives B $80.50 and the landlord $40, and the landlord collects $66.66 on day 21. Nobody rules on C's dispute, so on day 30 it is released to C. The $1,000 ends as $300.01 / $260.00 / $333.33 / $106.66 and the lease settles. In lease B, Tenant A disputes an $80 claim of $100. The swap pays A $233.34 and the landlord $20 and locks $80, which the arbitrator splits $50 / $30. Then the factory is paused, a new lease is refused, and lease B still vacates. 11 checks pass.
- [x] **T8 Sepolia redeploy.** A new implementation, lens and factory, and a sample lease, all verified on Etherscan. Done 2026-12-13: MockUSDC `0x8Ece…2D64`, the `LeaseEscrow` implementation `0x98ba…c758`, `LeaseFactory` `0x1e58…6162` and `LeaseLens` `0x9625…bCE7` were deployed at block 12330814. All four are verified: Etherscan matched MockUSDC to its earlier verified copy, and the other three verified on the first try. All 9 post-deploy checks passed. They now also check that the factory starts unpaused and the implementation has the 7-day dispute window. The sprint 4 sample lease was checked first: still `Funding` with nothing paid in, so retiring it stranded no money. The new sample lease id 0 is at `0x7d42…A609`, with the same two MetaMask tenants and arbitrator. It was created for 2.75M gas and passed all 8 post-creation checks, including the new "no disputes yet" check. Each tenant was topped up with 2,000 of the new MockUSDC; their ETH was already enough. Read back through the deployed lens, it shows `Funding`, $750 / $750, funding deadline 2026-12-27, lease end 2027-12-13, and windows of 14 days (deductions), 7 days (disputes) and 30 days (arbitration). The factory reads unpaused, and `isLease` is true for the sample lease.

## Test plan

US-23
- a tenant disputes their part of a one-slot line: `deductionsOwed` drops by the part, `disputesLocked` grows by it, and `DeductionDisputed` carries the reason and evidence
- on a spread line over 333.34 / 333.33 / 333.33 with $100, one tenant's dispute locks exactly 33.33; the other parts stay collectable
- the tenant still redeems `share − deducted`, unchanged by the dispute
- a second dispute of the same line by the same tenant reverts `AlreadyDisputed`; another tenant on the line can dispute their own part
- a line that doesn't name the caller, an unknown line, and a stranger all revert
- a dispute at `deductionsCloseAt + 7 days − 1` works; at `+ 7 days` it reverts `DisputeWindowClosed`
- the landlord can't collect before `deductionsCloseAt + 7 days`; afterwards collects only the undisputed deductions
- the invariant holds after every step

US-24
- only the arbitrator can resolve; the landlord, a tenant and a stranger revert `NotArbitrator`
- a split that doesn't add up to the locked amount reverts `SplitMismatch`; a non-cent split reverts
- a ruling pays each side its part, emits `DisputeResolved`, and can't be repeated
- the last ruling of a vacated lease settles it; a lease with an open dispute doesn't settle
- a ruling at `openedAt + 30 days` reverts `ArbitrationClosed`
- reentrancy through a hooked coin on a payout is blocked

US-17
- the departing tenant disputes part of the claims: at completion the leaver gets `price − claims`, the landlord `claims − disputed`, and the lease holds the disputed amount in an open dispute
- disputing more than the claims total, zero, a non-cent amount, before approval, or as anyone other than the departing tenant reverts
- a second dispute call replaces the amount; cancelling the swap drops the dispute with it
- after the ruling, the leaver (no longer a tenant) is paid their part
- a swap dispute left open through move-out keeps the lease from settling until it is decided

Timeout
- `releaseDispute` before 30 days reverts `ArbitrationOpen`; at 30 days anyone can call it and the tenant gets the whole amount
- a released dispute can't be resolved or released again

Admin
- only the owner can pause and unpause; `createLease` reverts `EnforcedPause` while paused and works again after unpause
- an existing lease can still be funded, vacated and redeemed while the factory is paused

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-12-13 | Deduction dispute window | Tenants may dispute until 7 days after the deduction window closes; the landlord collects from then |
| 2026-12-13 | Spread deduction lines | Each tenant disputes only their own part of a line |
| 2026-12-13 | Swap claim disputes | The leaver disputes an amount up to the claims total before completion; it is locked at completion |
| 2026-12-13 | Arbitrator never decides | After 30 days anyone can release the locked amount to the tenant |

## Open questions

1. **Tenants who never redeem** (from sprint 4). Unchanged: their money stays in the lease and it never reaches `Settled`.

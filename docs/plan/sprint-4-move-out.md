# Sprint 4: Move-out and redemption (US-19 to US-22)

Goal: when the tenants move out, the lease enters `Vacated` and a 14-day clock starts. During those 14 days the landlord files itemized deductions, each charged to one roommate or spread across several by share. After the window, each tenant burns their share tokens for their share minus their deductions, and the landlord collects the deductions. If the landlord files nothing in time, everyone gets 100% back. This is the NY GOL § 7-108 rule the project is built around.

Source of the stories: the "Prior Art & Design Research" doc, section *User stories → 4. Move-out*.

Status: done 2026-12-13 (T1–T7). All four decisions answered 2026-12-13 with the recommended options (see the log at the end).

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-19 | Landlord or tenant marks the lease as vacated, so the 14-day clock starts | Must | State moves to `Vacated`; timestamp recorded. If the landlord doesn't act, tenants can trigger it after the lease end date |
| US-20 | Landlord files itemized deductions within 14 days | Must | Each line has an amount, description, evidence hash and which tenant or tenants it applies to; rejected after day 14 |
| US-21 | Tenant gets a full refund if no deductions are filed within 14 days | Must | After day 14 with no deductions, redeem pays 100% |
| US-22 | Tenant redeems tokens for their share minus their deductions | Must | Tokens burned; payout = share − deductions applied to me; protected against reentrancy |

Disputing a deduction (US-23, US-24) and a swap claim (US-17) is sprint 5. Until then a filed deduction is final, as swap claims are now.

Carried over from sprint 3:
- Move-out has to cancel any open swaps when the lease leaves `Active` (sprint 3 T2).
- Rounding a deduction spread across shares: round each tenant's part down (decided 2026-12-11).
- The contract-size question, which is decision 1 below.

## Decisions

Each decision lists its options, with the recommended one first. The one chosen is in the log at the end.

1. **Contract size.** `LeaseEscrow` is at 16,193 bytes (15.8 KB) of the 22 KB budget (22,528 bytes), so 6.3 KB is left. Sprint 3 added 4.6 KB. Move-out is about the same amount of code (vacate, deductions, redeem, collect, reads), so it should end near 20 KB. Disputes and pause in sprint 5 would then pass 22 KB and probably the 24 KB hard limit (EIP-170). Measured today: the read-only views (`termsFor`, `getTenants`, `swapOf`, `hasPaid`, `shareOf`, `isTenant`) take 2.8 KB, and `termsFor` grows every sprint.
   - **(Recommended) Move the views into a `LeaseLens` contract now (T1).** It is deployed once and has functions such as `termsFor(lease, account)`. `LeaseEscrow` keeps a few small getters for the lens to call. This saves about 2.5 KB now, and the move-out fields (deduction totals, redeemable amount, window end) go into the lens instead of the lease. The change only affects reads. There is no UI yet (sprint 6), so the UI needs no rework, and only the read tests move. If sprint 5 still does not fit, move the dispute logic into a library then.
   - **Move the move-out and dispute logic into an external library.** This frees the most space, but the library has to be linked to the clone, the implementation and Etherscan verification, and every call through it costs a little more gas.
   - **Build move-out first and measure after it.** This is less work now. The views are the easiest part to move later, so this is less risky than the Clones refactor was. The cost is that sprint 5 starts with a refactor.
2. **Store each deduction line on-chain, or only a running total per tenant?** US-23 (sprint 5) disputes one line and locks only that line's amount, so the contract has to know the lines by then.
   - **(Recommended) Store each line now:** the amount filed, the amount actually charged after rounding, and which slots it applies to, kept in 1 storage slot. Each slot also keeps a running total. The description, evidence hash and URI go only in the event, as for swap claims. Sprint 5 then refers to a dispute by line ID, and no storage needs migrating. Each line costs about 45k more gas.
   - **Running total per slot only, like swap claims.** This is cheaper now, but sprint 5 has to add line storage and rework how deductions are filed.
3. **When can tenants redeem, and how does the landlord get paid?**
   - **(Recommended) Redemption opens when the 14-day window closes, or earlier if the landlord closes it with `closeDeductions()`.** Each tenant redeems for themselves (pull), and the landlord collects all deductions with one `collectDeductions()`. Nobody redeems while deductions can still arrive, so a deduction spread across shares always reaches everyone it names. Neither side's payout depends on the other doing anything. The early close lets an honest landlord return the money before day 14, which NY law also expects ("remainder due within 14 days").
   - **Redeem at any time after vacating, for what isn't deducted yet.** Tenants get their money faster, but a later deduction can't reach a tenant who has already left, so the landlord would charge the remaining tenants instead.
4. **Who can mark the lease vacated, and when?**
   - **(Recommended) The landlord, any time while `Active`. Any one tenant, at or after `leaseEnd`.** The landlord can record an early move-out (by agreement). Starting the clock early only shortens the landlord's own deduction window. One tenant is enough after the end date, because the clock only protects the tenants. Open swaps are cancelled at that point.
   - **Nobody before `leaseEnd`.** This is simpler, but an early move-out then needs a new lease, or the deposit stays locked until the end date.
   - **After `leaseEnd`, every tenant must agree.** This protects a roommate who is still living in the unit, but one roommate who doesn't respond can block everyone else's refund.

## Design

### Flow

```
landlord (any time) or a tenant (≥ leaseEnd)   vacate()         → Vacated; vacatedAt recorded; open swaps cancelled   US-19
landlord, before vacatedAt + 14 days            fileDeduction(amount, slots, description, evidenceHash, evidenceURI)   US-20
landlord (optional)                             closeDeductions() → window ends early
each tenant, after the window                   redeem()          → burns my tokens, pays share − my deductions        US-21/22
landlord, after the window                      collectDeductions() → pays every deduction filed                       US-20
last payout                                                       → Settled
```

### Storage on `LeaseEscrow`

```solidity
uint64 vacatedAt;              // 0 until vacate
uint64 deductionsCloseAt;      // vacatedAt + DEDUCTION_WINDOW, or earlier if closed
uint256 deductionsOwed;        // charged to tenants, not yet collected by the landlord

struct Deduction {             // one itemized line (US-20); 1 storage slot (128 + 120 + 8 bits)
    uint128 amount;            // what the landlord filed
    uint120 applied;           // what was actually charged: the sum of the rounded-down parts
    uint8 slots;               // bitmask of the slots it applies to (bit i = slot i)
}
Deduction[] deductions;        // line ID = index; sprint 5 disputes by this ID
mapping(uint256 slot => uint256) deducted;   // running total per slot, <= the slot's share
```

### How a deduction is split

A line names one or more slots as a bitmask: `0b001` is slot 0 alone, and `0b111` is all three. A spread line charges each named slot `amount × share / (sum of the named shares)`, rounded down to whole cents (decision 3 of sprint 3). Example: $100 across 333.34 / 333.33 / 333.33 charges 33.33 / 33.33 / 33.33. The line stores `amount = 100.00` and `applied = 99.99`, so the statement shows both the filed and the applied amount. A line naming one slot charges the whole amount to that slot.

When the line is filed, the charged amount is burned from that slot's share tokens. A tenant's token balance then always shows what they will get back: `balance × CENT = share − deducted`.

### Where the money goes

Every coin transfer is a pull. `redeem()` burns all the caller's tokens and pays `balance × CENT`. `collectDeductions()` pays `deductionsOwed` to the landlord once. The funding invariant (sprint 2) becomes:

```
stablecoin.balanceOf(lease) == fundedAmount == totalSupply() × CENT + deductionsOwed
```

It reduces to the sprint 2 form while `deductionsOwed` is 0, so every existing test still checks it unchanged. When `fundedAmount` reaches 0 (every slot has redeemed and the landlord has collected), the lease becomes `Settled`. A lease with no deductions settles at the last redeem.

### Rules

| Function | Rule | Error |
| --- | --- | --- |
| `vacate` | lease is `Active` | `WrongState` |
| `vacate` | caller is the landlord, or a current tenant at or after `leaseEnd` | `NotTenant`, `LeaseNotOver(leaseEnd)` |
| `vacate` | cancels every open swap (emits `SwapCancelled`) and frees the incoming wallets | |
| `fileDeduction` | landlord only; `Vacated`; before `deductionsCloseAt` | `NotLandlord`, `WrongState`, `DeductionWindowClosed` |
| `fileDeduction` | nonzero whole cents; description not empty; evidence hash nonzero (URI may be empty) | `ZeroAmount`, `NotWholeCents`, `EmptyDescription`, `ZeroHash` |
| `fileDeduction` | mask is nonzero and names only existing slots; at least one part is nonzero after rounding | `BadSlots(mask)`, `ZeroAmount` |
| `fileDeduction` | no slot's `deducted` goes above its share | `DeductionsExceedShare(slot, total, share)` |
| `closeDeductions` | landlord only; window still open | `DeductionWindowClosed` |
| `redeem` | `Vacated` and at or after `deductionsCloseAt`; caller holds share tokens | `DeductionWindowOpen(closeAt)`, `NothingToRedeem` |
| `collectDeductions` | landlord only; at or after `deductionsCloseAt`; `deductionsOwed` is nonzero | `DeductionWindowOpen`, `NothingToCollect` |
| swap functions, `fund`, refunds | unchanged: all still require their old state, so after `vacate` they revert `WrongState` | |

`redeem` and `collectDeductions` are `nonReentrant` and follow checks, then effects, then interactions. Deductions burn tokens through the internal `_burn`, and public `transfer` stays blocked (US-11).

A deduction filed after a roommate swap is charged to the slot's current holder, the newcomer. The landlord's chance to charge the person who left was the swap's claim window (US-14/16).

### Events

```solidity
event LeaseVacated(address indexed by, uint64 vacatedAt, uint64 deductionsCloseAt);
event DeductionFiled(uint256 indexed id, uint256 amount, uint256 applied, uint8 slots,
                     string description, bytes32 evidenceHash, string evidenceURI);
event DeductionCharged(uint256 indexed id, uint256 indexed slot, address indexed tenant, uint256 amount);
event DeductionsClosed(uint64 closedAt);
event Redeemed(address indexed tenant, uint256 indexed slot, uint256 amount, uint256 deducted);
event DeductionsCollected(uint256 amount);
event LeaseSettled();
```

### Reads for the UI (in `LeaseLens` under decision 1)

`termsFor(lease, account)` gains `vacatedAt`, `deductionsCloseAt`, `deductionCount`, `deductionsOwed`, `myDeducted` and `myRedeemable`. `LeaseLens.getDeductions(lease)` returns the lines, and the lease's `deductionCount()` and `deductions(id)` return them one at a time. The `DeductionFiled` events carry the text and evidence of each line. Together these make the itemized statement.

### Demo note

The 14-day window and the 3-day swap window are constants (sprint 1, decision 5), so on Sepolia the move-out path takes 14 real days, unless the landlord closes the window early. The "landlord misses the deadline" demo scenario runs on the local chain, where tests and scripts can move time forward.

## Tasks, in order

- [x] **T1 Size work (decision 1).** Move the views into `LeaseLens`. `LeaseEscrow` keeps the getters the lens needs. The tests for `termsFor` and `getTenants` call the lens. The deploy scripts deploy and record the lens. The size test also covers `LeaseLens`. Done 2026-12-13: `termsFor(lease, account)` and `getTenants(lease)` moved to `LeaseLens`, which is stateless and has no owner. The lease gained only `tenantCount()` and `slotAt(i)` (tenant, share, paid). With at most 5 slots, the lens finds an account's slot and swap by scanning, so the lease needs no lookup getters. The small single-value reads (`isTenant`, `shareOf`, `hasPaid`, `swapOf`) stay on the lease. The lens returns nothing for the zero address, so an open slot never matches it. 2 tests added (143 total). Removing that guard fails one of them. The deploy scripts deploy, check, record and verify the lens, and `sample-lease-sepolia.ts` needs a record that includes one. Sizes after: `LeaseEscrow` 14,198 bytes (13.9 KB), down 2.0 KB from 16,193; `LeaseLens` 4.6 KB; `LeaseFactory` 2.3 KB. That leaves 8.1 KB (8,330 bytes) of the 22 KB budget for move-out and disputes.
- [x] **T2 Vacate (US-19).** `vacate()`, `vacatedAt`, `deductionsCloseAt`, cancelling open swaps, `LeaseVacated`. Done 2026-12-13: someone who is neither the landlord nor a tenant gets `NotTenant`, and a tenant before `leaseEnd` gets `LeaseNotOver(leaseEnd)`. The two timestamps share one storage slot. Each open swap is deleted through `_clearSwap` with a `SwapCancelled` event, so its claims are dropped and the leaver keeps the slot. Every swap, funding and refund function already required its own state, so after vacating they all revert `WrongState` with no extra code. 6 tests in the new `test/MoveOut.ts` (149 total). An off-by-one at `leaseEnd`, or not cancelling swaps, each fails a test. Size: `LeaseEscrow` 14,821 bytes (+623).
- [x] **T3 Deductions (US-20).** `fileDeduction`, `closeDeductions`, line storage, the rounding-down split, burning tokens at filing, `deductionsOwed`. Done 2026-12-13: `fileDeduction(amount, slots, description, evidenceHash, evidenceURI)` returns the line ID. A line takes 1 storage slot, not the 2 estimated (`uint128` amount, `uint120` applied, `uint8` slot mask). Public getters: `deductions(id)`, `deductionCount()`, `deducted(slot)` and `deductionsOwed`. One addition to the design: a `DeductionCharged(id, slot, tenant, amount)` event per charged slot, with the tenant indexed. Filtering by tenant gives each roommate their itemized statement, and the UI doesn't have to redo the rounding. A slot whose part rounds to 0 is skipped; a line where every part rounds to 0 reverts `ZeroAmount`. A line that would take any slot over its share reverts whole. The split loop is in a private `_chargeSlots` (the two calldata strings left too few stack slots otherwise). 9 tests added to `test/MoveOut.ts` (15 there, 158 total), checking the extended invariant after every line. An off-by-one at the window or at the share cap, not rounding to cents, or not burning tokens each fails a test. Size: `LeaseEscrow` 16,775 bytes (+1,954).
- [x] **T4 Redeem and collect (US-21, US-22).** `redeem`, `collectDeductions`, `Settled` at the last payout, and a reentrancy test through `HookCoin` and `ReentrantTenant`. Done 2026-12-13: `redeem()` burns all of the caller's share tokens and pays one cent per token. Deductions burned their part at filing, so that is the share minus the slot's deductions, or 100% with none (US-21). `Redeemed` reports the amount and the slot's deducted total. `collectDeductions()` pays `deductionsOwed` to the landlord once. Both open at `deductionsCloseAt`, and whichever payout brings `fundedAmount` to 0 moves the lease to `Settled` with `LeaseSettled`. A slot charged its whole share has nothing to redeem, and the lease still settles. `ReentrantTenant` gained `Redeem` and `CollectDeductions` attacks, plus an `exec` so it can act as the landlord. The reentrancy tests initialize their own clone with the attacker as tenant or landlord, so no addresses need predicting. 13 tests added to `test/MoveOut.ts` (28 there, 171 total), including three payout orders that all end with an empty lease, and a swap newcomer who is charged and redeems the slot. Removing either guard, an off-by-one at the window, not burning on redeem, or never settling each fails a test. Size: `LeaseEscrow` 17,578 bytes (+803).
- [x] **T5 Reads.** The move-out fields in `termsFor`, `deductionCount` and `deductionAt`, and a size check. Done 2026-12-13: `LeaseTerms` gains `vacatedAt`, `deductionsCloseAt`, `deductionCount`, `deductionsOwed`, `myDeducted` and `myRedeemable`, where `myRedeemable` is the account's share tokens × CENT, what `redeem` pays. `LeaseLens.getDeductions(lease)` returns every line. On the lease, the public array getter `deductions(id)` takes the place of the planned `deductionAt`. All of this is in the lens, so `LeaseEscrow` didn't grow. 2 tests added to `test/MoveOut.ts` (30 there, 173 total), using slot 1 so a slot mix-up shows. Reading the wrong slot's total fails a test. Sizes at the end of the contract work: `LeaseEscrow` 17,578 bytes (17.2 KB), up 1,385 bytes over the sprint including T1's 1,995-byte saving, with 4,950 bytes (4.8 KB) left in the 22 KB budget for sprint 5. `LeaseLens` 6,306 bytes. `LeaseFactory` 2,328 bytes.
- [x] **T6 Local deploy and a move-out demo script.** `scripts/demo-move-out.ts` on the local chain: vacate, file one line for one tenant and one spread line, move time past day 14, redeem, collect, and print the statement. Also a run with no deductions for US-21. Done 2026-12-13: `npm run demo:move-out` deploys its own set on a throwaway chain (or `--network localhost`, and it refuses any other chain). Lease A files $120.50 against one tenant and $100 spread over 333.34 / 333.33 / 333.33. The script shows that redeeming before day 14 and filing after it are both refused, then prints each tenant's statement from the `DeductionCharged` events: refunds of $300.01, $179.50 and $300.00, and $220.49 collected by the landlord. In lease B the landlord files nothing, a deduction on day 14 is refused, and everyone gets 100% back. Both leases end `Settled`, and 6 checks pass. `deploy.ts` already deploys the lens (T1), and its sample lease stays `Active`.
- [x] **T7 Sepolia redeploy.** A new implementation, lens and factory, and a sample lease, all verified on Etherscan. Done 2026-12-13: MockUSDC `0x6e2A…128F`, the `LeaseEscrow` implementation `0x818a…f19D`, `LeaseFactory` `0xBeAd…d6b7` and `LeaseLens` `0xa56A…341a` were deployed at block 12330593 and all four verified. All 7 post-deploy checks passed, including the new check that the lens has code. Etherscan needed two retries before it had indexed the lens, and the retry loop covered it. The sprint 3 sample lease was checked first: still `Funding` with nothing paid in, so retiring it stranded no money. The new sample lease id 0 is at `0xE053…54D0`, with the same two MetaMask tenants and the same arbitrator. It was created for 2.74M gas and passed all 7 post-creation checks. Each tenant was topped up with 2,000 of the new MockUSDC (their ETH was already enough). Read back through the deployed lens, it shows `Funding`, $750 / $750, funding deadline 2026-12-27, lease end 2027-12-13 and a 14-day deduction window.

## Test plan

US-19
- the landlord vacates an `Active` lease before `leaseEnd`: state `Vacated`, `vacatedAt` set, `LeaseVacated` emitted with close time `vacatedAt + 14 days`
- a tenant vacating before `leaseEnd` reverts `LeaseNotOver`; at `leaseEnd` it works
- a stranger or the arbitrator can't vacate; vacating a lease in `Funding`, or one already `Vacated`, reverts `WrongState`
- open swaps (`Requested` and `Approved` with claims) are deleted, `SwapCancelled` emitted, incoming wallets freed
- after vacating, `requestSwap`, `fund`, `walkAway` and `fileSwapClaim` revert `WrongState`

US-20
- a line charged to one slot: that slot's `deducted` and token balance change, others don't; `DeductionFiled` carries text, hash and URI
- a spread line on 333.34 / 333.33 / 333.33 with $100 charges 33.33 each; `applied = 99.99`
- a spread line naming two of three slots splits by those two shares only
- a line at `deductionsCloseAt − 1` works; at `deductionsCloseAt` it reverts `DeductionWindowClosed`; `closeDeductions` ends it early
- a line that takes a slot above its share reverts `DeductionsExceedShare`; a line that takes it exactly to its share works
- zero amount, non-cent amount, empty description, zero hash, mask 0 and a mask naming a missing slot revert
- only the landlord can file or close
- the invariant holds after every line

US-21
- no deductions: after day 14 every tenant redeems 100% and the lease is `Settled` after the last one
- redeeming before the window closes reverts `DeductionWindowOpen`

US-22
- a tenant with deductions redeems `share − deducted`; tokens burned; a second redeem reverts `NothingToRedeem`
- the landlord collects all deductions once; a second collect reverts
- a slot deducted to 100% has nothing to redeem; the lease still settles
- the order of redeems and collect doesn't matter; the lease ends with a zero coin balance in every order
- a newcomer from a completed swap redeems the slot (US-16 carry-over)
- reentrancy through a hooked coin on `redeem` and on `collectDeductions` is blocked

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-12-13 | Contract size | Move the views into a `LeaseLens` contract now (T1); a library for dispute logic only if sprint 5 still doesn't fit |
| 2026-12-13 | Deduction storage | Store each line on-chain (amount, applied, slot bitmask) so sprint 5 disputes by line ID |
| 2026-12-13 | Redemption timing | After the 14-day window or the landlord's early close; tenants redeem and the landlord collects, each by pull |
| 2026-12-13 | Who vacates | The landlord any time while `Active`; any one tenant at or after `leaseEnd`; open swaps cancelled |

## Open questions

1. **Tenants who never redeem.** Their money stays in the lease indefinitely, and the lease never reaches `Settled`. Possibly a sweep to the arbitrator or the tenant after a long period, in sprint 5 with the admin work. No change this sprint.

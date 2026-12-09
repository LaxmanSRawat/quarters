# Sprint 1: Lease setup (US-01 to US-05)

Goal: a landlord can create a lease on-chain with fixed deposit terms that follow New York law, a tenant can read those terms before paying, and either side can back out before the lease is fully funded. No money moves in this sprint. Funding (US-06 to US-09) builds on it.

Source of the stories: the "Prior Art & Design Research" doc, section *User stories → 1. Lease setup*.

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-01 | Landlord creates a lease with rent, roommate wallets and shares | Must | Lease starts in `Funding`; shares sum to the deposit total; `LeaseCreated` emitted |
| US-02 | Deposit can't exceed one month's rent | Must | Creation reverts if deposit total > monthly rent |
| US-03 | Landlord names an arbitrator | Must | Arbitrator stored; can't be the landlord or a tenant |
| US-04 | Tenant reviews terms before paying | Should | Read function returns rent, my share, arbitrator and timer lengths |
| US-05 | Landlord attaches a move-in condition report hash | Could | Hash stored and shown in the UI; settable only before the first deposit |
| US-25 *(new)* | Landlord cancels a lease that isn't fully funded | Must | Only the landlord, only in `Funding`; state moves to `Cancelled`; `LeaseCancelled` emitted; every paid tenant can withdraw 100% |
| US-26 *(new)* | Tenant walks away before the lease is fully funded | Must | Only a listed tenant, only in `Funding`; a paid tenant gets 100% back and their tokens burn; their slot reopens; `TenantWithdrew` emitted |

US-25 and US-26 came out of review on 2026-11-26 and aren't in the research doc yet. Their refund paths need deposits, so sprint 1 builds the state change and the no-money path, and sprint 2 adds the refunds alongside US-06 and US-09.

## Contracts this sprint adds

```
LeaseFactory (one per deployment, owned by the platform admin)
  ├─ stablecoin            (MockUSDC address, set in the constructor)
  ├─ createLease(params) → deploys a LeaseEscrow, msg.sender = landlord
  ├─ leases[]              (leaseId → LeaseEscrow address)
  └─ event LeaseCreated

LeaseEscrow (one per apartment lease)
  ├─ constructor validates every rule in US-01/02/03
  ├─ State { Funding, Active, Vacated, Settled, Cancelled }   (Funding and Cancelled reachable this sprint)
  ├─ termsFor(account), getTenants()                          (US-04)
  ├─ setMoveInReport(hash, uri)                               (US-05)
  ├─ cancelLease()                                            (US-25)
  ├─ walkAway()                                               (US-26)
  └─ fillSlot(index, newTenant)                               (US-26, landlord refills an open slot)
```

The validation lives in the `LeaseEscrow` constructor, not the factory. That way every escrow enforces the rules no matter who deploys it, and the "constructor rejects a deposit above one month's rent" line maps directly to the NY-law table in the paper.

The factory's `leaseId` will double as the ERC-1155 share-token ID when share tokens arrive in US-07. Nothing token-related is built yet.

## Design decisions

1. **Landlord = `msg.sender` of `createLease`.** Nobody can create a lease in someone else's name.
2. **Amounts are whole cents.** MockUSDC keeps 6 decimals like real USDC, but `monthlyRent`, `depositTotal` and every share must be a multiple of `CENT = 10_000` base units, or creation reverts with `NotWholeCents(amount)`. One share token (US-07) = $0.01, minted as `amount / CENT`. An uneven split is entered by hand with the extra cent on one roommate: $1,000 for 3 = 333.34 / 333.33 / 333.33.
3. **The deposit total is passed explicitly** and must equal the sum of shares (US-01's wording). This catches a typo in one share instead of silently changing the total.
4. **Equal to the rent is allowed.** The check is `depositTotal <= monthlyRent`. Tests cover `rent` (passes) and `rent + 1` base unit (reverts).
5. **Timer lengths are constants**, so US-04 can return them and nobody can shorten them per lease:
   `SWAP_CLAIM_WINDOW = 3 days`, `DEDUCTION_WINDOW = 14 days` (NY GOL § 7-108).
6. **Dates set at creation:** `fundingDeadline` (used by US-09 refunds) and `leaseEnd` (used by US-19, where tenants can trigger move-out after this date). Both are validated now so later stories can rely on them.
7. **Move-in report = `bytes32` SHA-256 of the report file + optional `string` URI** (e.g. `ipfs://…`). The hash is the proof; the URI only tells the UI where to fetch the file. The UI can re-hash a dropped file and show whether it matches.
8. **Move-in report locks at the first deposit.** That's stricter than "before Active" and stops the landlord changing the baseline after a tenant has paid against it. The check is `state == Funding && fundedAmount == 0`; until US-06 exists, `fundedAmount` is always 0.
9. **Tenant cap: 5 per lease**, so loops over tenants stay small.
10. **Cancel and walk-away use pull refunds.** `cancelLease()` only flips the state; each paid tenant then calls `withdrawRefund()` (sprint 2). Pushing refunds in a loop would let one bad tenant address block the whole cancel.
11. **A walk-away reopens the slot, it doesn't kill the lease.** The share amount stays fixed, the tenant address becomes zero, and the lease can't activate until the landlord calls `fillSlot(index, newTenant)`. The landlord can also cancel instead. If neither happens, the US-09 funding deadline refunds everyone. A landlord can't remove a tenant who hasn't walked away.
12. **Custom errors, no revert strings.** These are cheaper, and tests can match on the error name.
13. **Naming stays our own.** Don't reuse Rentible's `RentDepositData`, `rentDepositMapping`, `PayRentDeposit` or other event names.

## Interface sketch

```solidity
struct LeaseParams {
    uint256 monthlyRent;       // base units
    uint256 depositTotal;      // base units, == sum(shares), <= monthlyRent
    address[] tenants;
    uint256[] shares;          // same order as tenants
    address arbitrator;
    uint64 fundingDeadline;    // unix seconds, > block.timestamp
    uint64 leaseEnd;           // unix seconds, > fundingDeadline
    bytes32 moveInReportHash;  // optional, 0 = not set yet
    string moveInReportURI;    // optional
}

struct LeaseTerms {            // returned by termsFor(account), US-04
    uint256 leaseId;
    address landlord;
    address arbitrator;
    address stablecoin;
    uint256 monthlyRent;
    uint256 depositTotal;
    uint256 fundedAmount;      // 0 until US-06
    uint256 myShare;           // 0 if account isn't a tenant
    bool isTenant;
    State state;
    uint64 fundingDeadline;
    uint64 leaseEnd;
    uint64 swapClaimWindow;    // 3 days
    uint64 deductionWindow;    // 14 days
    bytes32 moveInReportHash;
    string moveInReportURI;
}

// LeaseFactory
function createLease(LeaseParams calldata p) external returns (uint256 leaseId, address lease);
function leaseCount() external view returns (uint256);
function leaseAt(uint256 leaseId) external view returns (address);
function isLease(address lease) external view returns (bool);
function leasesOf(address landlord) external view returns (uint256[] memory);
event LeaseCreated(uint256 indexed leaseId, address indexed lease, address indexed landlord,
                   address arbitrator, uint256 monthlyRent, uint256 depositTotal);

// LeaseEscrow
function termsFor(address account) external view returns (LeaseTerms memory);
function getTenants() external view returns (address[] memory tenants, uint256[] memory shares);
function shareOf(address tenant) external view returns (uint256);
function isTenant(address account) external view returns (bool);
function setMoveInReport(bytes32 hash, string calldata uri) external; // landlord only
function cancelLease() external;                                 // landlord only, Funding only
function walkAway() external;                                    // listed tenant only, Funding only
function fillSlot(uint256 index, address newTenant) external;    // landlord only, open slot only
event MoveInReportSet(bytes32 hash, string uri);
event LeaseCancelled(uint256 fundedAtCancel);
event TenantWithdrew(address indexed tenant, uint256 index, uint256 refunded);
event SlotFilled(uint256 index, address indexed newTenant);
```

`termsFor(account)` takes an address instead of reading `msg.sender`, so the UI, a block explorer or a test can look up any tenant's view.

## Validation rules and their errors

| Rule | Story | Error |
| --- | --- | --- |
| `monthlyRent > 0`, `depositTotal > 0` | US-01 | `ZeroAmount()` |
| `tenants.length == shares.length`, 1 to 5 tenants | US-01 | `BadTenantList()` |
| rent, deposit and every share are whole cents | US-01 | `NotWholeCents(amount)` |
| no zero address, no duplicate tenant | US-01 | `InvalidTenant(address)` |
| landlord isn't a tenant | US-01 | `InvalidTenant(address)` |
| every share > 0 | US-01 | `ZeroAmount()` |
| `sum(shares) == depositTotal` | US-01 | `SharesMismatch(sum, depositTotal)` |
| `depositTotal <= monthlyRent` (NY HSTPA) | US-02 | `DepositExceedsRent(depositTotal, monthlyRent)` |
| arbitrator nonzero, not landlord, not a tenant | US-03 | `InvalidArbitrator(address)` |
| `block.timestamp < fundingDeadline < leaseEnd` | US-01 | `BadDates()` |
| `setMoveInReport` caller is landlord | US-05 | `NotLandlord()` |
| `setMoveInReport` only in `Funding` with no deposits | US-05 | `ReportLocked()` |
| report hash nonzero | US-05 | `ZeroHash()` |
| `cancelLease` / `fillSlot` caller is landlord | US-25, US-26 | `NotLandlord()` |
| `cancelLease` / `walkAway` / `fillSlot` only in `Funding` | US-25, US-26 | `WrongState(current)` |
| `walkAway` caller is a listed tenant | US-26 | `NotTenant()` |
| `fillSlot` targets an open slot with a valid new tenant | US-26 | `SlotNotOpen(index)`, `InvalidTenant(address)` |

## Tasks, in order

- [x] **T0 Project setup.** Hardhat 3, ethers 6, OpenZeppelin 5.6, MockUSDC with faucet, smoke test passing.
- [x] **T1 `LeaseEscrow` skeleton.** Done 2026-11-26: `contracts/LeaseEscrow.sol`, `contracts/LeaseTypes.sol`, 15 tests in `test/LeaseEscrow.ts`. `State` enum, storage, constants, constructor validation for US-01/02/03. Tag each NY-law check with a `// LAW:` comment so the paper's law-to-code table can point at it.
- [x] **T2 `LeaseFactory`.** Constructor takes the stablecoin, `Ownable` owner = deployer, `createLease`, lease registry, `LeaseCreated`. Done 2026-12-09: `contracts/LeaseFactory.sol`, 9 tests in `test/LeaseFactory.ts`. Lease IDs count from 0. Added `isLease(address)` so the UI trusts only factory-made leases, and `leasesOf(landlord)` for the landlord's dashboard.
- [x] **T3 Read functions (US-04).** `termsFor`, `getTenants`, `shareOf`. Done 2026-12-09: also `isTenant`; `LeaseTerms` gained `leaseId` and `fundedAmount` so the UI can show funding progress from one call. 6 tests in `test/LeaseTerms.ts`.
- [x] **T4 Move-in report (US-05).** Optional at creation, `setMoveInReport`, lock rule, event. Done 2026-12-09: the landlord can replace the report until the first deposit; `MoveInReportSet` is also emitted at creation, so the event log keeps every version of the baseline. 6 tests in `test/MoveInReport.ts`.
- [x] **T4b Cancel and walk-away (US-25, US-26), no-money path.** `Cancelled` state, `cancelLease`, `walkAway`, `fillSlot`, events. Refunds and token burns follow in sprint 2 with US-06. Done 2026-12-09: added `onlyLandlord` and `inState` modifiers; a tenant who walked away can be let back in with `fillSlot`. 11 tests in `test/CancelWalkAway.ts`.
- [x] **T5 Tests** (list below). Done alongside each task: every item in the test plan is covered, 48 tests in total, split by story into `test/LeaseEscrow.ts`, `LeaseFactory.ts`, `LeaseTerms.ts`, `MoveInReport.ts` and `CancelWalkAway.ts` instead of one `LeaseSetup.ts`.
- [x] **T6 Local deploy script.** `scripts/deploy.ts` deploys MockUSDC + LeaseFactory and creates one sample lease (3 roommates, $1,500 rent, $1,500 deposit split 600/450/450). Sepolia deploy comes once funding works. Done 2026-12-09: also gives each sample tenant 1,000 mUSDC, runs 7 post-deploy checks, and writes `deployments/local.json` (git-ignored). Run with `npm run node`, then `npm run deploy:local`.
- [ ] **T7 UI display of the report hash (US-05 "shown in UI").** Deferred to the dashboard work in US-10. The contract read is ready after T4.

## Test plan (`test/LeaseSetup.ts`)

US-01
- creates a lease in `Funding`, stores rent, shares and the landlord, and emits `LeaseCreated` with the right args
- the factory registry returns the new lease by ID; `leaseCount` goes up
- reverts when shares don't sum to the deposit total (one share 1 unit off)
- reverts on mismatched array lengths, an empty tenant list and 6 tenants
- reverts with `NotWholeCents` when rent, the deposit or a share is off by 1 base unit; a 333.34 / 333.33 / 333.33 split succeeds
- reverts on a zero-address tenant, a duplicate tenant and the landlord listed as a tenant
- reverts on a zero share, zero rent and bad dates (deadline in the past, `leaseEnd <= fundingDeadline`)

US-02
- deposit == rent succeeds
- deposit == rent + 1 base unit reverts with `DepositExceedsRent`

US-03
- arbitrator is stored and returned
- reverts when the arbitrator is zero, the landlord or any tenant

US-04
- `termsFor(tenant)` returns the rent, that tenant's share, the arbitrator, 3-day and 14-day windows, and `isTenant = true`
- `termsFor(stranger)` returns `myShare = 0`, `isTenant = false`
- `getTenants` returns tenants and shares in creation order

US-05
- the hash and URI passed at creation are stored
- the landlord can set the report while in `Funding`, which emits `MoveInReportSet`
- a non-landlord can't set it (`NotLandlord`); a zero hash reverts
- the "locked after the first deposit" case gets a test in sprint 2, once US-06 exists

US-25
- the landlord cancels in `Funding`: state is `Cancelled` and `LeaseCancelled` is emitted
- a tenant or stranger can't cancel (`NotLandlord`); cancelling twice reverts (`WrongState`)
- after cancel, `setMoveInReport`, `walkAway` and `fillSlot` all revert

US-26
- a listed tenant walks away: their slot reads as zero address with the same share, and `TenantWithdrew` is emitted with `refunded = 0`
- a stranger can't walk away (`NotTenant`); a tenant can't walk away twice
- the landlord fills the open slot with a new wallet, and `SlotFilled` is emitted; `termsFor(newTenant)` shows the share
- `fillSlot` reverts on a slot that isn't open, the landlord, the arbitrator, an existing tenant and the zero address
- the refund amount and token burn get tests in sprint 2

Definition of done: `npm test` green, NatSpec on every external function, no compiler warnings.

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-11-26 | Share precision | Whole cents; 1 share token = $0.01 |
| 2026-11-26 | When the move-in report locks | At the first deposit |
| 2026-11-26 | Cancelling before full funding | Landlord can cancel; a tenant can walk away (US-25, US-26) |
| 2026-11-26 | Tenants per lease | At most 5 |

## Open questions

1. **Rounding when a deduction is spread by share (US-20).** $100 across 333.34 / 333.33 / 333.33 doesn't split into whole cents. Suggest: the leftover cent goes to the largest share, ties to the lowest slot index. Decide before sprint 3.

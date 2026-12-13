// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {
    LeaseState, LeaseParams, SwapStatus, Swap, Deduction, Dispute, DisputeKind, DisputeStatus
} from "./LeaseTypes.sol";

/// @title LeaseEscrow
/// @notice Holds one apartment's security deposit and enforces its terms. The contract is
///         also the lease's share token: an ERC-20 with 2 decimals, so 1 unit = $0.01 and a
///         $600 share shows as 600.00 in a wallet (US-07).
/// @dev Deployed once as an implementation; each lease is an EIP-1167 clone of it that the
///      LeaseFactory creates and initializes in one transaction. A clone is not an
///      upgradeable proxy: it has no admin, and its code can never change. The
///      implementation itself can't be initialized (its constructor disables that).
///      `initialize` validates every lease-setup rule (US-01, US-02, US-03), so any clone
///      enforces them no matter who creates it. Use leases registered by the LeaseFactory;
///      `factory` records who initialized the lease so the UI can check that.
///      Share tokens can't be transferred or approved (US-11); only this contract's own
///      mint, burn and (sprint 3) swap paths move them.
///      The reentrancy guard uses transient storage (EIP-1153), so it needs no setup in a
///      clone.
contract LeaseEscrow is Initializable, ERC20Upgradeable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // ───────────────────────────── Constants ─────────────────────────────

    /// @notice Stablecoin decimals this contract supports (USDC-style).
    uint8 public constant STABLECOIN_DECIMALS = 6;
    /// @notice One cent in stablecoin base units. Every amount must be a multiple of it.
    uint256 public constant CENT = 10_000;
    /// @notice Most tenants one lease can have.
    uint256 public constant MAX_TENANTS = 5;
    /// @notice How long the landlord has to file damage claims during a roommate swap.
    uint64 public constant SWAP_CLAIM_WINDOW = 3 days;
    /// @notice How long the landlord has after move-out to file itemized deductions.
    // LAW: NY GOL § 7-108 (HSTPA 2019): itemized statement and refund within 14 days.
    uint64 public constant DEDUCTION_WINDOW = 14 days;
    /// @notice How long after the deduction window closes tenants can still dispute a
    ///         deduction; the landlord collects once it has passed (sprint 5, decision 1).
    uint64 public constant DISPUTE_WINDOW = 7 days;
    /// @notice How long the arbitrator has to decide a dispute once its amount is locked.
    ///         After that, anyone can release the whole amount to the tenant (decision 4).
    uint64 public constant ARBITRATION_WINDOW = 30 days;

    // ───────────────────────────── Lease terms ─────────────────────────────
    // Set once in initialize and never changed afterwards. Clones can't have their own
    // immutables, so these are storage, ordered so the small fields share slots.

    address public factory;
    uint64 public fundingDeadline;
    address public landlord;
    uint64 public leaseEnd;
    address public arbitrator;
    LeaseState public state;
    /// @notice Set at the first deposit and never cleared: the report can't change after that.
    bool public reportLocked;
    IERC20Metadata public stablecoin;
    uint256 public leaseId;
    uint256 public monthlyRent;
    uint256 public depositTotal;

    /// @notice Stablecoin currently held for this lease (base units).
    /// @dev Invariant: stablecoin.balanceOf(this) == fundedAmount
    ///      == totalSupply() * CENT + deductionsOwed + disputesLocked.
    ///      The last two terms are 0 until move-out and the first dispute.
    uint256 public fundedAmount;
    bytes32 public moveInReportHash;
    string public moveInReportURI;

    /// @dev Slot i holds a tenant and the share fixed for that slot. A slot's share never
    ///      changes; its tenant can be replaced only after a walk-away (US-26).
    address[] internal _tenants;
    uint256[] internal _shares;
    /// @dev Whether slot i's share is currently paid in. Per slot, not per address, because
    ///      a refilled slot starts unpaid.
    mapping(uint256 => bool) internal _paid;
    /// @dev tenant => slot index + 1 (0 = not a tenant).
    mapping(address => uint256) internal _slotPlusOne;
    /// @dev Slot => its open roommate swap, if any (sprint 3). Deleted when the swap
    ///      completes or is cancelled.
    mapping(uint256 => Swap) internal _swaps;
    /// @dev Wallet named as the incoming tenant of an open swap => that slot + 1 (0 = none).
    ///      One open swap per wallet, so nobody can be lined up for two slots at once.
    mapping(address => uint256) internal _incomingSlotPlusOne;

    // ───────────────────────────── Move-out (sprint 4) ─────────────────────────────

    /// @notice When the lease was marked vacated; 0 until then (US-19).
    uint64 public vacatedAt;
    /// @notice End of the deduction window: vacatedAt + DEDUCTION_WINDOW, or earlier if the
    ///         landlord closes it. Deductions are accepted only before it (US-20).
    uint64 public deductionsCloseAt;
    /// @notice Deductions charged to tenants (their tokens already burned) that the landlord
    ///         hasn't collected yet. Invariant once vacated:
    ///         stablecoin.balanceOf(this) == fundedAmount == totalSupply() * CENT + deductionsOwed.
    uint256 public deductionsOwed;
    /// @notice Every itemized deduction, by line ID (US-20).
    Deduction[] public deductions;
    /// @notice Total charged to each slot across all lines; never above the slot's share.
    ///         A disputed part stays in it: the tenant's tokens for it were burned at filing.
    mapping(uint256 slot => uint256) public deducted;

    // ───────────────────────────── Disputes (sprint 5) ─────────────────────────────

    /// @notice Every dispute, by ID (US-17, US-23, US-24).
    Dispute[] public disputes;
    /// @notice Money held in open disputes, out of reach of both sides until the arbitrator
    ///         decides or the arbitration window runs out.
    uint256 public disputesLocked;
    /// @notice Deduction line ID => bitmask of the slots whose part of it is disputed.
    mapping(uint256 line => uint8 slots) public disputedSlots;

    // ───────────────────────────── Events ─────────────────────────────

    /// @notice The move-in condition report was attached or replaced (US-05).
    /// @dev Emitted at creation too, so the event log holds every version of the baseline.
    event MoveInReportSet(bytes32 hash, string uri);
    /// @notice The landlord cancelled the lease before it was fully funded (US-25).
    event LeaseCancelled(uint256 fundedAtCancel);
    /// @notice A tenant walked away before full funding; their slot is open (US-26).
    event TenantWithdrew(address indexed tenant, uint256 index, uint256 refunded);
    /// @notice The landlord put a new tenant in an open slot (US-26).
    event SlotFilled(uint256 index, address indexed newTenant);
    /// @notice A tenant paid their share and received share tokens (US-06, US-07).
    event Funded(address indexed tenant, uint256 index, uint256 amount);
    /// @notice The last share arrived and the lease is now Active (US-08).
    event LeaseActivated(uint256 depositTotal);
    /// @notice A paid tenant took their deposit back from a cancelled lease (US-25, US-09).
    event Refunded(address indexed tenant, uint256 index, uint256 amount);
    /// @notice The funding deadline passed before the lease was full; it is now Cancelled (US-09).
    event FundingExpired(uint256 fundedAtExpiry);
    /// @notice A tenant asked to hand their slot to `incoming` for `price` (US-12).
    event SwapRequested(uint256 indexed slot, address indexed departing, address indexed incoming, uint256 price);
    /// @notice The landlord accepted the incoming tenant (US-13). Damage claims against the
    ///         departing share can be filed until `claimsCloseAt` (US-14).
    event SwapApproved(uint256 indexed slot, uint64 claimsCloseAt);
    /// @notice The landlord turned down the incoming tenant; the request is gone (US-13).
    event SwapRejected(uint256 indexed slot);
    /// @notice The departing tenant called off the swap before it completed (US-18).
    event SwapCancelled(uint256 indexed slot);
    /// @notice The landlord charged damage to the departing share during the claim window
    ///         (US-14). This event is the claim's only full record: storage keeps the total.
    /// @param evidenceHash SHA-256 of the evidence file (photos, invoice, ...), the proof.
    /// @param evidenceURI Where to fetch that file, e.g. ipfs://...; may be empty.
    event SwapClaimFiled(
        uint256 indexed slot, uint256 amount, string description, bytes32 evidenceHash, string evidenceURI
    );
    /// @notice The landlord closed the claim window before it ran out (US-14).
    event SwapClaimsClosed(uint256 indexed slot, uint64 closedAt);
    /// @notice The incoming tenant paid and took over the slot and its share tokens (US-15).
    event SwapCompleted(
        uint256 indexed slot,
        address indexed departing,
        address indexed incoming,
        uint256 paidToDeparting,
        uint256 paidToLandlord
    );
    /// @notice The tenants have moved out and the 14-day deduction clock is running (US-19).
    event LeaseVacated(address indexed by, uint64 vacatedAt, uint64 deductionsCloseAt);
    /// @notice The landlord filed an itemized deduction (US-20). With DeductionCharged, this
    ///         event is the line's full record: storage keeps only the amounts and slots.
    /// @param amount What the landlord filed; `applied` is what was charged after rounding.
    /// @param slots Bitmask of the slots it applies to (bit i = slot i).
    /// @param evidenceHash SHA-256 of the evidence file (photos, invoice, ...), the proof.
    /// @param evidenceURI Where to fetch that file, e.g. ipfs://...; may be empty.
    event DeductionFiled(
        uint256 indexed id,
        uint256 amount,
        uint256 applied,
        uint8 slots,
        string description,
        bytes32 evidenceHash,
        string evidenceURI
    );
    /// @notice One slot's part of deduction `id`: `amount` comes off `tenant`'s refund.
    ///         Filter by tenant for one roommate's itemized statement.
    event DeductionCharged(uint256 indexed id, uint256 indexed slot, address indexed tenant, uint256 amount);
    /// @notice The landlord closed the deduction window before day 14.
    event DeductionsClosed(uint64 closedAt);
    /// @notice A tenant burned their share tokens for `amount`: their share minus the
    ///         `deducted` total charged to their slot (US-21, US-22).
    event Redeemed(address indexed tenant, uint256 indexed slot, uint256 amount, uint256 deducted);
    /// @notice The landlord took every deduction charged (US-20).
    event DeductionsCollected(uint256 amount);
    /// @notice Every coin has been paid out: tenants redeemed, deductions collected and
    ///         disputes decided.
    event LeaseSettled();
    /// @notice A tenant disputed their part of deduction `line` (US-23). `amount` is now
    ///         locked for the arbitrator as dispute `id`; the landlord can't collect it.
    /// @param evidenceHash SHA-256 of the tenant's evidence file; may be zero.
    /// @param evidenceURI Where to fetch that file; may be empty.
    event DeductionDisputed(
        uint256 indexed id,
        uint256 indexed line,
        uint256 slot,
        address indexed tenant,
        uint256 amount,
        string reason,
        bytes32 evidenceHash,
        string evidenceURI
    );
    /// @notice The departing tenant disputes `amount` of the swap's damage claims (US-17).
    ///         It is locked when the swap completes; a later call replaces it.
    event SwapClaimsDisputed(
        uint256 indexed slot, uint256 amount, string reason, bytes32 evidenceHash, string evidenceURI
    );
    /// @notice A disputed swap completed: the newcomer paid `amount` into the lease, where it
    ///         waits for the arbitrator as dispute `id` (US-17).
    event SwapDisputeLocked(uint256 indexed id, uint256 indexed slot, address indexed departing, uint256 amount);
    /// @notice The arbitrator split dispute `id`, and both parts were paid (US-24).
    event DisputeResolved(uint256 indexed id, address indexed tenant, uint256 toTenant, uint256 toLandlord);
    /// @notice The arbitrator didn't decide dispute `id` in time; the tenant got all of it.
    event DisputeTimedOut(uint256 indexed id, address indexed tenant, uint256 amount);

    // ───────────────────────────── Errors ─────────────────────────────

    // Lease creation (US-01, US-02, US-03)
    error ZeroAddress();
    error UnsupportedStablecoin(uint8 decimals);
    error ZeroAmount();
    error NotWholeCents(uint256 amount);
    error BadTenantList();
    error InvalidTenant(address tenant);
    error SharesMismatch(uint256 sumOfShares, uint256 depositTotal);
    error DepositExceedsRent(uint256 depositTotal, uint256 monthlyRent);
    error InvalidArbitrator(address arbitrator);
    error BadDates();

    // Access and lifecycle
    error NotLandlord();
    error NotTenant();
    error WrongState(LeaseState current);
    error ReportLocked();
    error ZeroHash();
    error SlotNotOpen(uint256 index);
    error FundingClosed();
    error FundingStillOpen();
    error AlreadyPaid();
    error NothingToRefund();
    error TransfersDisabled();

    // Roommate swap (sprint 3)
    error SwapExists(uint256 slot);
    error PriceTooLow(uint256 price, uint256 share);
    error WrongSwapStatus(SwapStatus current);
    error ClaimWindowClosed();
    error ClaimsExceedShare(uint256 claimsTotal, uint256 share);
    error EmptyDescription();
    error NotIncoming();
    error ClaimWindowOpen(uint64 claimsCloseAt);

    // Move-out (sprint 4)
    error LeaseNotOver(uint64 leaseEnd);
    error DeductionWindowClosed();
    error BadSlots(uint8 slots);
    error DeductionsExceedShare(uint256 slot, uint256 total, uint256 share);
    error DeductionWindowOpen(uint64 deductionsCloseAt);
    error NothingToRedeem();
    error NothingToCollect();

    // Disputes (sprint 5)
    error DisputeWindowClosed();
    error DisputeWindowOpen(uint64 disputesCloseAt);
    error NothingToDispute();
    error AlreadyDisputed();
    error DisputeExceedsClaims(uint256 amount, uint256 claimsTotal);
    error NotArbitrator();
    error DisputeNotOpen(uint256 id);
    error SplitMismatch(uint256 toTenant, uint256 toLandlord, uint256 amount);
    error ArbitrationClosed();
    error ArbitrationOpen(uint64 deadline);

    // ───────────────────────────── Modifiers ─────────────────────────────

    modifier onlyLandlord() {
        if (msg.sender != landlord) revert NotLandlord();
        _;
    }

    modifier inState(LeaseState expected) {
        if (state != expected) revert WrongState(state);
        _;
    }

    // ───────────────────────────── Setup ─────────────────────────────

    /// @dev Locks the implementation, so only clones can be initialized.
    constructor() {
        _disableInitializers();
    }

    /// @notice Set up a new lease. Runs once per clone; a second call reverts
    ///         `InvalidInitialization`. The factory calls it in the same transaction that
    ///         creates the clone, so nobody can initialize a factory lease first.
    /// @param leaseId_ ID assigned by the factory; also names the share token.
    /// @param landlord_ The lease creator; the factory passes its caller.
    /// @param stablecoin_ Deposit currency; must have 6 decimals.
    /// @param p Lease terms; see LeaseParams.
    function initialize(uint256 leaseId_, address landlord_, address stablecoin_, LeaseParams calldata p)
        external
        initializer
    {
        __ERC20_init(
            string.concat("Lease #", Strings.toString(leaseId_), " Deposit Share"),
            string.concat("DEP", Strings.toString(leaseId_))
        );
        if (landlord_ == address(0) || stablecoin_ == address(0)) revert ZeroAddress();
        uint8 coinDecimals = IERC20Metadata(stablecoin_).decimals();
        if (coinDecimals != STABLECOIN_DECIMALS) revert UnsupportedStablecoin(coinDecimals);

        // US-01: amounts are positive whole cents.
        _requireCents(p.monthlyRent);
        _requireCents(p.depositTotal);

        // US-01: tenant list is well formed.
        uint256 count = p.tenants.length;
        if (count == 0 || count > MAX_TENANTS || count != p.shares.length) revert BadTenantList();

        uint256 sum;
        for (uint256 i; i < count; ++i) {
            address tenant = p.tenants[i];
            if (tenant == address(0) || tenant == landlord_ || _slotPlusOne[tenant] != 0) {
                revert InvalidTenant(tenant);
            }
            _requireCents(p.shares[i]);
            _slotPlusOne[tenant] = i + 1;
            sum += p.shares[i];
        }

        // US-01: shares add up exactly to the deposit.
        if (sum != p.depositTotal) revert SharesMismatch(sum, p.depositTotal);

        // US-02
        // LAW: NY GOL § 7-108 (HSTPA 2019): deposit capped at one month's rent.
        if (p.depositTotal > p.monthlyRent) revert DepositExceedsRent(p.depositTotal, p.monthlyRent);

        // US-03: a neutral arbitrator, neither landlord nor tenant.
        if (p.arbitrator == address(0) || p.arbitrator == landlord_ || _slotPlusOne[p.arbitrator] != 0) {
            revert InvalidArbitrator(p.arbitrator);
        }

        // Funding deadline in the future, lease end after it.
        if (p.fundingDeadline <= block.timestamp || p.leaseEnd <= p.fundingDeadline) revert BadDates();

        factory = msg.sender;
        leaseId = leaseId_;
        landlord = landlord_;
        arbitrator = p.arbitrator;
        stablecoin = IERC20Metadata(stablecoin_);
        monthlyRent = p.monthlyRent;
        depositTotal = p.depositTotal;
        fundingDeadline = p.fundingDeadline;
        leaseEnd = p.leaseEnd;
        _tenants = p.tenants;
        _shares = p.shares;
        // US-05: optional move-in report at creation.
        moveInReportHash = p.moveInReportHash;
        moveInReportURI = p.moveInReportURI;
        state = LeaseState.Funding;
        if (p.moveInReportHash != bytes32(0)) emit MoveInReportSet(p.moveInReportHash, p.moveInReportURI);
    }

    // ───────────────────────────── Landlord (US-05) ─────────────────────────────

    /// @notice Attach or replace the move-in condition report, the baseline for later
    ///         damage claims.
    /// @dev Locks for good at the first deposit, so no tenant pays against one report and
    ///      then finds another, even if that deposit is later refunded.
    /// @param hash SHA-256 of the report file (e.g. a PDF or a zip of photos). Must be nonzero.
    /// @param uri Where the file can be fetched, e.g. ipfs://...; may be empty.
    function setMoveInReport(bytes32 hash, string calldata uri) external onlyLandlord {
        if (state != LeaseState.Funding || reportLocked) revert ReportLocked();
        if (hash == bytes32(0)) revert ZeroHash();
        moveInReportHash = hash;
        moveInReportURI = uri;
        emit MoveInReportSet(hash, uri);
    }

    // ───────────────────────────── Funding (US-06, US-07) ─────────────────────────────

    /// @notice Pay your share into the lease and receive share tokens: one token unit per
    ///         cent paid. Approve this contract on the stablecoin for your share first.
    ///         The payment that completes the deposit activates the lease (US-08).
    /// @dev Pulls exactly the slot's share; a short allowance or balance reverts in the coin.
    ///      Effects happen before the transfer (checks → effects → interactions).
    ///      An open slot is always unpaid, so the total can't be reached while one exists.
    function fund() external nonReentrant inState(LeaseState.Funding) {
        if (block.timestamp >= fundingDeadline) revert FundingClosed();
        uint256 slot = _slotPlusOne[msg.sender];
        if (slot == 0) revert NotTenant();
        uint256 index = slot - 1;
        if (_paid[index]) revert AlreadyPaid();

        uint256 amount = _shares[index];
        _paid[index] = true;
        fundedAmount += amount;
        reportLocked = true;
        _mint(msg.sender, amount / CENT);
        emit Funded(msg.sender, index, amount);

        // US-08: the last share activates the lease.
        if (fundedAmount == depositTotal) {
            state = LeaseState.Active;
            emit LeaseActivated(depositTotal);
        }

        IERC20(address(stablecoin)).safeTransferFrom(msg.sender, address(this), amount);
    }

    // ───────────────────────────── Backing out before full funding ─────────────────────────────

    /// @notice Cancel a lease that isn't fully funded yet (US-25).
    /// @dev Only flips the state. Paid tenants pull their refunds with withdrawRefund(),
    ///      so one bad tenant address can't block the cancel.
    function cancelLease() external onlyLandlord inState(LeaseState.Funding) {
        state = LeaseState.Cancelled;
        emit LeaseCancelled(fundedAmount);
    }

    /// @notice Close a lease that missed its funding deadline (US-09). Anyone can call it:
    ///         the admin, the landlord, a tenant or a stranger. It moves no money; paid
    ///         tenants then call withdrawRefund().
    function expireFunding() external inState(LeaseState.Funding) {
        if (block.timestamp < fundingDeadline) revert FundingStillOpen();
        _expire();
    }

    /// @notice Whether the funding deadline has passed with the lease still not full, so
    ///         it can be expired. Lets the UI show "expired" before anyone closes it.
    function fundingExpired() external view returns (bool) {
        return state == LeaseState.Funding && block.timestamp >= fundingDeadline;
    }

    /// @notice Take back 100% of your deposit from a cancelled lease (US-25), or from one
    ///         that missed its funding deadline (US-09), which this call closes first if
    ///         nobody has yet. Your share tokens are burned. Each paid tenant calls this once.
    function withdrawRefund() external nonReentrant {
        if (state == LeaseState.Funding && block.timestamp >= fundingDeadline) _expire();
        if (state != LeaseState.Cancelled) revert WrongState(state);
        uint256 slot = _slotPlusOne[msg.sender];
        if (slot == 0 || !_paid[slot - 1]) revert NothingToRefund();
        uint256 index = slot - 1;

        uint256 amount = _shares[index];
        _paid[index] = false;
        fundedAmount -= amount;
        _burn(msg.sender, amount / CENT);
        emit Refunded(msg.sender, index, amount);

        IERC20(address(stablecoin)).safeTransfer(msg.sender, amount);
    }

    /// @notice Leave the lease before it is fully funded (US-26). If you paid, you get 100%
    ///         back and your share tokens are burned. The slot reopens with its share
    ///         unchanged; the landlord can fill it or cancel the lease.
    function walkAway() external nonReentrant inState(LeaseState.Funding) {
        uint256 slot = _slotPlusOne[msg.sender];
        if (slot == 0) revert NotTenant();
        uint256 index = slot - 1;

        _tenants[index] = address(0);
        delete _slotPlusOne[msg.sender];

        uint256 refunded;
        if (_paid[index]) {
            refunded = _shares[index];
            _paid[index] = false;
            fundedAmount -= refunded;
            _burn(msg.sender, refunded / CENT);
        }
        emit TenantWithdrew(msg.sender, index, refunded);

        if (refunded != 0) IERC20(address(stablecoin)).safeTransfer(msg.sender, refunded);
    }

    /// @notice Put a new tenant in a slot someone walked away from (US-26). The share stays
    ///         what it was when the lease was created.
    function fillSlot(uint256 index, address newTenant) external onlyLandlord inState(LeaseState.Funding) {
        if (block.timestamp >= fundingDeadline) revert FundingClosed();
        if (index >= _tenants.length || _tenants[index] != address(0)) revert SlotNotOpen(index);
        if (
            newTenant == address(0) || newTenant == landlord || newTenant == arbitrator
                || _slotPlusOne[newTenant] != 0
        ) revert InvalidTenant(newTenant);

        _tenants[index] = newTenant;
        _slotPlusOne[newTenant] = index + 1;
        emit SlotFilled(index, newTenant);
    }

    // ───────────────────────────── Roommate swap (US-12 to US-16, US-18) ─────────────────────────────

    /// @notice Start handing your slot to a replacement (US-12). The landlord must approve
    ///         `incoming` (US-13). After the claim window, `incoming` pays you `price` minus
    ///         any damage claims and takes your place, share tokens included (US-15).
    /// @dev Moves no money and no tokens; it only records the request.
    /// @param incoming The replacement's wallet. Not zero, the landlord, the arbitrator, a
    ///        current tenant, or a wallet already named in another open swap.
    /// @param price What `incoming` will pay you, in stablecoin base units: whole cents and
    ///        at least your share, so damage claims (capped at the share) always fit inside
    ///        it and can't be dodged with a low on-chain price.
    /// @return slot Your slot, which identifies the swap from now on.
    function requestSwap(address incoming, uint256 price)
        external
        inState(LeaseState.Active)
        returns (uint256 slot)
    {
        uint256 slotPlusOne = _slotPlusOne[msg.sender];
        if (slotPlusOne == 0) revert NotTenant();
        slot = slotPlusOne - 1;
        if (_swaps[slot].status != SwapStatus.None) revert SwapExists(slot);
        if (
            incoming == address(0) || incoming == landlord || incoming == arbitrator
                || _slotPlusOne[incoming] != 0 || _incomingSlotPlusOne[incoming] != 0
        ) revert InvalidTenant(incoming);
        uint256 share = _shares[slot];
        if (price < share) revert PriceTooLow(price, share);
        _requireCents(price);

        _swaps[slot] = Swap({
            incoming: incoming,
            status: SwapStatus.Requested,
            claimsCloseAt: 0,
            price: price,
            claimsTotal: 0,
            disputed: 0
        });
        _incomingSlotPlusOne[incoming] = slot + 1;
        emit SwapRequested(slot, msg.sender, incoming, price);
    }

    /// @notice Call off your swap any time before the replacement pays (US-18): while it
    ///         waits for the landlord or after approval. Claims filed against it are dropped
    ///         with it; they were never charged, because claims are paid only at completion.
    /// @param slot Your slot, as returned by requestSwap.
    function cancelSwap(uint256 slot) external inState(LeaseState.Active) {
        if (slot >= _tenants.length || _tenants[slot] != msg.sender) revert NotTenant();
        Swap storage s = _swaps[slot];
        if (s.status == SwapStatus.None) revert WrongSwapStatus(s.status);

        _clearSwap(slot);
        emit SwapCancelled(slot);
    }

    /// @notice Accept the incoming tenant (US-13). This opens a SWAP_CLAIM_WINDOW (3 days)
    ///         in which you can file damage claims against the departing share (US-14); the
    ///         incoming tenant can complete the swap once it closes (US-15).
    /// @dev Once approved, a swap can't be rejected; the departing tenant can still cancel.
    function approveSwap(uint256 slot) external onlyLandlord inState(LeaseState.Active) {
        Swap storage s = _swaps[slot];
        if (s.status != SwapStatus.Requested) revert WrongSwapStatus(s.status);

        uint64 closeAt = uint64(block.timestamp) + SWAP_CLAIM_WINDOW;
        s.status = SwapStatus.Approved;
        s.claimsCloseAt = closeAt;
        emit SwapApproved(slot, closeAt);
    }

    /// @notice Charge damage to the departing share during the claim window (US-14). The
    ///         amount comes out of what the incoming tenant pays the departing one, and goes
    ///         to you when the swap completes (US-15). Claims against one swap can add up to
    ///         at most the departing share.
    /// @dev Only the running total is stored; the event is the itemized record.
    /// @param amount Stablecoin base units, nonzero whole cents.
    /// @param description What was damaged and why it costs this much; must not be empty.
    /// @param evidenceHash SHA-256 of the evidence file; must be nonzero.
    /// @param evidenceURI Where the evidence file can be fetched; may be empty.
    function fileSwapClaim(
        uint256 slot,
        uint256 amount,
        string calldata description,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external onlyLandlord inState(LeaseState.Active) {
        Swap storage s = _openClaimWindow(slot);
        _requireCents(amount);
        if (bytes(description).length == 0) revert EmptyDescription();
        if (evidenceHash == bytes32(0)) revert ZeroHash();
        uint256 total = s.claimsTotal + amount;
        uint256 share = _shares[slot];
        if (total > share) revert ClaimsExceedShare(total, share);

        s.claimsTotal = total;
        emit SwapClaimFiled(slot, amount, description, evidenceHash, evidenceURI);
    }

    /// @notice End the claim window early, once you have filed everything (or have nothing
    ///         to file), so the incoming tenant can complete the swap now (US-14).
    function closeClaims(uint256 slot) external onlyLandlord inState(LeaseState.Active) {
        Swap storage s = _openClaimWindow(slot);
        uint64 closedAt = uint64(block.timestamp);
        s.claimsCloseAt = closedAt;
        emit SwapClaimsClosed(slot, closedAt);
    }

    /// @notice Dispute some or all of the damage claims against your departing share
    ///         (US-17), any time before the incoming tenant pays. When the swap completes,
    ///         `amount` is paid into the lease and locked for the arbitrator instead of going
    ///         to the landlord; the rest of the claims go to the landlord as usual. Calling
    ///         again replaces the amount. Cancelling the swap drops the dispute with it.
    /// @param slot Your slot, as returned by requestSwap.
    /// @param amount Nonzero whole cents, at most the claims filed so far.
    /// @param reason Which claim or claims, and why they are wrong; must not be empty.
    /// @param evidenceHash SHA-256 of your evidence file; may be zero.
    /// @param evidenceURI Where your evidence file can be fetched; may be empty.
    function disputeSwapClaims(
        uint256 slot,
        uint256 amount,
        string calldata reason,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external inState(LeaseState.Active) {
        if (slot >= _tenants.length || _tenants[slot] != msg.sender) revert NotTenant();
        Swap storage s = _swaps[slot];
        if (s.status != SwapStatus.Approved) revert WrongSwapStatus(s.status);
        _requireCents(amount);
        if (amount > s.claimsTotal) revert DisputeExceedsClaims(amount, s.claimsTotal);
        if (bytes(reason).length == 0) revert EmptyDescription();

        s.disputed = amount;
        emit SwapClaimsDisputed(slot, amount, reason, evidenceHash, evidenceURI);
    }

    /// @notice Pay the departing tenant and take over their slot (US-15). Approve this
    ///         contract on the stablecoin for the swap's `price` first. The departing tenant
    ///         gets `price - claimsTotal`, the landlord gets `claimsTotal` minus any amount
    ///         the departing tenant disputes, which goes into the lease and waits for the
    ///         arbitrator (US-17). The share tokens move to you in the same transaction. You
    ///         start with a clean share: earlier claims and their dispute stay with the
    ///         departing tenant (US-16).
    /// @dev The deposit itself never moves: the payment goes from the incoming tenant
    ///      straight to the recipients. Only a disputed amount enters the lease, and it is
    ///      added to fundedAmount and disputesLocked, so the invariant holds. Tokens
    ///      move through the internal _transfer; public transfers stay disabled (US-11).
    ///      Checks → effects → interactions, and nonReentrant: the slot is handed over
    ///      before any coin moves, so a callback from the coin finds the old tenant gone.
    function completeSwap(uint256 slot) external nonReentrant inState(LeaseState.Active) {
        Swap storage s = _swaps[slot];
        if (s.status != SwapStatus.Approved) revert WrongSwapStatus(s.status);
        if (msg.sender != s.incoming) revert NotIncoming();
        if (block.timestamp < s.claimsCloseAt) revert ClaimWindowOpen(s.claimsCloseAt);

        uint256 locked = s.disputed;
        uint256 toLandlord = s.claimsTotal - locked;
        uint256 toDeparting = s.price - s.claimsTotal;
        address departing = _tenants[slot];
        _clearSwap(slot);

        // Hand the slot over. It stays paid: the deposit for it is still in the lease.
        _tenants[slot] = msg.sender;
        delete _slotPlusOne[departing];
        _slotPlusOne[msg.sender] = slot + 1;
        _transfer(departing, msg.sender, _shares[slot] / CENT);
        emit SwapCompleted(slot, departing, msg.sender, toDeparting, toLandlord);
        if (locked != 0) {
            fundedAmount += locked;
            emit SwapDisputeLocked(_openDispute(departing, slot, DisputeKind.SwapClaims, 0, locked), slot, departing, locked);
        }

        IERC20 coin = IERC20(address(stablecoin));
        if (toDeparting != 0) coin.safeTransferFrom(msg.sender, departing, toDeparting);
        if (toLandlord != 0) coin.safeTransferFrom(msg.sender, landlord, toLandlord);
        if (locked != 0) coin.safeTransferFrom(msg.sender, address(this), locked);
    }

    /// @notice Turn down the incoming tenant (US-13). The request is deleted; the tenant
    ///         can ask again, with the same or another replacement.
    function rejectSwap(uint256 slot) external onlyLandlord inState(LeaseState.Active) {
        Swap storage s = _swaps[slot];
        if (s.status != SwapStatus.Requested) revert WrongSwapStatus(s.status);

        _clearSwap(slot);
        emit SwapRejected(slot);
    }

    /// @notice The open swap on `slot`; status None if there isn't one.
    function swapOf(uint256 slot) external view returns (Swap memory) {
        return _swaps[slot];
    }

    // ───────────────────────────── Move-out (US-19 to US-22) ─────────────────────────────

    /// @notice Mark the lease vacated: the tenants have moved out, and the landlord has
    ///         DEDUCTION_WINDOW (14 days) to file itemized deductions (US-19). The landlord
    ///         can do this any time, e.g. for an agreed early move-out; starting the clock
    ///         early only shortens the landlord's own window. If the landlord doesn't, any
    ///         tenant can once the lease has ended.
    /// @dev Cancels every open roommate swap, so no incoming wallet stays reserved.
    function vacate() external inState(LeaseState.Active) {
        if (msg.sender != landlord) {
            if (_slotPlusOne[msg.sender] == 0) revert NotTenant();
            // LAW: NY GOL § 7-108: the 14-day clock runs from move-out; tenants can start
            // it themselves once the lease is over.
            if (block.timestamp < leaseEnd) revert LeaseNotOver(leaseEnd);
        }

        uint64 now_ = uint64(block.timestamp);
        uint64 closeAt = now_ + DEDUCTION_WINDOW;
        state = LeaseState.Vacated;
        vacatedAt = now_;
        deductionsCloseAt = closeAt;

        uint256 count = _tenants.length;
        for (uint256 i; i < count; ++i) {
            if (_swaps[i].status != SwapStatus.None) {
                _clearSwap(i);
                emit SwapCancelled(i);
            }
        }
        emit LeaseVacated(msg.sender, now_, closeAt);
    }

    /// @notice File one itemized deduction against one or more tenants (US-20), before the
    ///         deduction window closes. A line naming one slot charges it the whole amount.
    ///         A line naming several splits the amount by their shares, each part rounded
    ///         down to whole cents, so up to one cent per named slot isn't charged; `applied`
    ///         in the event shows what was. The parts are burned from the tenants' share
    ///         tokens now, so a token balance always shows what its holder will get back;
    ///         the coins go to you with collectDeductions() once the window closes.
    /// @dev Since vacate() the slots can't change hands, so each part is charged to the
    ///      slot's current tenant. A newcomer from a roommate swap carries the slot from
    ///      then on; the landlord's chance to charge the leaver was the swap's claim window.
    /// @param amount Stablecoin base units, nonzero whole cents.
    /// @param slots Bitmask of the slots it applies to (bit i = slot i): nonzero, existing
    ///        slots only. No slot's total deductions can go above its share.
    /// @param description What was damaged and why it costs this much; must not be empty.
    /// @param evidenceHash SHA-256 of the evidence file; must be nonzero.
    /// @param evidenceURI Where the evidence file can be fetched; may be empty.
    /// @return id The line's ID.
    function fileDeduction(
        uint256 amount,
        uint8 slots,
        string calldata description,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external onlyLandlord inState(LeaseState.Vacated) returns (uint256 id) {
        // LAW: NY GOL § 7-108: the itemized statement is due within 14 days of move-out;
        // nothing filed after that can be kept.
        if (block.timestamp >= deductionsCloseAt) revert DeductionWindowClosed();
        _requireCents(amount);
        if (bytes(description).length == 0) revert EmptyDescription();
        if (evidenceHash == bytes32(0)) revert ZeroHash();
        if (slots == 0 || slots >> _tenants.length != 0) revert BadSlots(slots);

        id = deductions.length;
        uint256 applied = _chargeSlots(id, amount, slots);
        if (applied == 0) revert ZeroAmount(); // too small to give any slot a whole cent

        deductionsOwed += applied;
        deductions.push(
            Deduction({amount: SafeCast.toUint128(amount), applied: SafeCast.toUint120(applied), slots: slots})
        );
        emit DeductionFiled(id, amount, applied, slots, description, evidenceHash, evidenceURI);
    }

    /// @notice End the deduction window before day 14, once you have filed everything (or
    ///         have nothing to file), so the tenants can redeem now.
    function closeDeductions() external onlyLandlord inState(LeaseState.Vacated) {
        if (block.timestamp >= deductionsCloseAt) revert DeductionWindowClosed();
        uint64 closedAt = uint64(block.timestamp);
        deductionsCloseAt = closedAt;
        emit DeductionsClosed(closedAt);
    }

    /// @notice Dispute your part of deduction `line` (US-23), until DISPUTE_WINDOW (7 days)
    ///         after the deduction window closes. Your part is locked for the arbitrator,
    ///         and the landlord can't collect it. Nothing else changes: you still redeem the
    ///         rest of your share as usual, and the other tenants' parts of the line are
    ///         theirs to dispute or not. The arbitrator splits the locked part between you
    ///         and the landlord (US-24); if they don't decide within ARBITRATION_WINDOW (30
    ///         days), it all comes back to you.
    /// @param line The deduction line's ID.
    /// @param reason Why the deduction is wrong; must not be empty.
    /// @param evidenceHash SHA-256 of your evidence file; may be zero, e.g. when the move-in
    ///        report already shows it.
    /// @param evidenceURI Where your evidence file can be fetched; may be empty.
    /// @return id The dispute's ID.
    function disputeDeduction(
        uint256 line,
        string calldata reason,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external inState(LeaseState.Vacated) returns (uint256 id) {
        if (block.timestamp >= disputesCloseAt()) revert DisputeWindowClosed();
        if (bytes(reason).length == 0) revert EmptyDescription();
        uint256 slot;
        uint256 part;
        (id, slot, part) = _lockLinePart(line);
        emit DeductionDisputed(id, line, slot, msg.sender, part, reason, evidenceHash, evidenceURI);
    }

    /// @notice Decide dispute `id` (US-24): `toTenant` goes to the tenant and `toLandlord`
    ///         to the landlord, now. Arbitrator only, and only within ARBITRATION_WINDOW
    ///         (30 days) of the lock. The two parts must add up to the locked amount.
    /// @dev The arbitrator can move only the locked amount, nothing else in the lease.
    function resolveDispute(uint256 id, uint256 toTenant, uint256 toLandlord) external nonReentrant {
        if (msg.sender != arbitrator) revert NotArbitrator();
        Dispute storage d = _disputeOpen(id);
        if (block.timestamp >= d.openedAt + ARBITRATION_WINDOW) revert ArbitrationClosed();
        uint256 amount = d.amount;
        if (toTenant + toLandlord != amount) revert SplitMismatch(toTenant, toLandlord, amount);
        if (toTenant % CENT != 0) revert NotWholeCents(toTenant);

        address tenant = d.tenant;
        _closeDispute(d, DisputeStatus.Resolved, toTenant);
        emit DisputeResolved(id, tenant, toTenant, toLandlord);
        _settleIfDone();

        IERC20 coin = IERC20(address(stablecoin));
        if (toTenant != 0) coin.safeTransfer(tenant, toTenant);
        if (toLandlord != 0) coin.safeTransfer(landlord, toLandlord);
    }

    /// @notice Pay the whole locked amount of dispute `id` to the tenant, once the
    ///         arbitrator has let ARBITRATION_WINDOW (30 days) pass without deciding.
    ///         Anyone can call it. The landlord chose the arbitrator, so the landlord bears
    ///         the risk of one who never acts.
    function releaseDispute(uint256 id) external nonReentrant {
        Dispute storage d = _disputeOpen(id);
        uint64 deadline = d.openedAt + ARBITRATION_WINDOW;
        if (block.timestamp < deadline) revert ArbitrationOpen(deadline);

        address tenant = d.tenant;
        uint256 amount = d.amount;
        _closeDispute(d, DisputeStatus.TimedOut, amount);
        emit DisputeTimedOut(id, tenant, amount);
        _settleIfDone();

        IERC20(address(stablecoin)).safeTransfer(tenant, amount);
    }

    /// @notice Take your deposit back once the deduction window has closed (US-21, US-22):
    ///         your share minus the deductions charged to your slot. All your share tokens
    ///         are burned; since deductions already burned their part, you are paid one cent
    ///         per token. With no deductions that is 100% of your share (US-21).
    /// @dev Pull, so one tenant who never redeems can't hold up anyone else. Checks →
    ///      effects → interactions, and nonReentrant.
    function redeem() external nonReentrant inState(LeaseState.Vacated) {
        _requireWindowClosed();
        uint256 tokens = balanceOf(msg.sender);
        // Only tenants hold share tokens, and they can't be transferred (US-11).
        if (tokens == 0) revert NothingToRedeem();
        uint256 slot = _slotPlusOne[msg.sender] - 1;

        uint256 amount = tokens * CENT;
        fundedAmount -= amount;
        _burn(msg.sender, tokens);
        emit Redeemed(msg.sender, slot, amount, deducted[slot]);
        _settleIfDone();

        IERC20(address(stablecoin)).safeTransfer(msg.sender, amount);
    }

    /// @notice Take every deduction charged to the tenants that isn't disputed, once the
    ///         tenants' dispute window has closed: DISPUTE_WINDOW (7 days) after the
    ///         deduction window (US-20, sprint 5 decision 1). Independent of the tenants:
    ///         you don't wait for them to redeem. Disputed parts reach you only through the
    ///         arbitrator (US-24).
    function collectDeductions() external nonReentrant onlyLandlord inState(LeaseState.Vacated) {
        uint64 closeAt = disputesCloseAt();
        if (block.timestamp < closeAt) revert DisputeWindowOpen(closeAt);
        uint256 amount = deductionsOwed;
        if (amount == 0) revert NothingToCollect();

        deductionsOwed = 0;
        fundedAmount -= amount;
        emit DeductionsCollected(amount);
        _settleIfDone();

        IERC20(address(stablecoin)).safeTransfer(landlord, amount);
    }

    /// @notice Number of deduction lines filed; line IDs run from 0 to this minus 1.
    function deductionCount() external view returns (uint256) {
        return deductions.length;
    }

    /// @notice Number of disputes opened; dispute IDs run from 0 to this minus 1.
    function disputeCount() external view returns (uint256) {
        return disputes.length;
    }

    /// @notice End of the tenants' window to dispute deductions, and the time from which
    ///         the landlord can collect: DISPUTE_WINDOW after deductionsCloseAt. 0 until
    ///         the lease is vacated.
    function disputesCloseAt() public view returns (uint64) {
        uint64 closeAt = deductionsCloseAt;
        return closeAt == 0 ? 0 : closeAt + DISPUTE_WINDOW;
    }

    // ───────────────────────────── Reads (US-04) ─────────────────────────────
    // Small reads only. The composite views for the UI (termsFor, getTenants) live in
    // LeaseLens, built from these, so they don't take space in this contract (sprint 4 T1).

    /// @notice Number of slots, open ones included. Fixed at creation.
    function tenantCount() external view returns (uint256) {
        return _tenants.length;
    }

    /// @notice Slot `index`: its tenant (zero address if open after a walk-away, US-26),
    ///         its share and whether that share is paid in. Reverts past the last slot.
    function slotAt(uint256 index) external view returns (address tenant, uint256 share, bool paid) {
        return (_tenants[index], _shares[index], _paid[index]);
    }

    /// @notice Whether `account` is a current tenant whose share is paid in.
    function hasPaid(address account) external view returns (bool) {
        uint256 slot = _slotPlusOne[account];
        return slot != 0 && _paid[slot - 1];
    }

    /// @notice The share `account` owes or holds; 0 if it isn't a tenant.
    function shareOf(address account) external view returns (uint256) {
        uint256 slot = _slotPlusOne[account];
        return slot == 0 ? 0 : _shares[slot - 1];
    }

    /// @notice Whether `account` is currently a tenant on this lease.
    function isTenant(address account) external view returns (bool) {
        return _slotPlusOne[account] != 0;
    }

    // ───────────────────────────── Share token (US-07, US-11) ─────────────────────────────

    /// @notice 2 decimals: one token unit is one cent of deposit.
    function decimals() public pure override returns (uint8) {
        return 2;
    }

    /// @notice Disabled: share tokens can't be sold or given away (US-11).
    function transfer(address, uint256) public pure override returns (bool) {
        revert TransfersDisabled();
    }

    /// @notice Disabled: share tokens can't be sold or given away (US-11).
    function transferFrom(address, address, uint256) public pure override returns (bool) {
        revert TransfersDisabled();
    }

    /// @notice Disabled, so no allowance can ever be set for a share token (US-11).
    function approve(address, uint256) public pure override returns (bool) {
        revert TransfersDisabled();
    }

    // ───────────────────────────── Internal ─────────────────────────────

    /// @dev The slot's swap, if it is approved and its claim window is still open.
    function _openClaimWindow(uint256 slot) private view returns (Swap storage s) {
        s = _swaps[slot];
        if (s.status != SwapStatus.Approved) revert WrongSwapStatus(s.status);
        if (block.timestamp >= s.claimsCloseAt) revert ClaimWindowClosed();
    }

    /// @dev Splits deduction `id` of `amount` across the slots in `slots` by share, each part
    ///      rounded down to whole cents (sprint 3, decision 3), and charges each slot its
    ///      part by burning that many share tokens. Returns the total charged.
    function _chargeSlots(uint256 id, uint256 amount, uint8 slots) private returns (uint256 applied) {
        uint256 count = _tenants.length;
        uint256 named = _namedShares(slots);
        for (uint256 i; i < count; ++i) {
            if (slots & (1 << i) == 0) continue;
            uint256 share = _shares[i];
            uint256 part = _part(amount, share, named);
            if (part == 0) continue;
            uint256 total = deducted[i] + part;
            if (total > share) revert DeductionsExceedShare(i, total, share);
            deducted[i] = total;
            applied += part;
            address tenant = _tenants[i];
            _burn(tenant, part / CENT);
            emit DeductionCharged(id, i, tenant, part);
        }
    }

    /// @dev Sum of the shares of the slots in `slots`.
    function _namedShares(uint8 slots) private view returns (uint256 named) {
        uint256 count = _tenants.length;
        for (uint256 i; i < count; ++i) {
            if (slots & (1 << i) != 0) named += _shares[i];
        }
    }

    /// @dev One slot's part of a deduction of `amount` split over `named` shares, rounded
    ///      down to whole cents. Shares never change, so this gives the same part at
    ///      filing (_chargeSlots) and at a dispute (_lockLinePart).
    function _part(uint256 amount, uint256 share, uint256 named) private pure returns (uint256) {
        return (amount * share / named) / CENT * CENT;
    }

    /// @dev Locks the caller's part of deduction `line` in a new dispute: the part leaves
    ///      deductionsOwed, so the landlord can't collect it, and joins disputesLocked.
    function _lockLinePart(uint256 line) private returns (uint256 id, uint256 slot, uint256 part) {
        uint256 slotPlusOne = _slotPlusOne[msg.sender];
        if (slotPlusOne == 0) revert NotTenant();
        slot = slotPlusOne - 1;
        if (line >= deductions.length) revert NothingToDispute();
        Deduction memory d = deductions[line];
        uint8 bit = uint8(1 << slot);
        if (d.slots & bit == 0) revert NothingToDispute();
        if (disputedSlots[line] & bit != 0) revert AlreadyDisputed();
        part = _part(d.amount, _shares[slot], _namedShares(d.slots));
        if (part == 0) revert NothingToDispute(); // rounded to 0 at filing: nothing was charged

        disputedSlots[line] |= bit;
        deductionsOwed -= part;
        id = _openDispute(msg.sender, slot, DisputeKind.Deduction, line, part);
    }

    /// @dev Records a new open dispute holding `amount`, which must already be in the lease
    ///      (or arrive in the same transaction), and adds it to disputesLocked.
    function _openDispute(address tenant, uint256 slot, DisputeKind kind, uint256 line, uint256 amount)
        private
        returns (uint256 id)
    {
        id = disputes.length;
        disputesLocked += amount;
        disputes.push(
            Dispute({
                tenant: tenant,
                openedAt: uint64(block.timestamp),
                slot: uint8(slot),
                kind: kind,
                status: DisputeStatus.Open,
                amount: SafeCast.toUint96(amount),
                toTenant: 0,
                line: uint64(line)
            })
        );
    }

    /// @dev Dispute `id`, if it exists and is still open.
    function _disputeOpen(uint256 id) private view returns (Dispute storage d) {
        if (id >= disputes.length || disputes[id].status != DisputeStatus.Open) revert DisputeNotOpen(id);
        d = disputes[id];
    }

    /// @dev Closes an open dispute and takes its amount out of the lease's books. The
    ///      caller pays it out afterwards (checks → effects → interactions).
    function _closeDispute(Dispute storage d, DisputeStatus status, uint256 toTenant) private {
        uint256 amount = d.amount;
        d.status = status;
        d.toTenant = uint96(toTenant); // <= amount, which fits
        disputesLocked -= amount;
        fundedAmount -= amount;
    }

    function _requireWindowClosed() private view {
        if (block.timestamp < deductionsCloseAt) revert DeductionWindowOpen(deductionsCloseAt);
    }

    /// @dev The last payout of a vacated lease settles it: nothing is left to pay anyone.
    function _settleIfDone() private {
        if (fundedAmount == 0) {
            state = LeaseState.Settled;
            emit LeaseSettled();
        }
    }

    /// @dev Deletes a slot's swap and frees its incoming wallet for another swap.
    function _clearSwap(uint256 slot) private {
        delete _incomingSlotPlusOne[_swaps[slot].incoming];
        delete _swaps[slot];
    }

    function _expire() private {
        state = LeaseState.Cancelled;
        emit FundingExpired(fundedAmount);
    }

    function _requireCents(uint256 amount) private pure {
        if (amount == 0) revert ZeroAmount();
        if (amount % CENT != 0) revert NotWholeCents(amount);
    }
}

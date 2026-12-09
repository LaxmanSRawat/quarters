// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {LeaseState, LeaseParams, LeaseTerms} from "./LeaseTypes.sol";

/// @title LeaseEscrow
/// @notice Holds one apartment's security deposit and enforces its terms. The contract is
///         also the lease's share token: an ERC-20 with 2 decimals, so 1 unit = $0.01 and a
///         $600 share shows as 600.00 in a wallet (US-07).
/// @dev The constructor validates every lease-setup rule (US-01, US-02, US-03), so any
///      escrow enforces them no matter who deploys it. Use leases registered by the
///      LeaseFactory; `factory` records the deployer so the UI can check that.
///      Share tokens can't be transferred or approved (US-11); only this contract's own
///      mint, burn and (sprint 3) swap paths move them.
contract LeaseEscrow is ERC20 {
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

    // ───────────────────────────── Lease terms ─────────────────────────────

    address public immutable factory;
    uint256 public immutable leaseId;
    address public immutable landlord;
    address public immutable arbitrator;
    IERC20Metadata public immutable stablecoin;
    uint256 public immutable monthlyRent;
    uint256 public immutable depositTotal;
    uint64 public immutable fundingDeadline;
    uint64 public immutable leaseEnd;

    LeaseState public state;
    /// @notice Amount deposited so far. Stays 0 until funding (US-06) exists.
    uint256 public fundedAmount;
    bytes32 public moveInReportHash;
    string public moveInReportURI;

    /// @dev Slot i holds a tenant and the share fixed for that slot. A slot's share never
    ///      changes; its tenant can be replaced only after a walk-away (US-26).
    address[] internal _tenants;
    uint256[] internal _shares;
    /// @dev tenant => slot index + 1 (0 = not a tenant).
    mapping(address => uint256) internal _slotPlusOne;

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

    // ───────────────────────────── Errors ─────────────────────────────

    error NotLandlord();
    error NotTenant();
    error WrongState(LeaseState current);
    error ReportLocked();
    error ZeroHash();
    error SlotNotOpen(uint256 index);
    error TransfersDisabled();

    // ───────────────────────────── Modifiers ─────────────────────────────

    modifier onlyLandlord() {
        if (msg.sender != landlord) revert NotLandlord();
        _;
    }

    modifier inState(LeaseState expected) {
        if (state != expected) revert WrongState(state);
        _;
    }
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

    // ───────────────────────────── Setup ─────────────────────────────

    /// @param leaseId_ ID assigned by the factory (later also the share-token ID).
    /// @param landlord_ The lease creator; the factory passes its caller.
    /// @param stablecoin_ Deposit currency; must have 6 decimals.
    /// @param p Lease terms; see LeaseParams.
    constructor(uint256 leaseId_, address landlord_, address stablecoin_, LeaseParams memory p)
        ERC20(
            string.concat("Lease #", Strings.toString(leaseId_), " Deposit Share"),
            string.concat("DEP", Strings.toString(leaseId_))
        )
    {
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
    /// @dev Locks at the first deposit, so no tenant pays against one report and then
    ///      finds another. `fundedAmount` stays 0 until US-06, so the lock only bites then.
    /// @param hash SHA-256 of the report file (e.g. a PDF or a zip of photos). Must be nonzero.
    /// @param uri Where the file can be fetched, e.g. ipfs://...; may be empty.
    function setMoveInReport(bytes32 hash, string calldata uri) external onlyLandlord {
        if (state != LeaseState.Funding || fundedAmount != 0) revert ReportLocked();
        if (hash == bytes32(0)) revert ZeroHash();
        moveInReportHash = hash;
        moveInReportURI = uri;
        emit MoveInReportSet(hash, uri);
    }

    // ───────────────────────────── Backing out before full funding ─────────────────────────────

    /// @notice Cancel a lease that isn't fully funded yet (US-25).
    /// @dev Only flips the state. Paid tenants pull their refunds with withdrawRefund()
    ///      (sprint 2), so one bad tenant address can't block the cancel.
    function cancelLease() external onlyLandlord inState(LeaseState.Funding) {
        state = LeaseState.Cancelled;
        emit LeaseCancelled(fundedAmount);
    }

    /// @notice Leave the lease before it is fully funded (US-26). The slot reopens with
    ///         its share unchanged; the landlord can fill it or cancel the lease.
    /// @dev Sprint 2 adds the refund of what the caller paid and the burn of their tokens.
    function walkAway() external inState(LeaseState.Funding) {
        uint256 slot = _slotPlusOne[msg.sender];
        if (slot == 0) revert NotTenant();
        uint256 index = slot - 1;

        _tenants[index] = address(0);
        delete _slotPlusOne[msg.sender];

        uint256 refunded = 0; // sprint 2: refund this tenant's deposit
        emit TenantWithdrew(msg.sender, index, refunded);
    }

    /// @notice Put a new tenant in a slot someone walked away from (US-26). The share stays
    ///         what it was when the lease was created.
    function fillSlot(uint256 index, address newTenant) external onlyLandlord inState(LeaseState.Funding) {
        if (index >= _tenants.length || _tenants[index] != address(0)) revert SlotNotOpen(index);
        if (
            newTenant == address(0) || newTenant == landlord || newTenant == arbitrator
                || _slotPlusOne[newTenant] != 0
        ) revert InvalidTenant(newTenant);

        _tenants[index] = newTenant;
        _slotPlusOne[newTenant] = index + 1;
        emit SlotFilled(index, newTenant);
    }

    // ───────────────────────────── Reads (US-04) ─────────────────────────────

    /// @notice The lease terms as `account` sees them: rent, their share, arbitrator,
    ///         timer lengths and the move-in report.
    /// @dev Takes an address rather than reading msg.sender, so the UI, a block explorer
    ///      or a test can look up any account's view.
    function termsFor(address account) external view returns (LeaseTerms memory t) {
        uint256 slot = _slotPlusOne[account];
        t.leaseId = leaseId;
        t.landlord = landlord;
        t.arbitrator = arbitrator;
        t.stablecoin = address(stablecoin);
        t.monthlyRent = monthlyRent;
        t.depositTotal = depositTotal;
        t.fundedAmount = fundedAmount;
        t.isTenant = slot != 0;
        t.myShare = slot == 0 ? 0 : _shares[slot - 1];
        t.state = state;
        t.fundingDeadline = fundingDeadline;
        t.leaseEnd = leaseEnd;
        t.swapClaimWindow = SWAP_CLAIM_WINDOW;
        t.deductionWindow = DEDUCTION_WINDOW;
        t.moveInReportHash = moveInReportHash;
        t.moveInReportURI = moveInReportURI;
    }

    /// @notice Every slot's tenant and share, in creation order. An open slot (after a
    ///         walk-away, US-26) shows the zero address with its share unchanged.
    function getTenants() external view returns (address[] memory tenants, uint256[] memory shares) {
        return (_tenants, _shares);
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

    function _requireCents(uint256 amount) private pure {
        if (amount == 0) revert ZeroAmount();
        if (amount % CENT != 0) revert NotWholeCents(amount);
    }
}

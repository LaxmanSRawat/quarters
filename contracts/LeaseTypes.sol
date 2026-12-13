// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Lifecycle of one lease.
/// Funding → Active → Vacated → Settled, or Funding → Cancelled.
enum LeaseState {
    Funding,
    Active,
    Vacated,
    Settled,
    Cancelled
}

/// @notice Terms a landlord fixes when creating a lease (US-01, US-03, US-05).
/// @dev All amounts are stablecoin base units (6 decimals) and must be whole cents.
struct LeaseParams {
    uint256 monthlyRent;
    uint256 depositTotal; // must equal sum(shares) and be <= monthlyRent
    address[] tenants;
    uint256[] shares; // same order as tenants
    address arbitrator;
    uint64 fundingDeadline; // unix seconds, after creation
    uint64 leaseEnd; // unix seconds, after fundingDeadline
    bytes32 moveInReportHash; // optional; 0 = not set yet
    string moveInReportURI; // optional, e.g. ipfs://...
}

/// @notice Everything a tenant needs to review before paying (US-04), from one account's view.
/// @dev Returned by LeaseLens.termsFor(lease, account).
struct LeaseTerms {
    uint256 leaseId;
    address landlord;
    address arbitrator;
    address stablecoin;
    uint256 monthlyRent;
    uint256 depositTotal;
    uint256 fundedAmount;
    uint256 myShare; // 0 if the account isn't a tenant
    bool isTenant;
    bool myPaid; // whether the account's share is paid in
    LeaseState state;
    uint64 fundingDeadline;
    uint64 leaseEnd;
    uint64 swapClaimWindow; // seconds
    uint64 deductionWindow; // seconds
    bytes32 moveInReportHash;
    string moveInReportURI;
    // Roommate swap (sprint 3): the open swap the account is part of, if any.
    Swap mySwap; // status None if the account is in no open swap
    uint256 mySwapSlot; // the slot being swapped; 0 when mySwap.status is None
    bool isIncoming; // true if the account is the incoming tenant, false if departing
    // Move-out (sprint 4).
    uint64 vacatedAt; // 0 until the lease is vacated (US-19)
    uint64 deductionsCloseAt; // deductions accepted before this, redeem and collect from it (US-20 to US-22)
    uint256 deductionCount; // itemized lines filed so far
    uint256 deductionsOwed; // charged to tenants, not yet collected by the landlord
    uint256 myDeducted; // total charged to the account's slot; 0 if not a tenant
    uint256 myRedeemable; // share tokens × CENT: what redeem() pays the account once the window closes
}

/// @notice Where a roommate swap stands (sprint 3). A completed or cancelled swap is deleted,
///         so its slot reads None again and can start a new one.
enum SwapStatus {
    None,
    Requested, // waiting for the landlord (US-13)
    Approved // claim window open or closed; waiting for the incoming tenant to pay (US-14, US-15)
}

/// @notice One slot's open swap: the departing tenant hands the slot to `incoming` (US-12).
/// @dev Amounts are stablecoin base units, whole cents.
struct Swap {
    address incoming;
    SwapStatus status;
    uint64 claimsCloseAt; // 0 until approved; then approval time + SWAP_CLAIM_WINDOW, or earlier if closed
    uint256 price; // what the incoming tenant pays; at least the slot's share
    uint256 claimsTotal; // damage claimed against the departing share; at most the share
}

/// @notice One itemized move-out deduction (US-20). Line IDs count from 0 in filing order;
///         sprint 5 disputes a line by its ID. Fits one storage slot.
/// @dev The description, evidence hash and URI are only in the DeductionFiled event, and
///      each slot's part only in DeductionCharged.
struct Deduction {
    uint128 amount; // what the landlord filed, stablecoin base units
    uint120 applied; // what was charged: the sum of the parts, each rounded down to whole cents
    uint8 slots; // bitmask of the slots it applies to (bit i = slot i)
}

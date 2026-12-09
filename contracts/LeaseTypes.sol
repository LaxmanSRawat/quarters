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

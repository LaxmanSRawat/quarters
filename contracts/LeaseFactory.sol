// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LeaseEscrow} from "./LeaseEscrow.sol";
import {LeaseParams} from "./LeaseTypes.sol";

/// @title LeaseFactory
/// @notice Creates one LeaseEscrow per apartment lease and keeps the list of genuine leases.
/// @dev Each lease is an EIP-1167 clone of one LeaseEscrow implementation (45 bytes of
///      code that forwards every call to it), created and initialized in one transaction.
///      The factory never carries LeaseEscrow's code, so neither contract crowds the
///      other's size limit, and a new lease costs far less gas than a full deployment.
///      The owner is the platform admin. Lease rules are checked in LeaseEscrow.initialize,
///      so a lease that breaks them is never created or registered.
///      The UI should trust only leases for which `isLease` is true.
///      In an emergency the owner can pause lease creation (sprint 5). The pause reaches
///      only this factory: leases have no admin, so every existing lease and its deposit
///      carries on as before.
contract LeaseFactory is Ownable, Pausable {
    /// @notice Deposit currency for every lease this factory creates.
    address public immutable stablecoin;
    /// @notice The LeaseEscrow every lease is a clone of.
    address public immutable implementation;

    address[] internal _leases;
    mapping(address => bool) public isLease;
    mapping(address => uint256[]) internal _leaseIdsByLandlord;

    /// @notice A landlord created a lease (US-01). `leaseId` will also be its share-token ID.
    event LeaseCreated(
        uint256 indexed leaseId,
        address indexed lease,
        address indexed landlord,
        address arbitrator,
        uint256 monthlyRent,
        uint256 depositTotal
    );

    error ZeroAddress();
    error UnknownLease(uint256 leaseId);

    /// @param stablecoin_ Deposit currency (6 decimals; each lease checks this).
    /// @param implementation_ A deployed LeaseEscrow, used only as the code for clones.
    constructor(address stablecoin_, address implementation_) Ownable(msg.sender) {
        if (stablecoin_ == address(0) || implementation_ == address(0)) revert ZeroAddress();
        stablecoin = stablecoin_;
        implementation = implementation_;
    }

    /// @notice Create a lease with the caller as landlord (US-01). It starts in Funding.
    /// @param p Lease terms; reverts with the LeaseEscrow error for any rule it breaks.
    /// @return leaseId The new lease's ID, counting from 0.
    /// @return lease The new lease's address (a clone of `implementation`).
    function createLease(LeaseParams calldata p) external whenNotPaused returns (uint256 leaseId, address lease) {
        leaseId = _leases.length;
        lease = Clones.clone(implementation);
        LeaseEscrow(lease).initialize(leaseId, msg.sender, stablecoin, p);

        _leases.push(lease);
        isLease[lease] = true;
        _leaseIdsByLandlord[msg.sender].push(leaseId);

        emit LeaseCreated(leaseId, lease, msg.sender, p.arbitrator, p.monthlyRent, p.depositTotal);
    }

    /// @notice Stop new leases in an emergency, e.g. a bug found in the LeaseEscrow
    ///         implementation. Existing leases are not affected: nobody can pause them.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Allow new leases again.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Number of leases created so far.
    function leaseCount() external view returns (uint256) {
        return _leases.length;
    }

    /// @notice Address of the lease with this ID.
    function leaseAt(uint256 leaseId) external view returns (address) {
        if (leaseId >= _leases.length) revert UnknownLease(leaseId);
        return _leases[leaseId];
    }

    /// @notice IDs of every lease `landlord` has created, oldest first.
    function leasesOf(address landlord) external view returns (uint256[] memory) {
        return _leaseIdsByLandlord[landlord];
    }
}

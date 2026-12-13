// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LeaseEscrow} from "./LeaseEscrow.sol";
import {LeaseTerms, SwapStatus, Swap, Deduction} from "./LeaseTypes.sol";

/// @title LeaseLens
/// @notice Read-only views over any LeaseEscrow, for the UI and block explorers: the
///         lease terms from one account's side (US-04), the full tenant list and the
///         itemized move-out deductions (US-20).
/// @dev Holds no state and has no owner; deployed once and used for every lease. It reads
///      only the lease's public getters, so it trusts whatever lease it is pointed at:
///      check `LeaseFactory.isLease(lease)` before showing a lease as genuine.
///      These views lived in LeaseEscrow until sprint 4 T1 and moved here to keep the
///      lease under the contract-size limit (EIP-170) as move-out and disputes land.
contract LeaseLens {
    /// @notice The lease terms as `account` sees them: rent, their share, arbitrator,
    ///         timer lengths, the move-in report, any roommate swap they are part of (as
    ///         the departing tenant or the incoming one), and at move-out the deduction
    ///         window, what has been charged to them and what they will get back.
    /// @dev Takes an address rather than reading msg.sender, so the UI, a block explorer
    ///      or a test can look up any account's view. A lease has at most 5 slots, so
    ///      finding the account's slot and swap by scanning is cheap.
    function termsFor(LeaseEscrow lease, address account) external view returns (LeaseTerms memory t) {
        t.leaseId = lease.leaseId();
        t.landlord = lease.landlord();
        t.arbitrator = lease.arbitrator();
        t.stablecoin = address(lease.stablecoin());
        t.monthlyRent = lease.monthlyRent();
        t.depositTotal = lease.depositTotal();
        t.fundedAmount = lease.fundedAmount();
        t.state = lease.state();
        t.fundingDeadline = lease.fundingDeadline();
        t.leaseEnd = lease.leaseEnd();
        t.swapClaimWindow = lease.SWAP_CLAIM_WINDOW();
        t.deductionWindow = lease.DEDUCTION_WINDOW();
        t.moveInReportHash = lease.moveInReportHash();
        t.moveInReportURI = lease.moveInReportURI();
        t.vacatedAt = lease.vacatedAt();
        t.deductionsCloseAt = lease.deductionsCloseAt();
        t.deductionCount = lease.deductionCount();
        t.deductionsOwed = lease.deductionsOwed();

        // An open slot holds the zero address, so the zero account never matches one.
        if (account == address(0)) return t;
        uint256 count = lease.tenantCount();
        for (uint256 i; i < count; ++i) {
            (address tenant, uint256 share, bool paid) = lease.slotAt(i);
            if (tenant == account) {
                t.isTenant = true;
                t.myShare = share;
                t.myPaid = paid;
                t.myDeducted = lease.deducted(i);
                t.myRedeemable = lease.balanceOf(account) * lease.CENT();
                Swap memory s = lease.swapOf(i);
                if (s.status != SwapStatus.None) {
                    t.mySwap = s;
                    t.mySwapSlot = i;
                }
                // A wallet is never both a tenant and an incoming tenant (requestSwap
                // refuses it), so there is nothing more to find.
                return t;
            }
        }
        for (uint256 i; i < count; ++i) {
            Swap memory s = lease.swapOf(i);
            if (s.status != SwapStatus.None && s.incoming == account) {
                t.mySwap = s;
                t.mySwapSlot = i;
                t.isIncoming = true;
                return t;
            }
        }
    }

    /// @notice Every itemized move-out deduction, by line ID (US-20). Each line's text and
    ///         evidence are in its DeductionFiled event, and each slot's part in
    ///         DeductionCharged.
    function getDeductions(LeaseEscrow lease) external view returns (Deduction[] memory lines) {
        uint256 count = lease.deductionCount();
        lines = new Deduction[](count);
        for (uint256 i; i < count; ++i) {
            (uint128 amount, uint120 applied, uint8 slots) = lease.deductions(i);
            lines[i] = Deduction({amount: amount, applied: applied, slots: slots});
        }
    }

    /// @notice Every slot's tenant, share and whether it's paid, in creation order. An open
    ///         slot (after a walk-away, US-26) shows the zero address with its share unchanged.
    function getTenants(LeaseEscrow lease)
        external
        view
        returns (address[] memory tenants, uint256[] memory shares, bool[] memory paid)
    {
        uint256 count = lease.tenantCount();
        tenants = new address[](count);
        shares = new uint256[](count);
        paid = new bool[](count);
        for (uint256 i; i < count; ++i) {
            (tenants[i], shares[i], paid[i]) = lease.slotAt(i);
        }
    }
}

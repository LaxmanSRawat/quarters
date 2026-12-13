// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ILease {
    function fund() external;
    function walkAway() external;
    function withdrawRefund() external;
    function requestSwap(address incoming, uint256 price) external returns (uint256);
    function completeSwap(uint256 slot) external;
    function redeem() external;
    function collectDeductions() external;
    function releaseDispute(uint256 id) external;
}

/// @notice Test-only malicious tenant. When the coin calls it back during a refund, it
///         tries to take the refund a second time. As the departing tenant of a swap, when
///         it is paid it tries to re-enter completeSwap, or to sell its old slot again.
///         At move-out it tries to redeem twice, or, as the landlord, to collect the
///         deductions twice (sprint 4). Paid out of a dispute, it tries to release the
///         same dispute again (sprint 5).
contract ReentrantTenant {
    enum Attack {
        None,
        WithdrawRefund,
        WalkAway,
        CompleteSwap,
        RequestSwap,
        Redeem,
        CollectDeductions,
        ReleaseDispute
    }

    ILease public immutable lease;
    IERC20 public immutable coin;
    Attack public attack;

    constructor(address lease_, address coin_) {
        lease = ILease(lease_);
        coin = IERC20(coin_);
    }

    function setAttack(Attack a) external {
        attack = a;
    }

    function fund(uint256 amount) external {
        coin.approve(address(lease), amount);
        lease.fund();
    }

    function walkAway() external {
        lease.walkAway();
    }

    function withdrawRefund() external {
        lease.withdrawRefund();
    }

    function requestSwap(address incoming, uint256 price) external {
        lease.requestSwap(incoming, price);
    }

    /// @notice Call the lease with any calldata, bubbling up its revert. Lets the tests
    ///         use this contract as the landlord (vacate, fileDeduction, ...).
    function exec(bytes calldata data) external {
        (bool ok, bytes memory ret) = address(lease).call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function onTokenReceived() external {
        if (msg.sender != address(coin)) return;
        Attack a = attack;
        attack = Attack.None; // one attempt only
        if (a == Attack.WithdrawRefund) lease.withdrawRefund();
        else if (a == Attack.WalkAway) lease.walkAway();
        else if (a == Attack.CompleteSwap) lease.completeSwap(0);
        else if (a == Attack.RequestSwap) lease.requestSwap(address(0xBEEF), 1_000_000e6); // a valid price: only the handover can stop it
        else if (a == Attack.Redeem) lease.redeem();
        else if (a == Attack.CollectDeductions) lease.collectDeductions();
        else if (a == Attack.ReleaseDispute) lease.releaseDispute(0);
    }
}

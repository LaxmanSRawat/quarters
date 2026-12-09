// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ILease {
    function fund() external;
    function walkAway() external;
    function withdrawRefund() external;
}

/// @notice Test-only malicious tenant. When the coin calls it back during a refund, it
///         tries to take the refund a second time.
contract ReentrantTenant {
    enum Attack {
        None,
        WithdrawRefund,
        WalkAway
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

    function onTokenReceived() external {
        if (msg.sender != address(coin)) return;
        Attack a = attack;
        attack = Attack.None; // one attempt only
        if (a == Attack.WithdrawRefund) lease.withdrawRefund();
        else if (a == Attack.WalkAway) lease.walkAway();
    }
}

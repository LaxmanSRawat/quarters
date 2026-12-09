// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface ITokenReceiver {
    function onTokenReceived() external;
}

/// @notice Test-only 6-decimal coin that calls back into registered recipients on every
///         transfer, like ERC-777 hooks. Used to check that a refund can't be re-entered.
contract HookCoin is ERC20 {
    mapping(address => bool) public hooked;

    constructor() ERC20("Hook Coin", "HOOK") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setHooked(address account, bool on) external {
        hooked[account] = on;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (hooked[to]) ITokenReceiver(to).onTokenReceived();
    }
}

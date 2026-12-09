// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockUSDC
/// @notice Test stablecoin (6 decimals) used as the deposit currency on local and Sepolia.
/// @dev Open faucet so any tenant wallet can fund itself during demos. Never deploy to mainnet.
contract MockUSDC is ERC20 {
    /// @notice Largest amount one faucet call can mint: 10,000 mUSDC.
    uint256 public constant FAUCET_LIMIT = 10_000 * 1e6;

    error FaucetLimitExceeded(uint256 requested, uint256 limit);

    constructor() ERC20("Mock USDC", "mUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mint test funds to `to`, at most FAUCET_LIMIT per call.
    function faucet(address to, uint256 amount) external {
        if (amount > FAUCET_LIMIT) revert FaucetLimitExceeded(amount, FAUCET_LIMIT);
        _mint(to, amount);
    }
}

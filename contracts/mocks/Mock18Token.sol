// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only ERC-20 with 18 decimals, for checking that leases reject non-USDC-style coins.
contract Mock18Token is ERC20 {
    constructor() ERC20("Mock 18", "M18") {}
}

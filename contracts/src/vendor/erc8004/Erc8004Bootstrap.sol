// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";

/// @notice First implementation behind each ERC-8004 registry proxy, following the upstream MinimalUUPS
/// pattern (same slot-0 identity registry field, initializer version 1) but with the owner passed in
/// instead of hard-coded, so the registries can be self-deployed. The proxy is upgraded to the real
/// implementation immediately, whose `initialize` (reinitializer 2) then runs.
contract Erc8004Bootstrap is OwnableUpgradeable, UUPSUpgradeable {
    address private _identityRegistry;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address identityRegistry_, address owner_) public initializer {
        __Ownable_init(owner_);
        __UUPSUpgradeable_init();
        _identityRegistry = identityRegistry_;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}
}

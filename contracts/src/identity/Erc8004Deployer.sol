// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {Erc8004Bootstrap} from "../vendor/erc8004/Erc8004Bootstrap.sol";
import {IdentityRegistryUpgradeable} from "../vendor/erc8004/IdentityRegistryUpgradeable.sol";
import {ReputationRegistryUpgradeable} from "../vendor/erc8004/ReputationRegistryUpgradeable.sol";

/// @notice Deploys the ERC-8004 reference identity and reputation registries behind UUPS proxies, the
/// way upstream does: proxy -> bootstrap (owner set) -> upgradeToAndCall(real implementation, initialize).
/// Shared by the deploy script and the tests so both exercise the same path.
library Erc8004Deployer {
    struct Registries {
        IdentityRegistryUpgradeable identity;
        ReputationRegistryUpgradeable reputation;
    }

    function deploy(address owner) internal returns (Registries memory r) {
        Erc8004Bootstrap boot = new Erc8004Bootstrap();
        IdentityRegistryUpgradeable identityImpl = new IdentityRegistryUpgradeable();
        ReputationRegistryUpgradeable reputationImpl = new ReputationRegistryUpgradeable();

        address identity = address(new ERC1967Proxy(address(boot), abi.encodeCall(Erc8004Bootstrap.initialize, (address(0), owner))));
        Erc8004Bootstrap(identity).upgradeToAndCall(address(identityImpl), abi.encodeCall(IdentityRegistryUpgradeable.initialize, ()));

        address reputation = address(new ERC1967Proxy(address(boot), abi.encodeCall(Erc8004Bootstrap.initialize, (identity, owner))));
        Erc8004Bootstrap(reputation).upgradeToAndCall(
            address(reputationImpl), abi.encodeCall(ReputationRegistryUpgradeable.initialize, (identity))
        );

        r = Registries(IdentityRegistryUpgradeable(identity), ReputationRegistryUpgradeable(reputation));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {Erc8004Deployer} from "../src/identity/Erc8004Deployer.sol";

/// @notice Self-deploys the ERC-8004 reference identity and reputation registries on Aevum Testnet.
/// They are not an official QDay service. The deployer key owns the proxies (it can upgrade them), so
/// nothing in JobSettlement trusts them for payment: payouts are bound in ProviderRegistry.
/// forge script script/DeployErc8004.s.sol --rpc-url aevum --keystore <deployer.json> --password-file <file> --broadcast --legacy
contract DeployErc8004 is Script {
    function run() external returns (address identity, address reputation) {
        require(block.chainid == 44005, "Deploy only to Aevum Testnet (44005)");
        vm.startBroadcast();
        (, address broadcaster,) = vm.readCallers();
        Erc8004Deployer.Registries memory r = Erc8004Deployer.deploy(broadcaster);
        vm.stopBroadcast();
        identity = address(r.identity);
        reputation = address(r.reputation);
        console.log("IdentityRegistry", identity);
        console.log("ReputationRegistry", reputation);
    }
}

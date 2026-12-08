// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {JobSettlement} from "../src/JobSettlement.sol";
import {ProviderRegistry} from "../src/ProviderRegistry.sol";

/// @notice Deploys ProviderRegistry and JobSettlement bound to the official tUSD8 on Aevum.
/// forge script script/Deploy.s.sol --rpc-url aevum --keystore <deployer.json> --password-file <file> --broadcast --legacy
contract Deploy is Script {
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 internal constant AEVUM = 44005;

    function run() external returns (ProviderRegistry registry, JobSettlement settlement) {
        require(block.chainid == AEVUM, "Deploy only to Aevum Testnet (44005)");
        require(TUSD8.code.length > 0, "tUSD8 code missing");
        vm.startBroadcast();
        registry = new ProviderRegistry();
        settlement = new JobSettlement(IERC20(TUSD8), registry);
        vm.stopBroadcast();
        console.log("ProviderRegistry", address(registry));
        console.log("JobSettlement", address(settlement));
    }
}

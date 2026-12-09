// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IEntryPointV07} from "../src/account/IEntryPointV07.sol";
import {ScopedAccountFactory} from "../src/account/ScopedAccountFactory.sol";

/// @notice Deploys the ScopedAccount factory on Aevum Testnet, bound to the canonical v0.7 EntryPoint, tUSD8 and the
/// deployed JobSettlement. QDay runs no bundler or paymaster on Aevum; Cuewright submits UserOps with its own
/// bundler key (self-hosted ERC-4337), and gas is prepaid through the account's EntryPoint deposit.
/// forge script script/DeployScopedAccount.s.sol --rpc-url aevum --keystore <deployer.json> --password-file <file> --broadcast --legacy
contract DeployScopedAccount is Script {
    IEntryPointV07 constant ENTRY_POINT = IEntryPointV07(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address constant SETTLEMENT = 0x89B73619781bcf965C932fee7EFd8454aF271bB7;

    function run() external returns (ScopedAccountFactory factory) {
        require(block.chainid == 44005, "Deploy only to Aevum Testnet (44005)");
        require(address(ENTRY_POINT).code.length != 0, "EntryPoint v0.7 missing");
        vm.startBroadcast();
        factory = new ScopedAccountFactory(ENTRY_POINT, TUSD8, SETTLEMENT);
        vm.stopBroadcast();
        console.log("ScopedAccountFactory", address(factory));
    }
}

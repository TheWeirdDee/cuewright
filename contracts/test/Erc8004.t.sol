// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Erc8004Deployer} from "../src/identity/Erc8004Deployer.sol";
import {IdentityRegistryUpgradeable} from "../src/vendor/erc8004/IdentityRegistryUpgradeable.sol";
import {ReputationRegistryUpgradeable} from "../src/vendor/erc8004/ReputationRegistryUpgradeable.sol";

/// Exercises the self-deployed ERC-8004 registries the way Cuewright uses them: workers register an
/// identity whose agentWallet is their payout wallet, and Cuewright's agent records job outcomes as feedback.
contract Erc8004Test is Test {
    IdentityRegistryUpgradeable identity;
    ReputationRegistryUpgradeable reputation;
    address deployer = makeAddr("deployer");
    address worker = makeAddr("worker-owner");
    address agent = makeAddr("cuewright-agent");

    function setUp() public {
        // The caller performs the upgrade step, so it must be the initial owner; ownership then moves.
        Erc8004Deployer.Registries memory r = Erc8004Deployer.deploy(address(this));
        identity = r.identity;
        reputation = r.reputation;
        identity.transferOwnership(deployer);
        reputation.transferOwnership(deployer);
    }

    function test_deployedThroughProxiesWithOwner() public view {
        assertEq(identity.owner(), deployer);
        assertEq(reputation.owner(), deployer);
        assertEq(reputation.getIdentityRegistry(), address(identity));
        assertEq(identity.name(), "AgentIdentity");
    }

    function test_registerSetsOwnerUriAndAgentWallet() public {
        vm.prank(worker);
        uint256 id = identity.register("https://example.test/v1/providers/a/registration.json");
        assertEq(identity.ownerOf(id), worker);
        assertEq(identity.getAgentWallet(id), worker);
        assertEq(identity.tokenURI(id), "https://example.test/v1/providers/a/registration.json");
    }

    function test_agentFeedbackAndSummary() public {
        vm.prank(worker);
        uint256 id = identity.register("ipfs://worker");
        vm.prank(agent);
        reputation.giveFeedback(id, 100, 0, "segment", "accepted", "", "https://example.test/evidence/run", keccak256("receipts"));
        vm.prank(agent);
        reputation.giveFeedback(id, 0, 0, "segment", "expired", "", "https://example.test/evidence/run", keccak256("receipts"));
        address[] memory clients = new address[](1);
        clients[0] = agent;
        (uint64 count,,) = reputation.getSummary(id, clients, "segment", "");
        assertEq(count, 2);
        (uint64 accepted, int128 v,) = reputation.getSummary(id, clients, "segment", "accepted");
        assertEq(accepted, 1);
        assertEq(v, 100);
    }

    function test_workerCannotRateItself() public {
        vm.prank(worker);
        uint256 id = identity.register("ipfs://worker");
        vm.prank(worker);
        vm.expectRevert(bytes("Self-feedback not allowed"));
        reputation.giveFeedback(id, 100, 0, "segment", "accepted", "", "", bytes32(0));
    }

    function test_onlyDeployerCanUpgrade() public {
        IdentityRegistryUpgradeable impl = new IdentityRegistryUpgradeable();
        vm.prank(worker);
        vm.expectRevert();
        identity.upgradeToAndCall(address(impl), "");
    }
}

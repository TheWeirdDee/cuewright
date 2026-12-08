// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {JobSettlement} from "../../src/JobSettlement.sol";
import {ProviderRegistry} from "../../src/ProviderRegistry.sol";
import {CuewrightTypes as T} from "../../src/CuewrightTypes.sol";

interface ITUSD8 {
    function decimals() external view returns (uint8);
    function version() external view returns (string memory);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address) external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
    function permit(address, address, uint256, uint256, uint8, bytes32, bytes32) external;
}

/// @notice Runs against a fork of Aevum Testnet using the real tUSD8 contract (no mock).
/// Run with: AEVUM_RPC_URL=https://rpc-test.qday.info forge test --match-path test/fork/*
contract AevumForkTest is Test {
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    bytes32 internal constant EXPECTED_DOMAIN = 0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022;
    bytes32 internal constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    JobSettlement internal settlement;
    ProviderRegistry internal registry;
    uint256 internal ownerPk = 0xC0FFEE;
    uint256 internal provPk = 0xBEEF;
    address internal owner;
    address internal prov;
    bool internal forked;

    function setUp() public {
        string memory rpc = vm.envOr("AEVUM_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
        owner = vm.addr(ownerPk);
        prov = vm.addr(provPk);
        registry = new ProviderRegistry();
        settlement = new JobSettlement(IERC20(TUSD8), registry);
        deal(TUSD8, owner, 1_000_000);
        vm.prank(prov);
        registry.register(prov, prov, prov, keccak256("terms"), bytes32(0), "");
    }

    function test_fork_tokenFacts() public view {
        if (!forked) return;
        assertEq(block.chainid, 44005);
        assertEq(ITUSD8(TUSD8).decimals(), 6);
        assertEq(ITUSD8(TUSD8).version(), "2");
        assertEq(ITUSD8(TUSD8).DOMAIN_SEPARATOR(), EXPECTED_DOMAIN);
    }

    function test_fork_receiveWithAuthorizationFundsRejectsReplayAndRefunds() public {
        if (!forked) return;
        (T.JobMandate memory m,) = _mandate(keccak256("fork-job-3009"));
        bytes memory ownerSig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory auth;
        auth.validBefore = block.timestamp + 600;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                EXPECTED_DOMAIN,
                keccak256(abi.encode(RECEIVE_TYPEHASH, owner, address(settlement), m.cap, 0, auth.validBefore, m.fundingNonce))
            )
        );
        (auth.v, auth.r, auth.s) = vm.sign(ownerPk, digest);

        uint256 before = ITUSD8(TUSD8).balanceOf(owner);
        vm.prank(address(0xD00D)); // any relayer
        settlement.fundWithAuthorization(m, ownerSig, auth);
        assertEq(ITUSD8(TUSD8).balanceOf(owner), before - m.cap);

        // Replaying the same authorisation through a new job is refused by the token or the contract.
        m.jobId = keccak256("fork-job-3009-replay");
        bytes memory sig2 = _sign(ownerPk, settlement.mandateDigest(m));
        vm.expectRevert();
        settlement.fundWithAuthorization(m, sig2, auth);

        // Owner cancels: full refund through the real token.
        vm.prank(owner);
        settlement.cancel(keccak256("fork-job-3009"));
        assertEq(ITUSD8(TUSD8).balanceOf(owner), before);
    }

    function test_fork_permitFunding() public {
        if (!forked) return;
        (T.JobMandate memory m,) = _mandate(keccak256("fork-job-permit"));
        bytes memory ownerSig = _sign(ownerPk, settlement.mandateDigest(m));
        T.PermitSignature memory p;
        p.deadline = block.timestamp + 600;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                EXPECTED_DOMAIN,
                keccak256(
                    abi.encode(PERMIT_TYPEHASH, owner, address(settlement), m.cap, ITUSD8(TUSD8).nonces(owner), p.deadline)
                )
            )
        );
        (p.v, p.r, p.s) = vm.sign(ownerPk, digest);
        settlement.fundWithPermit(m, ownerSig, p);
        assertEq(ITUSD8(TUSD8).balanceOf(address(settlement)), m.cap);
    }

    function _mandate(bytes32 jobId) internal view returns (T.JobMandate memory m, bytes32[2] memory leaves) {
        leaves[0] = keccak256("leaf0");
        leaves[1] = keccak256("prov0");
        m = T.JobMandate({
            jobId: jobId,
            owner: owner,
            agent: address(0xA6E),
            verifier: address(0x7E2),
            manifestRoot: leaves[0],
            providerRoot: leaves[1],
            policyHash: keccak256("policy"),
            cap: 100_000,
            maxSegment: 30_000,
            segmentCount: 1,
            maxAttempts: 4,
            jobDeadline: uint64(block.timestamp + 3600),
            sessionExpiry: uint64(block.timestamp + 3000),
            fundingNonce: keccak256(abi.encode("fork-nonce", jobId)),
            mandateExpiry: uint64(block.timestamp + 600)
        });
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}

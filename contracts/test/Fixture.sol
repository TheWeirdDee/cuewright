// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {JobSettlement} from "../src/JobSettlement.sol";
import {ProviderRegistry} from "../src/ProviderRegistry.sol";
import {CuewrightTypes as T} from "../src/CuewrightTypes.sol";
import {MockFiatToken} from "./mocks/MockFiatToken.sol";

/// @notice Shared setup: isolated mock token, registry, settlement, role keys and signing helpers.
abstract contract Fixture is Test {
    MockFiatToken internal token;
    ProviderRegistry internal registry;
    JobSettlement internal settlement;

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E;
    uint256 internal verifierPk = 0x7E21F1;
    uint256 internal provAOwnerPk = 0xAAA1;
    uint256 internal provASignerPk = 0xAAA2;
    uint256 internal provBOwnerPk = 0xBBB1;
    uint256 internal provBSignerPk = 0xBBB2;
    uint256 internal relayerPk = 0x2E1A;

    address internal owner;
    address internal agent;
    address internal verifier;
    address internal provAOwner;
    address internal provASigner;
    address internal provBOwner;
    address internal provBSigner;
    address internal relayer;

    bytes32 internal constant POLICY = keccak256("cuewright.policy.standard.v1");
    bytes32 internal constant TERMS = keccak256("cuewright.terms.v1");
    bytes32 internal constant MODEL = keccak256("Systran/faster-whisper-base@ebe41f70");

    uint256 internal constant CAP = 100_000; // 0.100 tUSD8
    uint256 internal constant PRICE = 20_000; // 0.020 tUSD8
    uint32 internal constant SEGMENTS = 4;

    T.SegmentLeaf[] internal segLeaves;
    T.ProviderLeaf[] internal provLeaves;
    bytes32 internal manifestRoot;
    bytes32 internal providerRoot;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        owner = vm.addr(ownerPk);
        agent = vm.addr(agentPk);
        verifier = vm.addr(verifierPk);
        provAOwner = vm.addr(provAOwnerPk);
        provASigner = vm.addr(provASignerPk);
        provBOwner = vm.addr(provBOwnerPk);
        provBSigner = vm.addr(provBSignerPk);
        relayer = vm.addr(relayerPk);

        token = new MockFiatToken();
        registry = new ProviderRegistry();
        settlement = new JobSettlement(IERC20(address(token)), registry);
        token.mint(owner, 10_000_000);

        vm.prank(provAOwner);
        registry.register(provAOwner, provASigner, provASigner, TERMS, bytes32(0), "");
        vm.prank(provBOwner);
        registry.register(provBOwner, provBSigner, provBSigner, TERMS, bytes32(0), "");

        _buildTrees(SEGMENTS);
    }

    // ------------------------------------------------------------ merkle

    function _buildTrees(uint32 n) internal {
        delete segLeaves;
        delete provLeaves;
        bytes32[] memory sl = new bytes32[](n);
        for (uint32 i = 0; i < n; i++) {
            T.SegmentLeaf memory l = T.SegmentLeaf({
                index: i,
                segmentId: keccak256(abi.encode("seg", i)),
                startSample: uint64(i) * 320_000,
                endSample: uint64(i + 1) * 320_000,
                commitment: keccak256(abi.encode("commit", i)),
                maxAmount: 30_000
            });
            segLeaves.push(l);
            sl[i] = _segLeafHash(l);
        }
        manifestRoot = _root(sl);
        provLeaves.push(T.ProviderLeaf(provAOwner, provAOwner, provASigner, provASigner, TERMS, bytes32(0)));
        provLeaves.push(T.ProviderLeaf(provBOwner, provBOwner, provBSigner, provBSigner, TERMS, bytes32(0)));
        bytes32[] memory pl = new bytes32[](2);
        pl[0] = _provLeafHash(provLeaves[0]);
        pl[1] = _provLeafHash(provLeaves[1]);
        providerRoot = _root(pl);
    }

    function _segLeafHash(T.SegmentLeaf memory l) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(abi.encode(l.index, l.segmentId, l.startSample, l.endSample, l.commitment, l.maxAmount, POLICY))
            )
        );
    }

    function _provLeafHash(T.ProviderLeaf memory l) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(abi.encode(l.providerOwner, l.payout, l.quoteSigner, l.resultSigner, l.termsHash, l.identityRef))
            )
        );
    }

    /// @dev Layered tree: pair (2k, 2k+1) with commutative keccak; an odd last node is promoted.
    /// Mirrors packages/aevum/src/merkle.ts.
    function _root(bytes32[] memory leaves) internal pure returns (bytes32) {
        bytes32[] memory layer = leaves;
        while (layer.length > 1) {
            bytes32[] memory next = new bytes32[]((layer.length + 1) / 2);
            for (uint256 i = 0; i < next.length; i++) {
                uint256 a = 2 * i;
                next[i] = a + 1 < layer.length ? _hashPair(layer[a], layer[a + 1]) : layer[a];
            }
            layer = next;
        }
        return layer[0];
    }

    function _hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function _proof(bytes32[] memory leaves, uint256 index) internal pure returns (bytes32[] memory) {
        bytes32[] memory tmp = new bytes32[](32);
        uint256 len;
        bytes32[] memory layer = leaves;
        uint256 idx = index;
        while (layer.length > 1) {
            uint256 sib = idx ^ 1;
            if (sib < layer.length) tmp[len++] = layer[sib];
            bytes32[] memory next = new bytes32[]((layer.length + 1) / 2);
            for (uint256 i = 0; i < next.length; i++) {
                uint256 a = 2 * i;
                next[i] = a + 1 < layer.length ? _hashPair(layer[a], layer[a + 1]) : layer[a];
            }
            layer = next;
            idx /= 2;
        }
        bytes32[] memory out = new bytes32[](len);
        for (uint256 i = 0; i < len; i++) out[i] = tmp[i];
        return out;
    }

    function _segProof(uint32 index) internal view returns (bytes32[] memory) {
        bytes32[] memory sl = new bytes32[](segLeaves.length);
        for (uint256 i = 0; i < segLeaves.length; i++) sl[i] = _segLeafHash(segLeaves[i]);
        return _proof(sl, index);
    }

    function _provProof(uint256 which) internal view returns (bytes32[] memory) {
        bytes32[] memory pl = new bytes32[](provLeaves.length);
        for (uint256 i = 0; i < provLeaves.length; i++) pl[i] = _provLeafHash(provLeaves[i]);
        return _proof(pl, which);
    }

    // ----------------------------------------------------------- signing

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _mandate(bytes32 jobId) internal view returns (T.JobMandate memory m) {
        m = T.JobMandate({
            jobId: jobId,
            owner: owner,
            agent: agent,
            verifier: verifier,
            manifestRoot: manifestRoot,
            providerRoot: providerRoot,
            policyHash: POLICY,
            cap: CAP,
            maxSegment: 30_000,
            segmentCount: uint32(segLeaves.length),
            maxAttempts: 4,
            jobDeadline: uint64(block.timestamp + 1 hours),
            sessionExpiry: uint64(block.timestamp + 50 minutes),
            fundingNonce: keccak256(abi.encode("fund", jobId)),
            mandateExpiry: uint64(block.timestamp + 10 minutes)
        });
    }

    function _receiveAuth(T.JobMandate memory m) internal view returns (T.TokenAuthorization memory a) {
        a.validAfter = 0;
        a.validBefore = block.timestamp + 10 minutes;
        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                m.owner,
                address(settlement),
                m.cap,
                a.validAfter,
                a.validBefore,
                m.fundingNonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (a.v, a.r, a.s) = vm.sign(ownerPk, digest);
    }

    function _fund(bytes32 jobId) internal returns (T.JobMandate memory m) {
        m = _mandate(jobId);
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        vm.prank(relayer);
        settlement.fundWithAuthorization(m, sig, a);
    }

    function _quote(bytes32 jobId, uint32 index, uint64 nonce, uint256 which, uint256 amount, uint64 ttl)
        internal
        view
        returns (T.ProviderQuote memory q, bytes memory sig)
    {
        T.ProviderLeaf memory p = provLeaves[which];
        q = T.ProviderQuote({
            jobId: jobId,
            segmentIndex: index,
            segmentId: segLeaves[index].segmentId,
            attemptNonce: nonce,
            providerOwner: p.providerOwner,
            payout: p.payout,
            resultSigner: p.resultSigner,
            amount: amount,
            modelDigest: MODEL,
            termsHash: p.termsHash,
            assignmentDeadline: uint64(block.timestamp + ttl),
            quoteExpiry: uint64(block.timestamp + 5 minutes)
        });
        sig = _sign(which == 0 ? provASignerPk : provBSignerPk, settlement.quoteDigest(q));
    }

    function _assign(bytes32 jobId, uint32 index, uint64 nonce, uint256 which) internal returns (T.ProviderQuote memory q) {
        bytes memory sig;
        (q, sig) = _quote(jobId, index, nonce, which, PRICE, 90);
        vm.prank(agent);
        settlement.assign(jobId, segLeaves[index], _segProof(index), provLeaves[which], _provProof(which), q, sig);
    }

    function _result(bytes32 jobId, uint32 index, uint64 nonce, uint256 which)
        internal
        view
        returns (T.ProviderResult memory r, bytes memory sig)
    {
        JobSettlement.Segment memory seg = settlement.getSegment(jobId, index);
        r = T.ProviderResult({
            jobId: jobId,
            segmentIndex: index,
            segmentId: segLeaves[index].segmentId,
            attemptNonce: nonce,
            quoteDigest: seg.quoteDigest,
            resultCommitment: keccak256(abi.encode("result", jobId, index, nonce)),
            resultValidUntil: uint64(block.timestamp + 5 minutes)
        });
        sig = _sign(which == 0 ? provASignerPk : provBSignerPk, settlement.resultDigest(r));
    }

    function _accept(bytes32 jobId, T.ProviderResult memory r) internal view returns (T.Acceptance memory a, bytes memory sig) {
        JobSettlement.Segment memory seg = settlement.getSegment(jobId, r.segmentIndex);
        JobSettlement.Job memory job = settlement.getJob(jobId);
        a = T.Acceptance({
            jobId: jobId,
            segmentIndex: r.segmentIndex,
            segmentId: r.segmentId,
            attemptNonce: r.attemptNonce,
            quoteDigest: r.quoteDigest,
            resultCommitment: r.resultCommitment,
            policyHash: POLICY,
            amount: seg.amount,
            payout: seg.payout,
            sessionEpoch: job.epoch,
            validUntil: uint64(block.timestamp + 5 minutes)
        });
        sig = _sign(verifierPk, settlement.acceptanceDigest(a));
    }

    function _settle(bytes32 jobId, uint32 index, uint64 nonce, uint256 which) internal {
        (T.ProviderResult memory r, bytes memory rs) = _result(jobId, index, nonce, which);
        (T.Acceptance memory a, bytes memory as_) = _accept(jobId, r);
        vm.prank(agent);
        settlement.settle(jobId, index, r, rs, a, as_);
    }

    function _assertConservation(bytes32 jobId) internal view {
        (uint256 funded, uint256 paid, uint256 reserved, uint256 refunded, uint256 free) = settlement.getAccounting(jobId);
        assertEq(funded, paid + refunded + free + reserved, "funded = paid + refunded + free + reserved");
        assertLe(settlement.totalLiabilities(), token.balanceOf(address(settlement)), "liabilities <= balance");
    }
}

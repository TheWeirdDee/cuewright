// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CommonBase} from "forge-std/Base.sol";
import {console} from "forge-std/console.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {StdCheats} from "forge-std/StdCheats.sol";

import {JobSettlement} from "../src/JobSettlement.sol";
import {CuewrightTypes as T} from "../src/CuewrightTypes.sol";
import {Fixture} from "./Fixture.sol";

/// @notice Drives random orderings of assign / settle / expire / release / revoke / amend / cancel / close /
/// expireJob across several jobs and tracks every token transfer to providers.
contract Handler is CommonBase, StdCheats, StdUtils {
    JobSettlementInvariantTest internal t;
    bytes32[] public jobs;
    mapping(bytes32 => mapping(uint32 => uint256)) public paymentsPerSegment;
    uint256 public totalPaidObserved;
    uint256 public settledCalls;
    uint256 public assignedCalls;
    uint256 public closedCalls;

    constructor(JobSettlementInvariantTest t_) {
        t = t_;
    }

    function addJob(bytes32 id) external {
        jobs.push(id);
    }

    function jobCount() external view returns (uint256) {
        return jobs.length;
    }

    function _job(uint256 seed) internal view returns (bytes32) {
        return jobs[seed % jobs.length];
    }

    function assign(uint256 jobSeed, uint32 index, uint256 which, uint256 amount) external {
        bytes32 id = _job(jobSeed);
        index = uint32(bound(index, 0, 3));
        which = bound(which, 0, 1);
        amount = bound(amount, 1, 30_000);
        try t.hAssign(id, index, which, amount) {
            assignedCalls += 1;
        } catch {}
    }

    function settle(uint256 jobSeed, uint32 index) external {
        bytes32 id = _job(jobSeed);
        index = uint32(bound(index, 0, 3));
        JobSettlement.Segment memory before = t.settlement_().getSegment(id, index);
        try t.hSettle(id, index) {
            paymentsPerSegment[id][index] += 1;
            totalPaidObserved += before.amount;
            settledCalls += 1;
        } catch {}
    }

    function staleSettle(uint256 jobSeed, uint32 index) external {
        bytes32 id = _job(jobSeed);
        index = uint32(bound(index, 0, 3));
        try t.hStaleSettle(id, index) {
            revert("stale attempt was paid");
        } catch {}
    }

    function expire(uint256 jobSeed, uint32 index) external {
        try t.settlement_().expireAssignment(_job(jobSeed), uint32(bound(index, 0, 3))) {} catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 60));
    }

    function revoke(uint256 jobSeed) external {
        try t.hRevoke(_job(jobSeed)) {} catch {}
    }

    function amend(uint256 jobSeed, uint256 extra) external {
        try t.hAmend(_job(jobSeed), bound(extra, 0, 20_000)) {} catch {}
    }

    function cancel(uint256 jobSeed) external {
        try t.hCancel(_job(jobSeed)) {
            closedCalls += 1;
        } catch {}
    }

    function close(uint256 jobSeed) external {
        try t.settlement_().closeCompleted(_job(jobSeed)) {
            closedCalls += 1;
        } catch {}
    }

    function expireJob(uint256 jobSeed) external {
        try t.settlement_().expireJob(_job(jobSeed)) {} catch {}
    }
}

contract JobSettlementInvariantTest is Fixture {
    Handler internal handler;
    mapping(bytes32 => mapping(uint32 => uint64)) internal lastNonce;
    mapping(bytes32 => uint256) internal amendCount;

    function setUp() public override {
        super.setUp();
        handler = new Handler(this);
        token.mint(owner, 10_000_000);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = keccak256(abi.encode("inv-job", i));
            _fund(id);
            handler.addJob(id);
        }
        vm.prank(owner);
        token.approve(address(settlement), type(uint256).max);
        targetContract(address(handler));
        // Weighted toward work so settlement paths run; closing actions appear once each.
        bytes4[] memory selectors = new bytes4[](16);
        selectors[0] = Handler.assign.selector;
        selectors[1] = Handler.assign.selector;
        selectors[2] = Handler.assign.selector;
        selectors[3] = Handler.settle.selector;
        selectors[4] = Handler.settle.selector;
        selectors[5] = Handler.settle.selector;
        selectors[6] = Handler.staleSettle.selector;
        selectors[7] = Handler.staleSettle.selector;
        selectors[8] = Handler.expire.selector;
        selectors[9] = Handler.warp.selector;
        selectors[10] = Handler.warp.selector;
        selectors[11] = Handler.revoke.selector;
        selectors[12] = Handler.amend.selector;
        selectors[13] = Handler.cancel.selector;
        selectors[14] = Handler.close.selector;
        selectors[15] = Handler.expireJob.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function settlement_() external view returns (JobSettlement) {
        return settlement;
    }

    function hAssign(bytes32 id, uint32 index, uint256 which, uint256 amount) external {
        uint64 nonce = settlement.getSegment(id, index).nonce + 1;
        (T.ProviderQuote memory q, bytes memory sig) = _quote(id, index, nonce, which, amount, 90);
        vm.prank(agent);
        settlement.assign(id, segLeaves[index], _segProof(index), provLeaves[which], _provProof(which), q, sig);
        lastNonce[id][index] = nonce;
    }

    function hSettle(bytes32 id, uint32 index) external {
        JobSettlement.Segment memory seg = settlement.getSegment(id, index);
        uint256 which = seg.providerOwner == provAOwner ? 0 : 1;
        _settle(id, index, seg.nonce, which);
    }

    function hStaleSettle(bytes32 id, uint32 index) external {
        JobSettlement.Segment memory seg = settlement.getSegment(id, index);
        if (seg.nonce < 2 || seg.state != JobSettlement.SegmentState.Reserved) revert("no stale attempt");
        uint256 which = seg.providerOwner == provAOwner ? 0 : 1;
        (T.ProviderResult memory r, bytes memory rs) = _result(id, index, seg.nonce - 1, which);
        (T.Acceptance memory a, bytes memory as_) = _accept(id, r);
        vm.prank(agent);
        settlement.settle(id, index, r, rs, a, as_);
    }

    function hRevoke(bytes32 id) external {
        vm.prank(owner);
        settlement.revoke(id);
    }

    function hAmend(bytes32 id, uint256 extra) external {
        JobSettlement.Job memory job = settlement.getJob(id);
        T.AmendBudget memory am = T.AmendBudget({
            jobId: id,
            owner: owner,
            oldFunded: job.funded,
            additional: extra,
            newSessionExpiry: uint64(job.deadline),
            newAgent: agent,
            newVerifier: verifier,
            expectedEpoch: job.epoch,
            amendNonce: keccak256(abi.encode("amend", id, amendCount[id]++)),
            validUntil: uint64(block.timestamp + 60)
        });
        vm.prank(owner);
        settlement.amendWithAllowance(am, "");
    }

    function hCancel(bytes32 id) external {
        vm.prank(owner);
        settlement.cancel(id);
    }

    function afterInvariant() public view {
        console.log("successful assigns", handler.assignedCalls());
        console.log("successful settles", handler.settledCalls());
        console.log("successful closes", handler.closedCalls());
    }

    function invariant_conservationPerJob() public view {
        for (uint256 i = 0; i < handler.jobCount(); i++) {
            bytes32 id = handler.jobs(i);
            (uint256 funded, uint256 paid, uint256 reserved, uint256 refunded, uint256 free) = settlement.getAccounting(id);
            assertEq(funded, paid + refunded + free + reserved);
            if (settlement.getJob(id).state == JobSettlement.JobState.Closed) {
                assertEq(reserved + free, 0, "closed job holds nothing");
            }
        }
    }

    function invariant_liabilitiesCoveredByBalance() public view {
        assertLe(settlement.totalLiabilities(), token.balanceOf(address(settlement)));
    }

    function invariant_atMostOnePaymentPerSegment() public view {
        for (uint256 i = 0; i < handler.jobCount(); i++) {
            bytes32 id = handler.jobs(i);
            for (uint32 s = 0; s < 4; s++) {
                assertLe(handler.paymentsPerSegment(id, s), 1);
            }
        }
    }

    function invariant_providerReceiptsMatchPaid() public view {
        uint256 paidSum;
        for (uint256 i = 0; i < handler.jobCount(); i++) {
            (, uint256 paid,,,) = settlement.getAccounting(handler.jobs(i));
            paidSum += paid;
        }
        assertEq(paidSum, handler.totalPaidObserved());
        assertEq(token.balanceOf(provAOwner) + token.balanceOf(provBOwner), paidSum);
    }
}

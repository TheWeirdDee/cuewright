// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {JobSettlement} from "../src/JobSettlement.sol";
import {CuewrightTypes as T} from "../src/CuewrightTypes.sol";
import {Fixture} from "./Fixture.sol";

contract JobSettlementTest is Fixture {
    bytes32 internal constant JOB = keccak256("job-1");

    // ------------------------------------------------------------ funding

    function test_fundWithAuthorization_movesExactCapAndOpensJob() public {
        uint256 before = token.balanceOf(owner);
        _fund(JOB);
        assertEq(token.balanceOf(owner), before - CAP);
        assertEq(token.balanceOf(address(settlement)), CAP);
        JobSettlement.Job memory job = settlement.getJob(JOB);
        assertEq(uint8(job.state), uint8(JobSettlement.JobState.Open));
        assertEq(job.epoch, 1);
        assertEq(job.funded, CAP);
        _assertConservation(JOB);
    }

    function test_fund_replaySameJobReverts() public {
        T.JobMandate memory m = _fund(JOB);
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        vm.expectRevert(JobSettlement.JobExists.selector);
        settlement.fundWithAuthorization(m, sig, a);
        assertEq(token.balanceOf(address(settlement)), CAP, "no second funding");
    }

    function test_fund_reusedFundingNonceOnOtherJobReverts() public {
        T.JobMandate memory m = _fund(JOB);
        m.jobId = keccak256("job-2");
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        vm.expectRevert(JobSettlement.InvalidFunding.selector);
        settlement.fundWithAuthorization(m, sig, a);
    }

    function test_fund_relayerCannotAlterMandate() public {
        T.JobMandate memory m = _mandate(JOB);
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        m.agent = relayer; // tampered after signing
        vm.expectRevert(JobSettlement.InvalidSignature.selector);
        settlement.fundWithAuthorization(m, sig, a);
    }

    function test_fund_interceptedTokenAuthCannotBeUsedDirectly() public {
        T.JobMandate memory m = _mandate(JOB);
        T.TokenAuthorization memory a = _receiveAuth(m);
        // Only the payee (the settlement contract) may call receiveWithAuthorization.
        vm.prank(relayer);
        vm.expectRevert(bytes("FiatTokenV2: caller must be the payee"));
        token.receiveWithAuthorization(owner, address(settlement), m.cap, a.validAfter, a.validBefore, m.fundingNonce, a.v, a.r, a.s);
    }

    function test_fundWithPermit_andFrontRunPermitStillFundsExactly() public {
        T.JobMandate memory m = _mandate(JOB);
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.PermitSignature memory p = _permit(m.cap);
        // Front-runner applies the permit first.
        token.permit(owner, address(settlement), m.cap, p.deadline, p.v, p.r, p.s);
        vm.prank(relayer);
        settlement.fundWithPermit(m, sig, p);
        assertEq(token.balanceOf(address(settlement)), CAP);
        assertEq(token.allowance(owner, address(settlement)), 0, "allowance consumed exactly");
    }

    function test_fundWithAllowance_ownerDirect() public {
        T.JobMandate memory m = _mandate(JOB);
        vm.startPrank(owner);
        token.approve(address(settlement), m.cap);
        settlement.fundWithAllowance(m, "");
        vm.stopPrank();
        assertEq(token.balanceOf(address(settlement)), CAP);
    }

    function test_fund_rejectsSharedRoles() public {
        T.JobMandate memory m = _mandate(JOB);
        m.verifier = m.agent;
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        vm.expectRevert(JobSettlement.InvalidRoles.selector);
        settlement.fundWithAuthorization(m, sig, a);
    }

    function test_fund_failedInitialisationLeavesNoFunds() public {
        T.JobMandate memory m = _mandate(JOB);
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        a.validBefore = block.timestamp - 1; // token rejects -> whole call reverts
        vm.expectRevert();
        settlement.fundWithAuthorization(m, sig, a);
        assertEq(token.balanceOf(address(settlement)), 0);
        assertEq(uint8(settlement.getJob(JOB).state), uint8(JobSettlement.JobState.None));
    }

    // --------------------------------------------------------- assignment

    function test_assign_reservesExactQuote() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        JobSettlement.Segment memory seg = settlement.getSegment(JOB, 0);
        assertEq(uint8(seg.state), uint8(JobSettlement.SegmentState.Reserved));
        assertEq(seg.nonce, 1);
        assertEq(seg.payout, provAOwner);
        (,, uint256 reserved,,) = settlement.getAccounting(JOB);
        assertEq(reserved, PRICE);
        _assertConservation(JOB);
    }

    function test_assign_onlyAgentOrOwner() public {
        _fund(JOB);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, PRICE, 90);
        vm.prank(relayer);
        vm.expectRevert(JobSettlement.UnauthorizedAgent.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_wrongNonceReverts() public {
        _fund(JOB);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 2, 0, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.StaleNonce.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_overSegmentCapReverts() public {
        _fund(JOB);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, 30_001, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.BudgetExceeded.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_cannotExceedFreeBudget() public {
        _fund(JOB);
        // 4 x 25_000 = 100_000 fits; a fifth reservation does not exist, so shrink cap with a 5-segment plan
        for (uint32 i = 0; i < 4; i++) {
            (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, i, 1, 0, 25_000, 90);
            vm.prank(agent);
            settlement.assign(JOB, segLeaves[i], _segProof(i), provLeaves[0], _provProof(0), q, sig);
        }
        (,, uint256 reserved,, uint256 free) = settlement.getAccounting(JOB);
        assertEq(reserved, 100_000);
        assertEq(free, 0);
        vm.warp(block.timestamp + 91);
        settlement.expireAssignment(JOB, 3);
        (T.ProviderQuote memory q2, bytes memory sig2) = _quote(JOB, 3, 2, 1, 25_001, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.BudgetExceeded.selector);
        settlement.assign(JOB, segLeaves[3], _segProof(3), provLeaves[1], _provProof(1), q2, sig2);
    }

    function test_assign_wrongPayoutAgainstRegistryReverts() public {
        _fund(JOB);
        // Provider A rotates its payout after the buyer approved the provider set.
        uint256 newPayoutPk = 0xFEED;
        address newPayout = vm.addr(newPayoutPk);
        bytes memory consent = _sign(newPayoutPk, registry.payoutConsentDigest(provAOwner, newPayout, 2));
        vm.prank(provAOwner);
        registry.update(newPayout, provASigner, provASigner, TERMS, bytes32(0), consent);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.WrongPayout.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_inactiveProviderReverts() public {
        _fund(JOB);
        vm.prank(provAOwner);
        registry.setActive(false);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.ProviderInactive.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_quoteSignedByWrongKeyReverts() public {
        _fund(JOB);
        (T.ProviderQuote memory q,) = _quote(JOB, 0, 1, 0, PRICE, 90);
        bytes memory sig = _sign(provBSignerPk, settlement.quoteDigest(q));
        vm.prank(agent);
        vm.expectRevert(JobSettlement.InvalidSignature.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_expiredQuoteReverts() public {
        _fund(JOB);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, PRICE, 90);
        vm.warp(q.quoteExpiry);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.QuoteExpired.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_invalidManifestProofReverts() public {
        _fund(JOB);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 1, 0, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.InvalidManifestProof.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(1), provLeaves[0], _provProof(0), q, sig);
    }

    function test_assign_secondReservationWhileActiveReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderQuote memory q, bytes memory sig) = _quote(JOB, 0, 2, 1, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.AlreadyReserved.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[1], _provProof(1), q, sig);
    }

    function test_assign_attemptLimit() public {
        T.JobMandate memory m = _mandate(JOB);
        m.maxAttempts = 1;
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        T.TokenAuthorization memory a = _receiveAuth(m);
        settlement.fundWithAuthorization(m, sig, a);
        _assign(JOB, 0, 1, 0);
        vm.warp(block.timestamp + 91);
        settlement.expireAssignment(JOB, 0);
        (T.ProviderQuote memory q, bytes memory qs) = _quote(JOB, 0, 2, 1, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.AttemptLimit.selector);
        settlement.assign(JOB, segLeaves[0], _segProof(0), provLeaves[1], _provProof(1), q, qs);
    }

    // --------------------------------------------------------- settlement

    function test_settle_paysProviderDirectlyOnce() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        uint256 before = token.balanceOf(provAOwner);
        _settle(JOB, 0, 1, 0);
        assertEq(token.balanceOf(provAOwner), before + PRICE);
        (, uint256 paid, uint256 reserved,,) = settlement.getAccounting(JOB);
        assertEq(paid, PRICE);
        assertEq(reserved, 0);
        _assertConservation(JOB);

        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.AlreadySettled.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);
        assertEq(token.balanceOf(provAOwner), before + PRICE, "paid exactly once");
    }

    /// @notice The hero scenario: A stalls, its attempt expires, B replaces it and is paid; A's late result can never pay.
    function test_replacement_staleAttemptCannotSettle() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        _settle(JOB, 0, 1, 0); // segment 0 accepted earlier stays paid
        _assign(JOB, 1, 1, 0); // A takes segment 1, then stalls
        (T.ProviderResult memory late, bytes memory lateSig) = _result(JOB, 1, 1, 0);

        vm.expectRevert(JobSettlement.TooEarly.selector);
        settlement.expireAssignment(JOB, 1);
        vm.warp(block.timestamp + 90);
        settlement.expireAssignment(JOB, 1); // permissionless

        _assign(JOB, 1, 2, 1); // B, nonce 2

        // A's late result for nonce 1, even with a verifier acceptance, is refused.
        (T.Acceptance memory la, bytes memory laSig) = _accept(JOB, late);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.StaleNonce.selector);
        settlement.settle(JOB, 1, late, lateSig, la, laSig);
        vm.prank(owner);
        vm.expectRevert(JobSettlement.StaleNonce.selector);
        settlement.ownerAccept(JOB, 1, late, lateSig);

        uint256 aBefore = token.balanceOf(provAOwner);
        uint256 bBefore = token.balanceOf(provBOwner);
        _settle(JOB, 1, 2, 1);
        assertEq(token.balanceOf(provBOwner), bBefore + PRICE, "replacement paid");
        assertEq(token.balanceOf(provAOwner), aBefore, "stalled provider not paid for segment 1");
        assertEq(settlement.getSegment(JOB, 0).payout, provAOwner, "earlier paid segment preserved");
        _assertConservation(JOB);
    }

    function test_settle_afterAssignmentDeadlineReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);
        vm.warp(block.timestamp + 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.AssignmentExpired.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);
    }

    function test_settle_wrongVerifierReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a,) = _accept(JOB, r);
        bytes memory forged = _sign(agentPk, settlement.acceptanceDigest(a));
        vm.prank(agent);
        vm.expectRevert(JobSettlement.InvalidSignature.selector);
        settlement.settle(JOB, 0, r, rs, a, forged);
    }

    function test_settle_redirectPayoutReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a,) = _accept(JOB, r);
        a.payout = agent;
        bytes memory as_ = _sign(verifierPk, settlement.acceptanceDigest(a));
        vm.prank(agent);
        vm.expectRevert(JobSettlement.WrongPayout.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);
    }

    function test_settle_amountMismatchReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a,) = _accept(JOB, r);
        a.amount = PRICE + 1;
        bytes memory as_ = _sign(verifierPk, settlement.acceptanceDigest(a));
        vm.prank(agent);
        vm.expectRevert(JobSettlement.AmountMismatch.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);
    }

    function test_settle_resultFromWrongSignerReverts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r,) = _result(JOB, 0, 1, 0);
        bytes memory rs = _sign(provBSignerPk, settlement.resultDigest(r));
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.InvalidSignature.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);
    }

    function test_settle_transferFailureRevertsAtomically() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);
        token.setFailTransfers(true);
        vm.prank(agent);
        vm.expectRevert();
        settlement.settle(JOB, 0, r, rs, a, as_);
        token.setFailTransfers(false);
        assertEq(uint8(settlement.getSegment(JOB, 0).state), uint8(JobSettlement.SegmentState.Reserved));
        _assertConservation(JOB);
    }

    function test_release_byProviderSignature() public {
        _fund(JOB);
        T.ProviderQuote memory q = _assign(JOB, 0, 1, 0);
        T.Release memory rel = T.Release({
            jobId: JOB,
            segmentIndex: 0,
            attemptNonce: 1,
            quoteDigest: settlement.quoteDigest(q),
            validUntil: uint64(block.timestamp + 60)
        });
        bytes memory sig = _sign(provASignerPk, settlement.releaseDigest(rel));
        settlement.release(JOB, 0, rel, sig);
        assertEq(uint8(settlement.getSegment(JOB, 0).state), uint8(JobSettlement.SegmentState.Unassigned));
        _assign(JOB, 0, 2, 1);
        _assertConservation(JOB);
    }

    // -------------------------------------------------- revoke and amend

    function test_revoke_blocksAgentButOwnerCanAccept() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 1, 0);
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);
        vm.prank(owner);
        settlement.revoke(JOB);

        vm.prank(agent);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.settle(JOB, 0, r, rs, a, as_);

        (T.ProviderQuote memory q, bytes memory qs) = _quote(JOB, 1, 1, 0, PRICE, 90);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.assign(JOB, segLeaves[1], _segProof(1), provLeaves[0], _provProof(0), q, qs);

        vm.prank(owner);
        settlement.ownerAccept(JOB, 0, r, rs);
        assertEq(uint8(settlement.getSegment(JOB, 0).state), uint8(JobSettlement.SegmentState.Settled));
        _assertConservation(JOB);
    }

    function test_revoke_onlyOwner() public {
        _fund(JOB);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.NotOwner.selector);
        settlement.revoke(JOB);
    }

    function test_amend_rotatesEpochAndInvalidatesOldAcceptance() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);

        T.AmendBudget memory am = _amend(0);
        vm.prank(owner);
        vm.expectRevert(JobSettlement.OutstandingReservations.selector);
        settlement.amendWithAllowance(am, "");

        vm.warp(block.timestamp + 90);
        settlement.expireAssignment(JOB, 0);
        am = _amend(50_000);
        vm.startPrank(owner);
        token.approve(address(settlement), 50_000);
        settlement.amendWithAllowance(am, "");
        vm.stopPrank();
        JobSettlement.Job memory job = settlement.getJob(JOB);
        assertEq(job.epoch, 2);
        assertEq(job.funded, CAP + 50_000);

        _assign(JOB, 0, 2, 1);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 0, 2, 1);
        (T.Acceptance memory a,) = _accept(JOB, r);
        a.sessionEpoch = 1; // an acceptance signed for the pre-amendment epoch
        bytes memory oldSig = _sign(verifierPk, settlement.acceptanceDigest(a));
        vm.prank(agent);
        vm.expectRevert(JobSettlement.EpochMismatch.selector);
        settlement.settle(JOB, 0, r, rs, a, oldSig);
        _assertConservation(JOB);
    }

    function test_amend_relayedSignature() public {
        _fund(JOB);
        T.AmendBudget memory am = _amend(0);
        bytes memory sig = _sign(ownerPk, settlement.amendDigest(am));
        vm.prank(relayer);
        settlement.amendWithAllowance(am, sig);
        assertEq(settlement.getJob(JOB).epoch, 2);
        T.AmendBudget memory missing = _amendFor(keccak256("none"), 0);
        vm.prank(relayer);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.amendWithAllowance(missing, sig);
    }

    // ------------------------------------------------------------ closing

    function test_closeCompleted_refundsUnusedToOwner() public {
        _fund(JOB);
        for (uint32 i = 0; i < SEGMENTS; i++) {
            _assign(JOB, i, 1, i % 2);
            _settle(JOB, i, 1, i % 2);
        }
        uint256 before = token.balanceOf(owner);
        vm.prank(relayer);
        settlement.closeCompleted(JOB);
        assertEq(token.balanceOf(owner), before + CAP - SEGMENTS * PRICE);
        (uint256 funded, uint256 paid, uint256 reserved, uint256 refunded, uint256 free) = settlement.getAccounting(JOB);
        assertEq(funded, paid + refunded);
        assertEq(reserved, 0);
        assertEq(free, 0);
        assertEq(token.balanceOf(address(settlement)), 0);
    }

    function test_closeCompleted_requiresAllSettled() public {
        _fund(JOB);
        vm.expectRevert(JobSettlement.JobNotComplete.selector);
        settlement.closeCompleted(JOB);
    }

    function test_cancel_refundsReservedAndBlocksOldAttempts() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        _settle(JOB, 0, 1, 0);
        _assign(JOB, 1, 1, 0);
        (T.ProviderResult memory r, bytes memory rs) = _result(JOB, 1, 1, 0);
        (T.Acceptance memory a, bytes memory as_) = _accept(JOB, r);

        uint256 before = token.balanceOf(owner);
        vm.prank(owner);
        settlement.cancel(JOB);
        assertEq(token.balanceOf(owner), before + CAP - PRICE, "everything unpaid returns");

        vm.prank(agent);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.settle(JOB, 1, r, rs, a, as_);
        vm.prank(owner);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.ownerAccept(JOB, 1, r, rs);
        vm.expectRevert(JobSettlement.JobNotOpen.selector);
        settlement.expireAssignment(JOB, 1);
        (uint256 funded, uint256 paid, uint256 reserved, uint256 refunded, uint256 free) = settlement.getAccounting(JOB);
        assertEq(funded, paid + refunded);
        assertEq(reserved + free, 0);
    }

    function test_cancel_raceSettlementFirstPersists() public {
        _fund(JOB);
        _assign(JOB, 0, 1, 0);
        _settle(JOB, 0, 1, 0); // ordered before cancel
        vm.prank(owner);
        settlement.cancel(JOB);
        assertEq(token.balanceOf(provAOwner), PRICE, "confirmed payment survives cancellation");
    }

    function test_cancel_onlyOwnerAndNotTwice() public {
        _fund(JOB);
        vm.prank(agent);
        vm.expectRevert(JobSettlement.NotOwner.selector);
        settlement.cancel(JOB);
        vm.prank(owner);
        settlement.cancel(JOB);
        vm.prank(owner);
        vm.expectRevert(JobSettlement.AlreadyClosed.selector);
        settlement.cancel(JOB);
    }

    function test_expireJob_permissionlessAfterDeadline() public {
        T.JobMandate memory m = _fund(JOB);
        vm.expectRevert(JobSettlement.TooEarly.selector);
        settlement.expireJob(JOB);
        vm.warp(m.jobDeadline);
        uint256 before = token.balanceOf(owner);
        vm.prank(relayer);
        settlement.expireJob(JOB);
        assertEq(token.balanceOf(owner), before + CAP);
    }

    function test_unsolicitedTransferIsNotALiability() public {
        _fund(JOB);
        token.mint(address(settlement), 777);
        assertEq(settlement.totalLiabilities(), CAP);
        vm.prank(owner);
        settlement.cancel(JOB);
        assertEq(token.balanceOf(address(settlement)), 777, "unsolicited tokens stay unallocated");
        assertEq(settlement.totalLiabilities(), 0);
    }

    // ------------------------------------------------------------ helpers

    function _permit(uint256 value) internal view returns (T.PermitSignature memory p) {
        p.deadline = block.timestamp + 10 minutes;
        bytes32 structHash = keccak256(
            abi.encode(token.PERMIT_TYPEHASH(), owner, address(settlement), value, token.nonces(owner), p.deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (p.v, p.r, p.s) = vm.sign(ownerPk, digest);
    }

    function _amend(uint256 additional) internal view returns (T.AmendBudget memory) {
        return _amendFor(JOB, additional);
    }

    function _amendFor(bytes32 jobId, uint256 additional) internal view returns (T.AmendBudget memory) {
        JobSettlement.Job memory job = settlement.getJob(jobId);
        return T.AmendBudget({
            jobId: jobId,
            owner: owner,
            oldFunded: job.funded,
            additional: additional,
            newSessionExpiry: uint64(block.timestamp + 20 minutes),
            newAgent: agent,
            newVerifier: verifier,
            expectedEpoch: job.epoch,
            amendNonce: keccak256(abi.encode("amend", jobId, job.epoch)),
            validUntil: uint64(block.timestamp + 10 minutes)
        });
    }
}

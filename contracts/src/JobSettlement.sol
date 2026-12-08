// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IFiatTokenV2} from "./interfaces/IFiatTokenV2.sol";
import {ProviderRegistry} from "./ProviderRegistry.sol";
import {CuewrightTypes as T} from "./CuewrightTypes.sol";

/// @title JobSettlement
/// @notice Holds a buyer's bounded tUSD8 budget for one subtitle job and pays each provider directly
/// for each accepted segment. A segment is reserved for exactly one attempt at a time; when that
/// attempt expires or is released, a replacement attempt gets a higher nonce and the old attempt can
/// never be paid. Immutable, no admin, no arbitrary calls, no sweep.
contract JobSettlement is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using T for T.JobMandate;
    using T for T.ProviderQuote;
    using T for T.ProviderResult;
    using T for T.Acceptance;
    using T for T.Release;
    using T for T.AmendBudget;
    using T for T.SegmentLeaf;
    using T for T.ProviderLeaf;

    enum JobState {
        None,
        Open,
        Revoked,
        Closed
    }

    enum SegmentState {
        Unassigned,
        Reserved,
        Settled
    }

    enum CloseReason {
        Completed,
        Cancelled,
        Expired
    }

    enum AcceptanceMode {
        Verifier,
        Owner
    }

    enum ReleaseReason {
        ProviderReleased,
        Expired
    }

    struct Job {
        address owner;
        address agent;
        address verifier;
        bytes32 manifestRoot;
        bytes32 providerRoot;
        bytes32 policyHash;
        uint256 funded;
        uint256 paid;
        uint256 reserved;
        uint256 refunded;
        uint256 maxSegment;
        uint32 segmentCount;
        uint32 settledCount;
        uint16 maxAttempts;
        uint64 deadline;
        uint64 sessionExpiry;
        uint64 epoch;
        JobState state;
    }

    struct Segment {
        uint64 nonce;
        uint16 attempts;
        uint64 assignmentDeadline;
        address providerOwner;
        address payout;
        address resultSigner;
        uint256 amount;
        bytes32 segmentId;
        bytes32 quoteDigest;
        bytes32 resultCommitment;
        SegmentState state;
    }

    uint32 public constant MAX_SEGMENTS = 512;
    uint16 public constant MAX_ATTEMPTS_LIMIT = 8;

    IERC20 public immutable token;
    ProviderRegistry public immutable registry;

    mapping(bytes32 jobId => Job) private _jobs;
    mapping(bytes32 jobId => mapping(uint32 index => Segment)) private _segments;
    mapping(bytes32 nonce => bool) public fundingNonceUsed;
    mapping(bytes32 nonce => bool) public amendNonceUsed;
    /// @notice Sum over jobs of funded - paid - refunded. Always <= token.balanceOf(this).
    uint256 public totalLiabilities;

    event JobFunded(
        bytes32 indexed jobId,
        address indexed owner,
        uint256 cap,
        bytes32 manifestRoot,
        bytes32 providerRoot,
        address agent,
        address verifier,
        uint64 deadline,
        uint64 epoch
    );
    event SegmentAssigned(
        bytes32 indexed jobId,
        uint32 indexed index,
        uint64 nonce,
        address indexed payout,
        uint256 amount,
        uint64 deadline,
        bytes32 quoteDigest
    );
    event AssignmentReleased(bytes32 indexed jobId, uint32 indexed index, uint64 nonce, ReleaseReason reason);
    event SegmentSettled(
        bytes32 indexed jobId,
        uint32 indexed index,
        uint64 nonce,
        address indexed payout,
        uint256 amount,
        bytes32 resultCommitment,
        bytes32 quoteDigest,
        AcceptanceMode mode
    );
    event AgentRevoked(bytes32 indexed jobId, address oldAgent, uint64 newEpoch);
    event JobAmended(
        bytes32 indexed jobId, uint256 additional, uint256 funded, uint64 epoch, address agent, address verifier, uint64 sessionExpiry
    );
    event JobClosed(bytes32 indexed jobId, CloseReason reason, uint256 paid, uint256 refund);
    event Refunded(bytes32 indexed jobId, address indexed owner, uint256 amount);

    error JobExists();
    error JobNotOpen();
    error NotOwner();
    error UnauthorizedAgent();
    error SessionExpired();
    error EpochMismatch();
    error InvalidManifestProof();
    error InvalidProviderProof();
    error ProviderInactive();
    error InvalidSignature();
    error QuoteExpired();
    error AssignmentExpired();
    error StaleNonce();
    error AlreadySettled();
    error AlreadyReserved();
    error NotReserved();
    error AttemptLimit();
    error BudgetExceeded();
    error AmountMismatch();
    error WrongPayout();
    error ResultMismatch();
    error InvalidDeadline();
    error OutstandingReservations();
    error InvalidFunding();
    error JobNotComplete();
    error TooEarly();
    error AlreadyClosed();
    error InvalidRoles();
    error InvalidMandate();

    constructor(IERC20 token_, ProviderRegistry registry_) EIP712("Cuewright", "1") {
        if (address(token_) == address(0) || address(registry_) == address(0)) revert InvalidFunding();
        token = token_;
        registry = registry_;
    }

    // ---------------------------------------------------------------- funding

    /// @notice Gasless funding: anyone may relay. The settlement contract is the EIP-3009 payee and the
    /// caller, so an intercepted token authorisation cannot be consumed by anyone else.
    function fundWithAuthorization(
        T.JobMandate calldata m,
        bytes calldata ownerSig,
        T.TokenAuthorization calldata auth
    ) external nonReentrant {
        _openJob(m, ownerSig);
        uint256 before = token.balanceOf(address(this));
        IFiatTokenV2(address(token)).receiveWithAuthorization(
            m.owner, address(this), m.cap, auth.validAfter, auth.validBefore, m.fundingNonce, auth.v, auth.r, auth.s
        );
        _checkDelta(before, m.cap);
    }

    /// @notice Funding with an exact EIP-2612 permit. If the permit was already applied by someone else
    /// (front-run), funding proceeds only when the existing allowance still covers the exact cap.
    function fundWithPermit(T.JobMandate calldata m, bytes calldata ownerSig, T.PermitSignature calldata p)
        external
        nonReentrant
    {
        _openJob(m, ownerSig);
        try IFiatTokenV2(address(token)).permit(m.owner, address(this), m.cap, p.deadline, p.v, p.r, p.s) {}
        catch {
            if (token.allowance(m.owner, address(this)) < m.cap) revert InvalidFunding();
        }
        _pull(m.owner, m.cap);
    }

    /// @notice Funding from an existing allowance. Callable by the owner directly (empty signature) or by
    /// anyone relaying a mandate the owner signed.
    function fundWithAllowance(T.JobMandate calldata m, bytes calldata ownerSig) external nonReentrant {
        _openJob(m, ownerSig);
        _pull(m.owner, m.cap);
    }

    // ------------------------------------------------------------- assignment

    function assign(
        bytes32 jobId,
        T.SegmentLeaf calldata leaf,
        bytes32[] calldata segmentProof,
        T.ProviderLeaf calldata provider,
        bytes32[] calldata providerProof,
        T.ProviderQuote calldata quote,
        bytes calldata quoteSig
    ) external nonReentrant {
        Job storage job = _jobs[jobId];
        _requireDelegatedActive(job);
        if (leaf.index >= job.segmentCount) revert InvalidManifestProof();
        if (!MerkleProof.verifyCalldata(segmentProof, job.manifestRoot, leaf.leafHash(job.policyHash))) {
            revert InvalidManifestProof();
        }
        if (!MerkleProof.verifyCalldata(providerProof, job.providerRoot, provider.leafHash())) {
            revert InvalidProviderProof();
        }
        _checkRegistry(provider);
        if (
            provider.quoteSigner == job.agent || provider.quoteSigner == job.verifier
                || provider.resultSigner == job.agent || provider.resultSigner == job.verifier
        ) revert InvalidRoles();

        Segment storage seg = _segments[jobId][leaf.index];
        if (seg.state == SegmentState.Settled) revert AlreadySettled();
        if (seg.state == SegmentState.Reserved) revert AlreadyReserved();
        if (seg.attempts >= job.maxAttempts) revert AttemptLimit();

        _checkQuote(job, jobId, leaf, provider, quote, seg.nonce + 1);
        bytes32 qDigest = _hashTypedDataV4(quote.hash());
        if (!SignatureChecker.isValidSignatureNow(provider.quoteSigner, qDigest, quoteSig)) {
            revert InvalidSignature();
        }

        uint256 free = job.funded - job.paid - job.refunded - job.reserved;
        if (quote.amount == 0 || quote.amount > job.maxSegment || quote.amount > leaf.maxAmount) {
            revert BudgetExceeded();
        }
        if (quote.amount > free) revert BudgetExceeded();

        seg.nonce = quote.attemptNonce;
        seg.attempts += 1;
        seg.assignmentDeadline = quote.assignmentDeadline;
        seg.providerOwner = provider.providerOwner;
        seg.payout = provider.payout;
        seg.resultSigner = provider.resultSigner;
        seg.amount = quote.amount;
        seg.segmentId = leaf.segmentId;
        seg.quoteDigest = qDigest;
        seg.resultCommitment = bytes32(0);
        seg.state = SegmentState.Reserved;
        job.reserved += quote.amount;

        emit SegmentAssigned(
            jobId, leaf.index, quote.attemptNonce, provider.payout, quote.amount, quote.assignmentDeadline, qDigest
        );
    }

    /// @notice Provider explicitly abandons its active attempt (signed by its snapshotted result signer).
    function release(bytes32 jobId, uint32 index, T.Release calldata r, bytes calldata providerSig)
        external
        nonReentrant
    {
        Job storage job = _jobs[jobId];
        Segment storage seg = _segments[jobId][index];
        if (job.state == JobState.Closed || job.state == JobState.None) revert JobNotOpen();
        if (seg.state != SegmentState.Reserved) revert NotReserved();
        if (r.jobId != jobId || r.segmentIndex != index) revert ResultMismatch();
        if (r.attemptNonce != seg.nonce || r.quoteDigest != seg.quoteDigest) revert StaleNonce();
        if (block.timestamp >= r.validUntil) revert InvalidDeadline();
        if (!SignatureChecker.isValidSignatureNow(seg.resultSigner, _hashTypedDataV4(r.hash()), providerSig)) {
            revert InvalidSignature();
        }
        _clearReservation(job, seg);
        emit AssignmentReleased(jobId, index, seg.nonce, ReleaseReason.ProviderReleased);
    }

    /// @notice Permissionless: once an attempt's deadline has passed its reservation returns to the free
    /// budget and that attempt can never be settled.
    function expireAssignment(bytes32 jobId, uint32 index) external nonReentrant {
        Job storage job = _jobs[jobId];
        Segment storage seg = _segments[jobId][index];
        if (job.state == JobState.Closed || job.state == JobState.None) revert JobNotOpen();
        if (seg.state != SegmentState.Reserved) revert NotReserved();
        if (block.timestamp < seg.assignmentDeadline) revert TooEarly();
        _clearReservation(job, seg);
        emit AssignmentReleased(jobId, index, seg.nonce, ReleaseReason.Expired);
    }

    // ------------------------------------------------------------- settlement

    function settle(
        bytes32 jobId,
        uint32 index,
        T.ProviderResult calldata result,
        bytes calldata resultSig,
        T.Acceptance calldata acceptance,
        bytes calldata acceptSig
    ) external nonReentrant {
        Job storage job = _jobs[jobId];
        _requireDelegatedActive(job);
        Segment storage seg = _segments[jobId][index];
        _checkResult(jobId, index, seg, result, resultSig);

        if (acceptance.sessionEpoch != job.epoch) revert EpochMismatch();
        if (
            acceptance.jobId != jobId || acceptance.segmentIndex != index || acceptance.segmentId != seg.segmentId
                || acceptance.attemptNonce != seg.nonce || acceptance.quoteDigest != seg.quoteDigest
                || acceptance.resultCommitment != result.resultCommitment || acceptance.policyHash != job.policyHash
        ) revert ResultMismatch();
        if (acceptance.amount != seg.amount) revert AmountMismatch();
        if (acceptance.payout != seg.payout) revert WrongPayout();
        if (block.timestamp >= acceptance.validUntil) revert AssignmentExpired();
        if (!SignatureChecker.isValidSignatureNow(job.verifier, _hashTypedDataV4(acceptance.hash()), acceptSig)) {
            revert InvalidSignature();
        }
        _pay(jobId, index, job, seg, result.resultCommitment, AcceptanceMode.Verifier);
    }

    /// @notice The owner may directly accept a provider-signed result for an active, unexpired attempt,
    /// including after revoking the agent. Financial guards still apply; quality is the owner's call.
    function ownerAccept(bytes32 jobId, uint32 index, T.ProviderResult calldata result, bytes calldata resultSig)
        external
        nonReentrant
    {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.owner) revert NotOwner();
        if (job.state != JobState.Open && job.state != JobState.Revoked) revert JobNotOpen();
        if (block.timestamp >= job.deadline) revert SessionExpired();
        Segment storage seg = _segments[jobId][index];
        _checkResult(jobId, index, seg, result, resultSig);
        _pay(jobId, index, job, seg, result.resultCommitment, AcceptanceMode.Owner);
    }

    // ---------------------------------------------------------- owner control

    function revoke(bytes32 jobId) external {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.owner) revert NotOwner();
        if (job.state != JobState.Open) revert JobNotOpen();
        job.state = JobState.Revoked;
        job.epoch += 1;
        emit AgentRevoked(jobId, job.agent, job.epoch);
    }

    /// @notice Owner-signed budget increase and/or agent/verifier rotation. Requires no active reservation;
    /// invalidates every acceptance signed for an older epoch. Manifest, providers, caps and job deadline
    /// never change. Callable by the owner (empty signature) or by a relayer with the owner's signature.
    function amendWithAllowance(T.AmendBudget calldata a, bytes calldata ownerSig) external nonReentrant {
        Job storage job = _beginAmend(a, ownerSig);
        if (a.additional > 0) _pullForJob(job, a.owner, a.additional);
        _finishAmend(job, a);
    }

    function amendWithAuthorization(T.AmendBudget calldata a, bytes calldata ownerSig, T.TokenAuthorization calldata auth)
        external
        nonReentrant
    {
        Job storage job = _beginAmend(a, ownerSig);
        if (a.additional == 0) revert InvalidFunding();
        uint256 before = token.balanceOf(address(this));
        IFiatTokenV2(address(token)).receiveWithAuthorization(
            a.owner, address(this), a.additional, auth.validAfter, auth.validBefore, a.amendNonce, auth.v, auth.r, auth.s
        );
        _checkDelta(before, a.additional);
        job.funded += a.additional;
        totalLiabilities += a.additional;
        _finishAmend(job, a);
    }

    // ---------------------------------------------------------------- closing

    /// @notice Permissionless once every segment is settled. Refunds the unused budget to the owner.
    function closeCompleted(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (job.state != JobState.Open && job.state != JobState.Revoked) revert JobNotOpen();
        if (job.settledCount != job.segmentCount) revert JobNotComplete();
        _close(jobId, job, CloseReason.Completed);
    }

    /// @notice Owner closes the job; settled payments stay paid, every open reservation becomes unclaimable.
    function cancel(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.owner) revert NotOwner();
        if (job.state == JobState.Closed) revert AlreadyClosed();
        if (job.state == JobState.None) revert JobNotOpen();
        _close(jobId, job, CloseReason.Cancelled);
    }

    /// @notice Permissionless after the job deadline.
    function expireJob(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (job.state == JobState.Closed) revert AlreadyClosed();
        if (job.state == JobState.None) revert JobNotOpen();
        if (block.timestamp < job.deadline) revert TooEarly();
        _close(jobId, job, CloseReason.Expired);
    }

    // ------------------------------------------------------------------ views

    function getJob(bytes32 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    function getSegment(bytes32 jobId, uint32 index) external view returns (Segment memory) {
        return _segments[jobId][index];
    }

    /// @return funded paid reserved refunded free
    function getAccounting(bytes32 jobId)
        external
        view
        returns (uint256 funded, uint256 paid, uint256 reserved, uint256 refunded, uint256 free)
    {
        Job storage job = _jobs[jobId];
        return (job.funded, job.paid, job.reserved, job.refunded, job.funded - job.paid - job.refunded - job.reserved);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function mandateDigest(T.JobMandate calldata m) external view returns (bytes32) {
        return _hashTypedDataV4(m.hash());
    }

    function quoteDigest(T.ProviderQuote calldata q) external view returns (bytes32) {
        return _hashTypedDataV4(q.hash());
    }

    function resultDigest(T.ProviderResult calldata r) external view returns (bytes32) {
        return _hashTypedDataV4(r.hash());
    }

    function acceptanceDigest(T.Acceptance calldata a) external view returns (bytes32) {
        return _hashTypedDataV4(a.hash());
    }

    function releaseDigest(T.Release calldata r) external view returns (bytes32) {
        return _hashTypedDataV4(r.hash());
    }

    function amendDigest(T.AmendBudget calldata a) external view returns (bytes32) {
        return _hashTypedDataV4(a.hash());
    }

    // --------------------------------------------------------------- internal

    function _openJob(T.JobMandate calldata m, bytes calldata ownerSig) private {
        if (_jobs[m.jobId].state != JobState.None) revert JobExists();
        if (fundingNonceUsed[m.fundingNonce]) revert InvalidFunding();
        if (
            m.owner == address(0) || m.agent == address(0) || m.verifier == address(0) || m.owner == m.agent
                || m.owner == m.verifier || m.agent == m.verifier
        ) revert InvalidRoles();
        if (
            m.cap == 0 || m.maxSegment == 0 || m.maxSegment > m.cap || m.segmentCount == 0
                || m.segmentCount > MAX_SEGMENTS || m.maxAttempts == 0 || m.maxAttempts > MAX_ATTEMPTS_LIMIT
                || m.manifestRoot == bytes32(0) || m.providerRoot == bytes32(0)
        ) revert InvalidMandate();
        if (
            m.mandateExpiry <= block.timestamp || m.jobDeadline <= block.timestamp
                || m.sessionExpiry <= block.timestamp || m.sessionExpiry > m.jobDeadline
        ) revert InvalidDeadline();
        if (msg.sender != m.owner) {
            if (!SignatureChecker.isValidSignatureNow(m.owner, _hashTypedDataV4(m.hash()), ownerSig)) {
                revert InvalidSignature();
            }
        }
        fundingNonceUsed[m.fundingNonce] = true;
        Job storage job = _jobs[m.jobId];
        job.owner = m.owner;
        job.agent = m.agent;
        job.verifier = m.verifier;
        job.manifestRoot = m.manifestRoot;
        job.providerRoot = m.providerRoot;
        job.policyHash = m.policyHash;
        job.funded = m.cap;
        job.maxSegment = m.maxSegment;
        job.segmentCount = m.segmentCount;
        job.maxAttempts = m.maxAttempts;
        job.deadline = m.jobDeadline;
        job.sessionExpiry = m.sessionExpiry;
        job.epoch = 1;
        job.state = JobState.Open;
        totalLiabilities += m.cap;
        emit JobFunded(m.jobId, m.owner, m.cap, m.manifestRoot, m.providerRoot, m.agent, m.verifier, m.jobDeadline, 1);
    }

    function _pull(address from, uint256 amount) private {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        _checkDelta(before, amount);
    }

    function _pullForJob(Job storage job, address from, uint256 amount) private {
        _pull(from, amount);
        job.funded += amount;
        totalLiabilities += amount;
    }

    function _checkDelta(uint256 before, uint256 expected) private view {
        if (token.balanceOf(address(this)) - before != expected) revert InvalidFunding();
    }

    function _requireDelegatedActive(Job storage job) private view {
        if (job.state != JobState.Open) revert JobNotOpen();
        if (msg.sender != job.agent && msg.sender != job.owner) revert UnauthorizedAgent();
        if (block.timestamp >= job.sessionExpiry || block.timestamp >= job.deadline) revert SessionExpired();
    }

    function _checkRegistry(T.ProviderLeaf calldata provider) private view {
        ProviderRegistry.Provider memory reg = registry.getProvider(provider.providerOwner);
        if (!reg.exists || !reg.active) revert ProviderInactive();
        if (
            reg.payout != provider.payout || reg.quoteSigner != provider.quoteSigner
                || reg.resultSigner != provider.resultSigner || reg.termsHash != provider.termsHash
        ) revert WrongPayout();
    }

    function _checkQuote(
        Job storage job,
        bytes32 jobId,
        T.SegmentLeaf calldata leaf,
        T.ProviderLeaf calldata provider,
        T.ProviderQuote calldata quote,
        uint64 expectedNonce
    ) private view {
        if (quote.jobId != jobId || quote.segmentIndex != leaf.index || quote.segmentId != leaf.segmentId) {
            revert ResultMismatch();
        }
        if (quote.attemptNonce != expectedNonce) revert StaleNonce();
        if (
            quote.providerOwner != provider.providerOwner || quote.payout != provider.payout
                || quote.resultSigner != provider.resultSigner || quote.termsHash != provider.termsHash
        ) revert WrongPayout();
        if (block.timestamp >= quote.quoteExpiry) revert QuoteExpired();
        if (
            quote.assignmentDeadline <= block.timestamp || quote.assignmentDeadline > job.deadline
                || quote.assignmentDeadline > job.sessionExpiry
        ) revert InvalidDeadline();
    }

    function _checkResult(
        bytes32 jobId,
        uint32 index,
        Segment storage seg,
        T.ProviderResult calldata result,
        bytes calldata resultSig
    ) private view {
        if (seg.state == SegmentState.Settled) revert AlreadySettled();
        if (seg.state != SegmentState.Reserved) revert NotReserved();
        if (result.attemptNonce != seg.nonce) revert StaleNonce();
        if (block.timestamp >= seg.assignmentDeadline) revert AssignmentExpired();
        if (
            result.jobId != jobId || result.segmentIndex != index || result.segmentId != seg.segmentId
                || result.quoteDigest != seg.quoteDigest || result.resultCommitment == bytes32(0)
        ) revert ResultMismatch();
        if (block.timestamp >= result.resultValidUntil) revert AssignmentExpired();
        if (!SignatureChecker.isValidSignatureNow(seg.resultSigner, _hashTypedDataV4(result.hash()), resultSig)) {
            revert InvalidSignature();
        }
    }

    function _pay(
        bytes32 jobId,
        uint32 index,
        Job storage job,
        Segment storage seg,
        bytes32 commitment,
        AcceptanceMode mode
    ) private {
        uint256 amount = seg.amount;
        seg.state = SegmentState.Settled;
        seg.resultCommitment = commitment;
        job.reserved -= amount;
        job.paid += amount;
        job.settledCount += 1;
        totalLiabilities -= amount;
        token.safeTransfer(seg.payout, amount);
        emit SegmentSettled(jobId, index, seg.nonce, seg.payout, amount, commitment, seg.quoteDigest, mode);
    }

    function _clearReservation(Job storage job, Segment storage seg) private {
        seg.state = SegmentState.Unassigned;
        job.reserved -= seg.amount;
    }

    function _beginAmend(T.AmendBudget calldata a, bytes calldata ownerSig) private returns (Job storage job) {
        job = _jobs[a.jobId];
        if (job.state != JobState.Open && job.state != JobState.Revoked) revert JobNotOpen();
        if (a.owner != job.owner) revert NotOwner();
        if (msg.sender != job.owner) {
            if (!SignatureChecker.isValidSignatureNow(job.owner, _hashTypedDataV4(a.hash()), ownerSig)) {
                revert InvalidSignature();
            }
        }
        if (amendNonceUsed[a.amendNonce]) revert InvalidFunding();
        if (a.expectedEpoch != job.epoch) revert EpochMismatch();
        if (a.oldFunded != job.funded) revert AmountMismatch();
        if (job.reserved != 0) revert OutstandingReservations();
        if (
            block.timestamp >= a.validUntil || block.timestamp >= job.deadline || a.newSessionExpiry <= block.timestamp
                || a.newSessionExpiry > job.deadline
        ) revert InvalidDeadline();
        if (
            a.newAgent == address(0) || a.newVerifier == address(0) || a.newAgent == job.owner
                || a.newVerifier == job.owner || a.newAgent == a.newVerifier
        ) revert InvalidRoles();
        amendNonceUsed[a.amendNonce] = true;
    }

    function _finishAmend(Job storage job, T.AmendBudget calldata a) private {
        job.agent = a.newAgent;
        job.verifier = a.newVerifier;
        job.sessionExpiry = a.newSessionExpiry;
        job.epoch += 1;
        job.state = JobState.Open;
        emit JobAmended(a.jobId, a.additional, job.funded, job.epoch, a.newAgent, a.newVerifier, a.newSessionExpiry);
    }

    function _close(bytes32 jobId, Job storage job, CloseReason reason) private {
        uint256 refund = job.funded - job.paid - job.refunded;
        job.reserved = 0;
        job.refunded += refund;
        job.state = JobState.Closed;
        job.epoch += 1;
        totalLiabilities -= refund;
        emit JobClosed(jobId, reason, job.paid, refund);
        if (refund > 0) {
            token.safeTransfer(job.owner, refund);
            emit Refunded(jobId, job.owner, refund);
        }
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Signed and proven structures shared by JobSettlement, tests and off-chain encoders.
/// Field order is normative: the TypeScript and Python encoders publish golden vectors against it.
library CuewrightTypes {
    struct JobMandate {
        bytes32 jobId;
        address owner;
        address agent;
        address verifier;
        bytes32 manifestRoot;
        bytes32 providerRoot;
        bytes32 policyHash;
        uint256 cap;
        uint256 maxSegment;
        uint32 segmentCount;
        uint16 maxAttempts;
        uint64 jobDeadline;
        uint64 sessionExpiry;
        bytes32 fundingNonce;
        uint64 mandateExpiry;
    }

    struct ProviderQuote {
        bytes32 jobId;
        uint32 segmentIndex;
        bytes32 segmentId;
        uint64 attemptNonce;
        address providerOwner;
        address payout;
        address resultSigner;
        uint256 amount;
        bytes32 modelDigest;
        bytes32 termsHash;
        uint64 assignmentDeadline;
        uint64 quoteExpiry;
    }

    struct ProviderResult {
        bytes32 jobId;
        uint32 segmentIndex;
        bytes32 segmentId;
        uint64 attemptNonce;
        bytes32 quoteDigest;
        bytes32 resultCommitment;
        uint64 resultValidUntil;
    }

    struct Acceptance {
        bytes32 jobId;
        uint32 segmentIndex;
        bytes32 segmentId;
        uint64 attemptNonce;
        bytes32 quoteDigest;
        bytes32 resultCommitment;
        bytes32 policyHash;
        uint256 amount;
        address payout;
        uint64 sessionEpoch;
        uint64 validUntil;
    }

    struct Release {
        bytes32 jobId;
        uint32 segmentIndex;
        uint64 attemptNonce;
        bytes32 quoteDigest;
        uint64 validUntil;
    }

    struct AmendBudget {
        bytes32 jobId;
        address owner;
        uint256 oldFunded;
        uint256 additional;
        uint64 newSessionExpiry;
        address newAgent;
        address newVerifier;
        uint64 expectedEpoch;
        bytes32 amendNonce;
        uint64 validUntil;
    }

    /// @notice Manifest leaf approved by the owner through manifestRoot.
    struct SegmentLeaf {
        uint32 index;
        bytes32 segmentId;
        uint64 startSample;
        uint64 endSample;
        bytes32 commitment;
        uint256 maxAmount;
    }

    /// @notice Provider leaf approved by the owner through providerRoot.
    struct ProviderLeaf {
        address providerOwner;
        address payout;
        address quoteSigner;
        address resultSigner;
        bytes32 termsHash;
        bytes32 identityRef;
    }

    /// @notice EIP-3009 authorisation fields; value, from, to and nonce are bound by the contract.
    struct TokenAuthorization {
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    /// @notice EIP-2612 permit fields; owner, spender and value are bound by the contract.
    struct PermitSignature {
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    bytes32 internal constant JOB_MANDATE_TYPEHASH = keccak256(
        "JobMandate(bytes32 jobId,address owner,address agent,address verifier,bytes32 manifestRoot,bytes32 providerRoot,bytes32 policyHash,uint256 cap,uint256 maxSegment,uint32 segmentCount,uint16 maxAttempts,uint64 jobDeadline,uint64 sessionExpiry,bytes32 fundingNonce,uint64 mandateExpiry)"
    );
    bytes32 internal constant PROVIDER_QUOTE_TYPEHASH = keccak256(
        "ProviderQuote(bytes32 jobId,uint32 segmentIndex,bytes32 segmentId,uint64 attemptNonce,address providerOwner,address payout,address resultSigner,uint256 amount,bytes32 modelDigest,bytes32 termsHash,uint64 assignmentDeadline,uint64 quoteExpiry)"
    );
    bytes32 internal constant PROVIDER_RESULT_TYPEHASH = keccak256(
        "ProviderResult(bytes32 jobId,uint32 segmentIndex,bytes32 segmentId,uint64 attemptNonce,bytes32 quoteDigest,bytes32 resultCommitment,uint64 resultValidUntil)"
    );
    bytes32 internal constant ACCEPTANCE_TYPEHASH = keccak256(
        "Acceptance(bytes32 jobId,uint32 segmentIndex,bytes32 segmentId,uint64 attemptNonce,bytes32 quoteDigest,bytes32 resultCommitment,bytes32 policyHash,uint256 amount,address payout,uint64 sessionEpoch,uint64 validUntil)"
    );
    bytes32 internal constant RELEASE_TYPEHASH =
        keccak256("Release(bytes32 jobId,uint32 segmentIndex,uint64 attemptNonce,bytes32 quoteDigest,uint64 validUntil)");
    bytes32 internal constant AMEND_BUDGET_TYPEHASH = keccak256(
        "AmendBudget(bytes32 jobId,address owner,uint256 oldFunded,uint256 additional,uint64 newSessionExpiry,address newAgent,address newVerifier,uint64 expectedEpoch,bytes32 amendNonce,uint64 validUntil)"
    );

    // All structs above contain only static fields, so abi.encode(typehash, struct) equals
    // abi.encode(typehash, field1, ..., fieldN), which is the EIP-712 encodeData for them.
    function hash(JobMandate calldata m) internal pure returns (bytes32) {
        return keccak256(abi.encode(JOB_MANDATE_TYPEHASH, m));
    }

    function hash(ProviderQuote calldata q) internal pure returns (bytes32) {
        return keccak256(abi.encode(PROVIDER_QUOTE_TYPEHASH, q));
    }

    function hash(ProviderResult calldata r) internal pure returns (bytes32) {
        return keccak256(abi.encode(PROVIDER_RESULT_TYPEHASH, r));
    }

    function hash(Acceptance calldata a) internal pure returns (bytes32) {
        return keccak256(abi.encode(ACCEPTANCE_TYPEHASH, a));
    }

    function hash(Release calldata r) internal pure returns (bytes32) {
        return keccak256(abi.encode(RELEASE_TYPEHASH, r));
    }

    function hash(AmendBudget calldata a) internal pure returns (bytes32) {
        return keccak256(abi.encode(AMEND_BUDGET_TYPEHASH, a));
    }

    /// @notice Double-hashed leaves (OpenZeppelin StandardMerkleTree convention) bound to the job policy.
    function leafHash(SegmentLeaf calldata l, bytes32 policyHash) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(
                    abi.encode(l.index, l.segmentId, l.startSample, l.endSample, l.commitment, l.maxAmount, policyHash)
                )
            )
        );
    }

    function leafHash(ProviderLeaf calldata l) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(
                    abi.encode(l.providerOwner, l.payout, l.quoteSigner, l.resultSigner, l.termsHash, l.identityRef)
                )
            )
        );
    }
}

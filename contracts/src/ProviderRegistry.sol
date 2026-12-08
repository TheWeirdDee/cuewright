// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title ProviderRegistry
/// @notice Binds a transcription provider owner to its payout wallet and its quote/result signers.
/// This is the binding that moves money: JobSettlement checks it at assignment time and snapshots it.
/// No administrator exists; only the provider owner can change its own record.
contract ProviderRegistry is EIP712 {
    struct Provider {
        address payout;
        address quoteSigner;
        address resultSigner;
        bytes32 termsHash;
        bytes32 capabilityHash;
        address identityRegistry; // optional ERC-8004 identity registry (self-deployed reference)
        uint256 identityId;
        uint64 version;
        bool active;
        bool exists;
    }

    /// @dev Signed by the payout wallet when it differs from the owner, so nobody can point
    /// payouts at a wallet that did not agree to it.
    bytes32 public constant PAYOUT_CONSENT_TYPEHASH =
        keccak256("PayoutConsent(address providerOwner,address payout,uint64 version)");

    mapping(address owner => Provider) private _providers;

    event ProviderRegistered(
        address indexed owner, address payout, address quoteSigner, address resultSigner, bytes32 termsHash, uint64 version
    );
    event ProviderUpdated(
        address indexed owner, address payout, address quoteSigner, address resultSigner, bytes32 termsHash, uint64 version
    );
    event ProviderActiveSet(address indexed owner, bool active);
    event ProviderIdentityLinked(address indexed owner, address indexed identityRegistry, uint256 indexed identityId);

    error AlreadyRegistered();
    error NotRegistered();
    error ZeroAddress();
    error InvalidPayoutConsent();
    error NotIdentityOwner();

    constructor() EIP712("CuewrightProviderRegistry", "1") {}

    function register(
        address payout,
        address quoteSigner,
        address resultSigner,
        bytes32 termsHash,
        bytes32 capabilityHash,
        bytes calldata payoutConsent
    ) external {
        Provider storage p = _providers[msg.sender];
        if (p.exists) revert AlreadyRegistered();
        _checkSigners(payout, quoteSigner, resultSigner);
        _checkPayoutConsent(msg.sender, payout, 1, payoutConsent);
        p.payout = payout;
        p.quoteSigner = quoteSigner;
        p.resultSigner = resultSigner;
        p.termsHash = termsHash;
        p.capabilityHash = capabilityHash;
        p.version = 1;
        p.active = true;
        p.exists = true;
        emit ProviderRegistered(msg.sender, payout, quoteSigner, resultSigner, termsHash, 1);
    }

    /// @notice Changes apply to future assignments only; JobSettlement snapshots existing ones.
    function update(
        address payout,
        address quoteSigner,
        address resultSigner,
        bytes32 termsHash,
        bytes32 capabilityHash,
        bytes calldata payoutConsent
    ) external {
        Provider storage p = _providers[msg.sender];
        if (!p.exists) revert NotRegistered();
        _checkSigners(payout, quoteSigner, resultSigner);
        uint64 next = p.version + 1;
        _checkPayoutConsent(msg.sender, payout, next, payoutConsent);
        p.payout = payout;
        p.quoteSigner = quoteSigner;
        p.resultSigner = resultSigner;
        p.termsHash = termsHash;
        p.capabilityHash = capabilityHash;
        p.version = next;
        emit ProviderUpdated(msg.sender, payout, quoteSigner, resultSigner, termsHash, next);
    }

    function setActive(bool active) external {
        Provider storage p = _providers[msg.sender];
        if (!p.exists) revert NotRegistered();
        p.active = active;
        emit ProviderActiveSet(msg.sender, active);
    }

    /// @notice Link an ERC-8004 identity token owned by the provider owner. Identity is descriptive;
    /// it never changes payout routing.
    function linkIdentity(address identityRegistry, uint256 identityId) external {
        Provider storage p = _providers[msg.sender];
        if (!p.exists) revert NotRegistered();
        if (IERC721(identityRegistry).ownerOf(identityId) != msg.sender) revert NotIdentityOwner();
        p.identityRegistry = identityRegistry;
        p.identityId = identityId;
        emit ProviderIdentityLinked(msg.sender, identityRegistry, identityId);
    }

    function getProvider(address owner) external view returns (Provider memory) {
        return _providers[owner];
    }

    function payoutConsentDigest(address providerOwner, address payout, uint64 version) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(PAYOUT_CONSENT_TYPEHASH, providerOwner, payout, version)));
    }

    function _checkSigners(address payout, address quoteSigner, address resultSigner) private pure {
        if (payout == address(0) || quoteSigner == address(0) || resultSigner == address(0)) revert ZeroAddress();
    }

    function _checkPayoutConsent(address owner, address payout, uint64 version, bytes calldata consent) private view {
        if (payout == owner) return;
        if (!SignatureChecker.isValidSignatureNow(payout, payoutConsentDigest(owner, payout, version), consent)) {
            revert InvalidPayoutConsent();
        }
    }
}

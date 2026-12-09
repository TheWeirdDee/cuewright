// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IEntryPointV07, PackedUserOperation} from "./IEntryPointV07.sol";
import {JobSettlement} from "../JobSettlement.sol";

/// @title ScopedAccount
/// @notice A minimal ERC-4337 v0.7 smart account for a Cuewright buyer, with scoped session keys.
///
/// The owner (an EOA) has full control. The owner can grant a session key that may, until it expires and only
/// through the EntryPoint:
///   - approve the configured token (tUSD8) to the configured JobSettlement, counting every approval against a
///     lifetime spending limit;
///   - call JobSettlement.fundWithAllowance, revoke or cancel;
/// and nothing else: no other target, no other selector, no native value, no arbitrary execute. When the account
/// itself calls fundWithAllowance, JobSettlement takes the call as the owner's authorisation, so a session UserOp can
/// open a job with no further signature. A session key can also sign job mandates for this account (ERC-1271) while
/// it is active, so a relayer can fund against an allowance the key approved. Either way the tokens it can commit
/// are bounded by the spending limit on approvals. The owner revokes a session key with one transaction, effective
/// immediately for both UserOps and ERC-1271.
///
/// Signatures: owner UserOps carry a 65-byte signature over the EIP-191 hash of userOpHash. Session UserOps and
/// session ERC-1271 signatures carry `abi.encodePacked(sessionKey, sig65)` (85 bytes).
contract ScopedAccount is IERC1271 {
    using ECDSA for bytes32;

    struct Session {
        uint48 validUntil;
        bool revoked;
        uint128 spendLimit;
        uint128 spent;
    }

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    IEntryPointV07 public immutable entryPoint;
    address public immutable token;
    address public immutable settlement;
    address public owner;
    mapping(address => Session) public sessions;

    uint256 private constant SIG_FAILED = 1;
    bytes4 private constant APPROVE = 0x095ea7b3; // approve(address,uint256)
    bytes4 private constant FUND_WITH_ALLOWANCE = JobSettlement.fundWithAllowance.selector;
    bytes4 private constant REVOKE = JobSettlement.revoke.selector;
    bytes4 private constant CANCEL = JobSettlement.cancel.selector;

    event SessionGranted(address indexed key, uint48 validUntil, uint128 spendLimit);
    event SessionRevoked(address indexed key);
    event OwnerChanged(address indexed previous, address indexed next);
    event SessionSpend(address indexed key, uint128 amount, uint128 spent);

    error NotAuthorized();
    error OutOfScope();
    error SpendLimit();
    error BadSession();

    constructor(IEntryPointV07 entryPoint_, address owner_, address token_, address settlement_) {
        entryPoint = entryPoint_;
        owner = owner_;
        token = token_;
        settlement = settlement_;
    }

    receive() external payable {}

    modifier onlyOwnerOrSelf() {
        if (msg.sender != owner && msg.sender != address(this)) revert NotAuthorized();
        _;
    }

    modifier onlyEntryPointOrOwner() {
        if (msg.sender != address(entryPoint) && msg.sender != owner) revert NotAuthorized();
        _;
    }

    // ------------------------------------------------------------------ owner controls

    function grantSession(address key, uint48 validUntil, uint128 spendLimit) external onlyOwnerOrSelf {
        if (key == address(0) || key == owner || validUntil <= block.timestamp) revert BadSession();
        sessions[key] = Session({validUntil: validUntil, revoked: false, spendLimit: spendLimit, spent: 0});
        emit SessionGranted(key, validUntil, spendLimit);
    }

    function revokeSession(address key) external onlyOwnerOrSelf {
        sessions[key].revoked = true;
        emit SessionRevoked(key);
    }

    function setOwner(address next) external onlyOwnerOrSelf {
        if (next == address(0)) revert NotAuthorized();
        emit OwnerChanged(owner, next);
        owner = next;
    }

    function sessionActive(address key) public view returns (bool) {
        Session storage s = sessions[key];
        return s.validUntil > block.timestamp && !s.revoked;
    }

    // ------------------------------------------------------------------ execution

    /// @dev Session UserOps are restricted to executeBatch with in-scope calls (checked in validateUserOp).
    function execute(address target, uint256 value, bytes calldata data) external onlyEntryPointOrOwner {
        _call(target, value, data);
    }

    function executeBatch(Call[] calldata calls) external onlyEntryPointOrOwner {
        for (uint256 i; i < calls.length; ++i) _call(calls[i].target, calls[i].value, calls[i].data);
    }

    function _call(address target, uint256 value, bytes calldata data) private {
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    // ------------------------------------------------------------------ ERC-4337

    function validateUserOp(PackedUserOperation calldata op, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != address(entryPoint)) revert NotAuthorized();
        validationData = _validate(op, userOpHash);
        if (missingAccountFunds != 0) {
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            (ok);
        }
    }

    function _validate(PackedUserOperation calldata op, bytes32 userOpHash) private returns (uint256) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(userOpHash);
        bytes calldata sig = op.signature;
        if (sig.length == 65) {
            (address rec, ECDSA.RecoverError err,) = digest.tryRecover(sig);
            return (err == ECDSA.RecoverError.NoError && rec == owner) ? 0 : SIG_FAILED;
        }
        if (sig.length != 85) return SIG_FAILED;
        address key = address(bytes20(sig[:20]));
        Session storage s = sessions[key];
        if (s.validUntil == 0 || s.revoked) return SIG_FAILED;
        (address signer, ECDSA.RecoverError e2,) = digest.tryRecover(sig[20:]);
        if (e2 != ECDSA.RecoverError.NoError || signer != key) return SIG_FAILED;
        uint128 amount = _checkScope(op.callData);
        if (amount != 0) {
            uint256 next = uint256(s.spent) + amount;
            if (next > s.spendLimit) revert SpendLimit();
            s.spent = uint128(next);
            emit SessionSpend(key, amount, uint128(next));
        }
        // validUntil is enforced by the EntryPoint through validationData.
        return uint256(s.validUntil) << 160;
    }

    /// @dev Returns the total token amount approved by the batch. Reverts if any call is out of scope.
    function _checkScope(bytes calldata callData) private view returns (uint128 total) {
        if (callData.length < 4 || bytes4(callData[:4]) != this.executeBatch.selector) revert OutOfScope();
        Call[] memory calls = abi.decode(callData[4:], (Call[]));
        for (uint256 i; i < calls.length; ++i) {
            Call memory c = calls[i];
            if (c.value != 0 || c.data.length < 4) revert OutOfScope();
            bytes4 sel = bytes4(c.data);
            if (c.target == token && sel == APPROVE) {
                (address spender, uint256 amount) = abi.decode(_slice4(c.data), (address, uint256));
                if (spender != settlement || amount > type(uint128).max) revert OutOfScope();
                total += uint128(amount);
            } else if (c.target == settlement && (sel == FUND_WITH_ALLOWANCE || sel == REVOKE || sel == CANCEL)) {
                // in scope
            } else {
                revert OutOfScope();
            }
        }
    }

    function _slice4(bytes memory data) private pure returns (bytes memory out) {
        out = new bytes(data.length - 4);
        for (uint256 i; i < out.length; ++i) out[i] = data[i + 4];
    }

    // ------------------------------------------------------------------ ERC-1271

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (sig.length == 65) {
            (address rec, ECDSA.RecoverError err,) = hash.tryRecover(sig);
            return (err == ECDSA.RecoverError.NoError && rec == owner) ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
        }
        if (sig.length == 85) {
            address key = address(bytes20(sig[:20]));
            if (!sessionActive(key)) return 0xffffffff;
            (address rec, ECDSA.RecoverError err,) = hash.tryRecover(sig[20:]);
            return (err == ECDSA.RecoverError.NoError && rec == key) ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
        }
        return 0xffffffff;
    }

    // ------------------------------------------------------------------ gas deposit

    function addDeposit() external payable {
        entryPoint.depositTo{value: msg.value}(address(this));
    }
}

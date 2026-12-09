// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice ERC-4337 v0.7 PackedUserOperation, as defined by eth-infinitism/account-abstraction v0.7.0.
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

/// @notice The subset of the v0.7 EntryPoint (0x0000000071727De22E5E9d8BAf0edAc6f37da032) Cuewright uses.
interface IEntryPointV07 {
    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256 nonce);
    function depositTo(address account) external payable;
    function balanceOf(address account) external view returns (uint256);
}

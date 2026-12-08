// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice The subset of the FiatTokenV2-style tUSD8 interface that Cuewright calls.
/// Verified on Aevum (chain 44005) at 0x456569838f1d43009A91ebA4263147Afd7233483: EIP-3009
/// receiveWithAuthorization / transferWithAuthorization and EIP-2612 permit exist.
interface IFiatTokenV2 {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;

    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external;

    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
}

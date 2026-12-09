// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {IEntryPointV07} from "./IEntryPointV07.sol";
import {ScopedAccount} from "./ScopedAccount.sol";

/// @notice Deploys ScopedAccounts at deterministic addresses (CREATE2 on owner and salt), usable as UserOp initCode.
contract ScopedAccountFactory {
    IEntryPointV07 public immutable entryPoint;
    address public immutable token;
    address public immutable settlement;

    event AccountCreated(address indexed account, address indexed owner, uint256 salt);

    constructor(IEntryPointV07 entryPoint_, address token_, address settlement_) {
        entryPoint = entryPoint_;
        token = token_;
        settlement = settlement_;
    }

    function createAccount(address owner, uint256 salt) external returns (ScopedAccount account) {
        address predicted = getAddress(owner, salt);
        if (predicted.code.length != 0) return ScopedAccount(payable(predicted));
        account = new ScopedAccount{salt: bytes32(salt)}(entryPoint, owner, token, settlement);
        emit AccountCreated(address(account), owner, salt);
    }

    function getAddress(address owner, uint256 salt) public view returns (address) {
        return Create2.computeAddress(
            bytes32(salt),
            keccak256(abi.encodePacked(type(ScopedAccount).creationCode, abi.encode(entryPoint, owner, token, settlement)))
        );
    }
}

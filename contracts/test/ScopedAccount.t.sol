// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Fixture} from "./Fixture.sol";
import {CuewrightTypes as T} from "../src/CuewrightTypes.sol";
import {JobSettlement} from "../src/JobSettlement.sol";
import {IEntryPointV07, PackedUserOperation} from "../src/account/IEntryPointV07.sol";
import {ScopedAccount} from "../src/account/ScopedAccount.sol";
import {ScopedAccountFactory} from "../src/account/ScopedAccountFactory.sol";

/// Unit tests with the EntryPoint's role played by a fixed address. The live script exercises the real v0.7 EntryPoint.
contract ScopedAccountTest is Fixture {
    address internal constant EP = address(0xE47);
    ScopedAccountFactory internal factory;
    ScopedAccount internal account;
    uint256 internal sessionPk = 0x5E55;
    address internal session;
    uint128 internal constant LIMIT = 150_000;

    function setUp() public override {
        super.setUp();
        session = vm.addr(sessionPk);
        factory = new ScopedAccountFactory(IEntryPointV07(EP), address(token), address(settlement));
        account = factory.createAccount(owner, 1);
        token.mint(address(account), 1_000_000);
        vm.prank(owner);
        account.grantSession(session, uint48(block.timestamp + 1 hours), LIMIT);
    }

    // ------------------------------------------------------------ helpers

    function _op(bytes memory callData, bytes memory sig) internal view returns (PackedUserOperation memory op) {
        op.sender = address(account);
        op.callData = callData;
        op.signature = sig;
    }

    function _ownerSig(bytes32 h) internal view returns (bytes memory) {
        return _sign(ownerPk, MessageHashUtils.toEthSignedMessageHash(h));
    }

    function _sessionSig(uint256 pk, bytes32 h) internal pure returns (bytes memory) {
        return abi.encodePacked(vm.addr(pk), _sign(pk, MessageHashUtils.toEthSignedMessageHash(h)));
    }

    function _accountMandate(bytes32 jobId) internal view returns (T.JobMandate memory m) {
        m = _mandate(jobId);
        m.owner = address(account);
    }

    function _fundBatch(T.JobMandate memory m, bytes memory mandateSig, uint256 approveAmount) internal view returns (bytes memory) {
        ScopedAccount.Call[] memory calls = new ScopedAccount.Call[](2);
        calls[0] = ScopedAccount.Call(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(settlement), approveAmount));
        calls[1] = ScopedAccount.Call(address(settlement), 0, abi.encodeCall(JobSettlement.fundWithAllowance, (m, mandateSig)));
        return abi.encodeCall(ScopedAccount.executeBatch, (calls));
    }

    function _validate(bytes memory callData, bytes memory sig, bytes32 h) internal returns (uint256) {
        vm.prank(EP);
        return account.validateUserOp(_op(callData, sig), h, 0);
    }

    function _execute(bytes memory callData) internal {
        vm.prank(EP);
        (bool ok, bytes memory ret) = address(account).call(callData);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    // ------------------------------------------------------------ owner

    function test_ownerSignatureValidates() public {
        bytes32 h = keccak256("op");
        assertEq(_validate(hex"", _ownerSig(h), h), 0);
        assertEq(_validate(hex"", _sign(0xBAD, MessageHashUtils.toEthSignedMessageHash(h)), h), 1);
    }

    function test_onlyEntryPointValidates() public {
        vm.expectRevert(ScopedAccount.NotAuthorized.selector);
        account.validateUserOp(_op(hex"", hex""), bytes32(0), 0);
        vm.prank(session);
        vm.expectRevert(ScopedAccount.NotAuthorized.selector);
        account.execute(address(token), 0, hex"");
    }

    function test_factoryAddressIsDeterministic() public {
        assertEq(factory.getAddress(owner, 1), address(account));
        assertEq(address(factory.createAccount(owner, 1)), address(account));
        assertTrue(factory.getAddress(owner, 2) != address(account));
    }

    // ------------------------------------------------------------ session: the happy path

    function test_sessionKeyOpensAJobWithinScope() public {
        bytes32 jobId = keccak256("job-session");
        T.JobMandate memory m = _accountMandate(jobId);
        // No mandate signature: JobSettlement sees the account itself calling, which is the owner's authorisation.
        bytes memory callData = _fundBatch(m, hex"", CAP);
        bytes32 h = keccak256(callData);

        uint256 vd = _validate(callData, _sessionSig(sessionPk, h), h);
        assertEq(vd & 1, 0, "signature accepted");
        assertEq(uint48(vd >> 160), uint48(block.timestamp + 1 hours), "validUntil from the session");
        (,,, uint128 spent) = account.sessions(session);
        assertEq(spent, CAP);

        uint256 before = token.balanceOf(address(account));
        _execute(callData);
        assertEq(before - token.balanceOf(address(account)), CAP, "cap escrowed from the smart account");
        assertEq(token.balanceOf(address(settlement)), CAP);
    }

    // ------------------------------------------------------------ session: limits

    function test_spendLimitIsCumulative() public {
        T.JobMandate memory m = _accountMandate(keccak256("a"));
        bytes memory c1 = _fundBatch(m, hex"", 100_000);
        _validate(c1, _sessionSig(sessionPk, keccak256(c1)), keccak256(c1));
        bytes memory c2 = _fundBatch(_accountMandate(keccak256("b")), hex"", 60_000);
        vm.prank(EP);
        vm.expectRevert(ScopedAccount.SpendLimit.selector);
        account.validateUserOp(_op(c2, _sessionSig(sessionPk, keccak256(c2))), keccak256(c2), 0);
    }

    function test_outOfScopeCallsAreRefused() public {
        ScopedAccount.Call[] memory calls = new ScopedAccount.Call[](1);
        // token transfer to anyone
        calls[0] = ScopedAccount.Call(address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", session, 1));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.executeBatch, (calls)));
        // approve to a spender other than the settlement contract
        calls[0] = ScopedAccount.Call(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", session, 1));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.executeBatch, (calls)));
        // native value
        calls[0] = ScopedAccount.Call(address(settlement), 1, abi.encodeCall(JobSettlement.revoke, (bytes32(0))));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.executeBatch, (calls)));
        // any other settlement function
        calls[0] = ScopedAccount.Call(address(settlement), 0, abi.encodeWithSignature("expireJob(bytes32)", bytes32(0)));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.executeBatch, (calls)));
        // single execute, or the account's own admin functions
        _expectOutOfScope(abi.encodeCall(ScopedAccount.execute, (address(token), 0, hex"")));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.grantSession, (session, uint48(block.timestamp + 9 hours), type(uint128).max)));
    }

    function _expectOutOfScope(bytes memory callData) internal {
        vm.prank(EP);
        vm.expectRevert(ScopedAccount.OutOfScope.selector);
        account.validateUserOp(_op(callData, _sessionSig(sessionPk, keccak256(callData))), keccak256(callData), 0);
    }

    function test_unknownKeyFails() public {
        bytes memory c = _fundBatch(_accountMandate(keccak256("x")), hex"", 1);
        assertEq(_validate(c, _sessionSig(0xD00D, keccak256(c)), keccak256(c)), 1);
    }

    // ------------------------------------------------------------ revocation and expiry

    function test_revocationIsImmediate() public {
        bytes memory c = _fundBatch(_accountMandate(keccak256("job-revoked")), hex"", CAP);
        vm.prank(owner);
        account.revokeSession(session);
        assertEq(_validate(c, _sessionSig(sessionPk, keccak256(c)), keccak256(c)), 1, "UserOp refused");
        assertFalse(account.sessionActive(session));
    }

    // ------------------------------------------------------------ session keys never sign for the account (ERC-1271)

    /// tUSD8 takes ERC-1271 signatures for transferWithAuthorization and permit, so an active key that could sign
    /// arbitrary hashes would drain the account past its limit. Whatever the hash, it must be refused.
    function testFuzz_activeSessionKeyCannotSignForTheAccount(bytes32 h) public view {
        bytes memory sig = _sign(sessionPk, h);
        assertTrue(account.sessionActive(session));
        assertEq(account.isValidSignature(h, abi.encodePacked(session, sig)), bytes4(0xffffffff));
        assertEq(account.isValidSignature(h, sig), bytes4(0xffffffff));
    }

    function test_relayerCannotFundWithASessionSignature() public {
        T.JobMandate memory m = _accountMandate(keccak256("relayed"));
        bytes memory sig = abi.encodePacked(session, _sign(sessionPk, settlement.mandateDigest(m)));
        vm.prank(owner);
        account.execute(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(settlement), CAP));
        vm.prank(relayer);
        vm.expectRevert(JobSettlement.InvalidSignature.selector);
        settlement.fundWithAllowance(m, sig);
    }

    /// An allowance the owner granted earlier doesn't let a key escrow more than its own limit.
    function test_standingAllowanceIsBoundByTheLimit() public {
        vm.prank(owner);
        account.execute(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(settlement), type(uint256).max));
        T.JobMandate memory m = _accountMandate(keccak256("standing"));
        m.cap = uint256(LIMIT) + 1;
        ScopedAccount.Call[] memory calls = new ScopedAccount.Call[](1);
        calls[0] = ScopedAccount.Call(address(settlement), 0, abi.encodeCall(JobSettlement.fundWithAllowance, (m, hex"")));
        bytes memory c = abi.encodeCall(ScopedAccount.executeBatch, (calls));
        bytes memory sig = _sessionSig(sessionPk, keccak256(c));
        vm.prank(EP);
        vm.expectRevert(ScopedAccount.SpendLimit.selector);
        account.validateUserOp(_op(c, sig), keccak256(c), 0);
    }

    function test_sessionCannotFundAnotherOwnersJob() public {
        ScopedAccount.Call[] memory calls = new ScopedAccount.Call[](1);
        calls[0] = ScopedAccount.Call(address(settlement), 0, abi.encodeCall(JobSettlement.fundWithAllowance, (_mandate(keccak256("other")), hex"")));
        _expectOutOfScope(abi.encodeCall(ScopedAccount.executeBatch, (calls)));
    }

    function test_onlyOwnerManagesSessions() public {
        vm.prank(session);
        vm.expectRevert(ScopedAccount.NotAuthorized.selector);
        account.grantSession(session, uint48(block.timestamp + 2 hours), type(uint128).max);
        vm.prank(session);
        vm.expectRevert(ScopedAccount.NotAuthorized.selector);
        account.revokeSession(session);
    }

    function test_ownerSignsMandatesThrough1271() public {
        T.JobMandate memory m = _accountMandate(keccak256("owner-job"));
        bytes memory sig = _sign(ownerPk, settlement.mandateDigest(m));
        vm.startPrank(owner);
        ScopedAccount.Call[] memory calls = new ScopedAccount.Call[](2);
        calls[0] = ScopedAccount.Call(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(settlement), CAP));
        calls[1] = ScopedAccount.Call(address(settlement), 0, abi.encodeCall(JobSettlement.fundWithAllowance, (m, sig)));
        account.executeBatch(calls);
        vm.stopPrank();
        assertEq(token.balanceOf(address(settlement)), CAP);
    }

    // ------------------------------------------------------------ gas and ownership

    /// A key picks its own gas price, so a leaked one could otherwise bundle its own op and collect the native balance.
    function testFuzz_sessionCannotSpendTheNativeBalanceOnGas(uint96 missing) public {
        vm.assume(missing != 0);
        vm.deal(address(account), type(uint96).max);
        bytes memory c = _fundBatch(_accountMandate(keccak256("gas")), hex"", CAP);
        bytes32 h = keccak256(c);
        vm.prank(EP);
        assertEq(account.validateUserOp(_op(c, _sessionSig(sessionPk, h)), h, missing), 1);
        assertEq(address(account).balance, type(uint96).max, "nothing paid");
        (,,, uint128 spent) = account.sessions(session);
        assertEq(spent, 0, "no limit used");
    }

    function test_badOwnerSignaturePaysNoGas() public {
        vm.deal(address(account), 1 ether);
        bytes32 h = keccak256("op");
        vm.prank(EP);
        assertEq(account.validateUserOp(_op(hex"", _sign(0xBAD, MessageHashUtils.toEthSignedMessageHash(h))), h, 1 ether), 1);
        assertEq(address(account).balance, 1 ether);
    }

    function test_ownerPaysGasFromTheNativeBalance() public {
        vm.deal(address(account), 1 ether);
        bytes32 h = keccak256("op");
        vm.prank(EP);
        assertEq(account.validateUserOp(_op(hex"", _ownerSig(h)), h, 0.4 ether), 0);
        assertEq(EP.balance, 0.4 ether);
    }

    function test_changingTheOwnerRevokesEverySessionKey() public {
        address next = makeAddr("next-owner");
        vm.prank(owner);
        account.setOwner(next);
        assertFalse(account.sessionActive(session));
        bytes memory c = _fundBatch(_accountMandate(keccak256("old-key")), hex"", CAP);
        assertEq(_validate(c, _sessionSig(sessionPk, keccak256(c)), keccak256(c)), 1);
        vm.prank(next);
        account.grantSession(session, uint48(block.timestamp + 1 hours), LIMIT);
        assertTrue(account.sessionActive(session));
    }
}

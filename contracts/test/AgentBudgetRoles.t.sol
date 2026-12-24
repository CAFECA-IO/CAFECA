// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {AgentBudgetFixture} from "./AgentServiceBudget.t.sol";
import {AgentServiceBudget as Budget} from "../src/borg/AgentServiceBudget.sol";
import {CafecaMultisig} from "../src/governance/CafecaMultisig.sol";
import {AgentBudgetRoles as Roles, BudgetRole as R, BudgetRoleAccount} from "../src/borg/AgentBudgetRoles.sol";

contract AgentBudgetRolesTest is AgentBudgetFixture {
    Roles internal roles;
    BudgetRoleAccount internal desk;
    BudgetRoleAccount internal relayer;
    BudgetRoleAccount internal indexer;
    BudgetRoleAccount internal judge;
    BudgetRoleAccount internal safety;
    address[5] internal councils;
    address[5] internal operators;
    string internal constant TARGET = "AgentBudgetRoles.sol:AgentBudgetRoles";
    uint256 internal constant NEXT = 801;

    function createBudget() internal override returns (Budget) {
        operators = [policy, sponsor, meter, arbiter, guardian];
        for (uint256 i; i < 5; ++i) {
            address[] memory owners = new address[](3);
            for (uint256 j; j < owners.length; ++j) {
                owners[j] = vm.addr(1000 + i * 3 + j);
            }
            councils[i] = address(new CafecaMultisig(owners, 2));
        }
        roles = Roles(vm.deployCode(TARGET, abi.encode(keccak256("local-genesis"), councils, operators)));
        desk = roles.account(R.Policy);
        relayer = roles.account(R.Sponsor);
        indexer = roles.account(R.Meter);
        judge = roles.account(R.Arbitrator);
        safety = roles.account(R.Guardian);
        return roles.budget();
    }

    function propose(R role, address nominee) internal returns (uint64 ref, uint48 ready, uint48 expires) {
        address current = roles.operator(role);
        vm.prank(councils[uint256(role)]);
        roles.nominate(role, current, nominee);
        (, ready, expires, ref,) = roles.pending(role);
    }

    function signatures(CafecaMultisig council, address destination, bytes memory data, uint256 base)
        internal
        view
        returns (bytes[] memory result)
    {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(council.txHash(destination, 0, data, council.nonce()));
        result = new bytes[](2);
        uint256 first = vm.addr(base) < vm.addr(base + 1) ? 0 : 1;
        result[first] = sign(base, digest);
        result[1 - first] = sign(base + 1, digest);
    }

    function book(uint256 sequence, uint256 key) internal {
        Budget.Request memory q = order(sequence, 20);
        bytes32 digest = b.orderDigest(id, q);
        bytes memory a = sign(AGENT, digest);
        bytes memory provider = sign(PROVIDER, digest);
        bytes memory clear = sign(key, digest);
        vm.prank(sponsor);
        relayer.reserve(id, q, a, provider, clear);
    }

    function testTwoApprovalsDelayedAcceptanceAndRevocationOfOldPolicy() public {
        address nominee = vm.addr(NEXT);
        bytes memory action = abi.encodeCall(roles.nominate, (R.Policy, policy, nominee));
        CafecaMultisig c = roles.council(R.Policy);
        bytes[] memory sigs = signatures(c, address(roles), action, 1000);
        bytes[] memory one = new bytes[](1);
        one[0] = sigs[0];
        vm.expectRevert(CafecaMultisig.NotEnoughSignatures.selector);
        c.execute(address(roles), 0, action, one);
        c.execute(address(roles), 0, action, sigs);
        (, uint48 ready, uint48 expires, uint64 ref,) = roles.pending(R.Policy);
        assertEq(ready, now0 + 1 days);
        assertEq(expires, ready + 7 days);
        vm.prank(nominee);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, ref);
        vm.warp(ready);
        book(1, POLICY);
        Budget.Request memory q = order(2, 10);
        bytes32 digest = b.orderDigest(id, q);
        bytes memory a = sign(AGENT, digest);
        bytes memory provider = sign(PROVIDER, digest);
        bytes memory oldClearance = sign(POLICY, digest);
        vm.prank(other);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, ref);
        vm.prank(nominee);
        roles.accept(R.Policy, ref);
        assertEq(b.policy(), address(desk));
        assertEq(roles.operator(R.Policy), nominee);
        vm.prank(sponsor);
        vm.expectRevert(Budget.InvalidEvidence.selector);
        relayer.reserve(id, q, a, provider, oldClearance);
        vm.prank(policy);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        desk.start(bytes32(uint256(1)), bytes32(uint256(1)));
        vm.prank(nominee);
        desk.start(bytes32(uint256(1)), bytes32(uint256(1)));
        book(2, NEXT);
        vm.prank(councils[0]);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.nominate(R.Policy, nominee, policy);
        assertEq(b.totalEscrow(), 3 ether);
        assertEq(b.available(id), 2.6 ether);
    }

    function testCancelStaleExpiryAndEmergencySuspension() public {
        address replacement = vm.addr(NEXT);
        (uint64 first,,) = propose(R.Policy, replacement);
        vm.prank(councils[0]);
        roles.cancel(R.Policy, first);
        (uint64 second, uint48 ready, uint48 expires) = propose(R.Policy, replacement);
        vm.warp(ready);
        vm.prank(replacement);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, first);
        vm.warp(expires);
        vm.prank(replacement);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, second);
        (uint64 pending,,) = propose(R.Policy, other);
        vm.prank(councils[1]);
        vm.expectRevert(Roles.NotCouncil.selector);
        roles.suspend(R.Policy, policy);
        vm.prank(councils[0]);
        roles.suspend(R.Policy, policy);
        assertEq(roles.operator(R.Policy), address(0));
        vm.prank(other);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, pending);
        vm.prank(policy);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        desk.stop(id);
        (uint64 ref, uint48 afterDelay,) = propose(R.Policy, replacement);
        vm.warp(afterDelay);
        vm.prank(replacement);
        roles.accept(R.Policy, ref);
        vm.prank(councils[0]);
        vm.expectRevert(Roles.StaleOperation.selector);
        roles.suspend(R.Policy, policy);
        assertEq(roles.operator(R.Policy), replacement);
        assertEq(b.available(id), 3 ether);
    }

    function testOperatorsCannotOverlapWithPayerProviderCouncilOrOtherDepartments() public {
        address[6] memory denied = [payer, payee, vm.addr(PROVIDER), vm.addr(1001), meter, address(b)];
        for (uint256 i; i < denied.length; ++i) {
            vm.prank(councils[0]);
            vm.expectRevert(Roles.InvalidNomination.selector);
            roles.nominate(R.Policy, policy, denied[i]);
        }
        Budget.Terms memory t = terms(2);
        t.payee = meter;
        (bytes32 digest, uint48 until) = approval(payer, t);
        bytes memory sig = sign(POLICY, digest);
        vm.prank(payer);
        vm.expectRevert(Budget.InvalidTerms.selector);
        b.fund{value: t.total}(t, until, sig, "", "");
        (uint64 ref, uint48 ready,) = propose(R.Meter, other);
        t.payee = other;
        fund(payer, t);
        vm.warp(ready);
        vm.prank(other);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Meter, ref);
        assertEq(roles.operator(R.Meter), meter);
        vm.prank(meter);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        indexer.stopAll(payer);
    }

    function testNewMeterInterpretsSameOrderAndPayerAloneReceivesRefund() public {
        (uint64 ref, uint48 ready,) = propose(R.Meter, other);
        vm.warp(ready);
        book(3, POLICY);
        bytes32 work = bytes32(uint256(3));
        vm.prank(policy);
        desk.start(work, bytes32(uint256(7)));
        bytes32 receipt = keccak256("receipt");
        bytes32 output = keccak256("output");
        bytes memory sig = sign(PROVIDER, b.deliveryDigest(work, receipt, output, 5));
        vm.prank(other);
        roles.accept(R.Meter, ref);
        vm.prank(meter);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        indexer.attest(work, receipt, output, 5, sig);
        vm.prank(other);
        indexer.attest(work, receipt, output, 5, sig);
        vm.prank(guardian);
        safety.dispute(work, keccak256("case"));
        vm.warp(block.timestamp + 1 hours);
        vm.prank(guardian);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        safety.resolve(work, true);
        vm.prank(arbiter);
        judge.resolve(work, true);
        assertEq(payee.balance, 5 * UNIT);
        vm.prank(guardian);
        safety.stopAll(payer);
        vm.prank(guardian);
        vm.expectRevert(Budget.NotAllowed.selector);
        b.refund(id);
        vm.prank(payer);
        b.refund(id);
        assertEq(payer.balance, 100 ether - 5 * UNIT);
        assertEq(address(b).balance, 0);
        assertEq(b.totalEscrow(), 0);
    }

    function testRoleFreezeNeverRedirectsOrLocksMoneyIndefinitely() public {
        book(4, POLICY);
        bytes32 work = bytes32(uint256(4));
        vm.prank(policy);
        desk.start(work, bytes32(uint256(5)));
        vm.prank(councils[2]);
        roles.suspend(R.Meter, meter);
        vm.prank(guardian);
        safety.freezePayee(id);
        vm.prank(payer);
        b.refund(id);
        assertEq(b.totalEscrow(), 20 * UNIT);
        vm.warp(block.timestamp + 1 days);
        b.release(work);
        vm.prank(payer);
        b.refund(id);
        assertEq(payer.balance, 100 ether);
        assertEq(payee.balance, 0);
    }

    function testChangeInCouncilInvalidatesPendingAndConflictDisablesOperator() public {
        (uint64 ref, uint48 ready,) = propose(R.Policy, other);
        CafecaMultisig c = roles.council(R.Policy);
        bytes memory update = abi.encodeCall(c.addOwner, (vm.addr(1200), 2));
        c.execute(address(c), 0, update, signatures(c, address(c), update, 1000));
        vm.warp(ready);
        vm.prank(other);
        vm.expectRevert(Roles.InvalidNomination.selector);
        roles.accept(R.Policy, ref);
        assertEq(roles.activeOperator(R.Policy), policy);
        update = abi.encodeCall(c.addOwner, (policy, 2));
        c.execute(address(c), 0, update, signatures(c, address(c), update, 1000));
        assertEq(roles.activeOperator(R.Policy), address(0));
        vm.prank(policy);
        vm.expectRevert(BudgetRoleAccount.WrongOperator.selector);
        desk.stop(id);
        vm.prank(address(c));
        roles.suspend(R.Policy, policy);
        assertEq(roles.operator(R.Policy), address(0));
    }

    function testDeploymentRejectsSingleSignerAndSharedOwners() public {
        address[] memory signers = new address[](2);
        signers[0] = vm.addr(7000);
        signers[1] = vm.addr(7001);
        councils[0] = address(new CafecaMultisig(signers, 1));
        bytes memory init = vm.getCode(TARGET);
        bytes memory code = abi.encodePacked(init, abi.encode(keccak256("local-genesis"), councils, operators));
        assertLt(code.length, 49152);
        assertLt(address(b).code.length, 24576);
        address deployed;
        assembly {
            deployed := create(0, add(code, 32), mload(code))
        }
        assertEq(deployed, address(0));
        signers[1] = vm.addr(1003);
        councils[0] = address(new CafecaMultisig(signers, 2));
        code = abi.encodePacked(init, abi.encode(keccak256("local-genesis"), councils, operators));
        assembly {
            deployed := create(0, add(code, 32), mload(code))
        }
        assertEq(deployed, address(0));
    }
}

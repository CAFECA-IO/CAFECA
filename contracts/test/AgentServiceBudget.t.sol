// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {AgentServiceBudget as Budget} from "../src/borg/AgentServiceBudget.sol";
import {SpendWindow} from "../src/borg/SpendWindow.sol";

contract TestBudgetRecipient {
    Budget internal budget;
    bytes32 internal work;
    bool public fail;
    bool public reentered;
    uint256 public received;

    function configure(Budget b, bytes32 ref, bool reject) external {
        budget = b;
        work = ref;
        fail = reject;
    }

    receive() external payable {
        if (fail) revert();
        received += msg.value;
        (reentered,) = address(budget).call(abi.encodeCall(budget.settle, (work)));
    }
}

abstract contract AgentBudgetFixture is Test {
    uint256 internal constant POLICY = 10;
    uint256 internal constant AGENT = 20;
    uint256 internal constant PROVIDER = 30;
    uint256 internal constant FINANCE = 40;
    uint256 internal constant APPROVER = 50;
    uint128 internal constant UNIT = 0.01 ether;
    address internal payer;
    address internal sponsor;
    address internal meter;
    address internal policy;
    address internal payee;
    address internal arbiter;
    address internal guardian;
    address internal other;
    Budget internal b;
    bytes32 internal id;
    uint48 internal now0;

    function setUp() public {
        vm.warp(1000 days - 60);
        now0 = uint48(block.timestamp);
        payer = makeAddr("payer");
        sponsor = makeAddr("sponsor");
        policy = vm.addr(POLICY);
        meter = makeAddr("meter");
        payee = makeAddr("payee");
        arbiter = makeAddr("arbitrator");
        guardian = makeAddr("guardian");
        other = makeAddr("other");
        b = createBudget();
        vm.deal(payer, 100 ether);
        vm.deal(other, 100 ether);
        vm.prank(payer);
        b.configure(plan());
        id = fund(payer, terms(1));
    }

    function createBudget() internal virtual returns (Budget) {
        return new Budget(keccak256("local-genesis"), policy, sponsor, meter, arbiter, guardian);
    }

    function plan() internal pure returns (Budget.Plan memory) {
        return Budget.Plan(10 ether, 1 ether, 12, 10, 10);
    }

    function terms(uint256 serial) internal view returns (Budget.Terms memory t) {
        t.agent = vm.addr(AGENT);
        t.provider = vm.addr(PROVIDER);
        t.payee = payee;
        t.service = keccak256("summary.tool.v1");
        t.scope = keccak256("approved-workspace");
        t.tariff = keccak256("1000 chars per unit");
        t.policyVersion = keccak256("v1");
        t.approval = bytes32(serial);
        t.total = 3 ether;
        t.daily = 1 ether;
        t.single = 0.25 ether;
        t.unitPrice = UNIT;
        t.gasPriceLimit = 10 gwei;
        t.uses = 10;
        t.begins = now0;
        t.ends = now0 + 7 days;
        t.allowPartial = true;
    }

    function sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function approval(address owner, Budget.Terms memory t) internal view returns (bytes32 digest, uint48 until) {
        until = uint48(block.timestamp + 90);
        digest = b.activationDigest(b.grantId(owner, t), until);
    }

    function fund(address owner, Budget.Terms memory t) internal returns (bytes32) {
        (bytes32 digest, uint48 until) = approval(owner, t);
        bytes memory clearance = sign(POLICY, digest);
        vm.prank(owner);
        return b.fund{value: t.total}(t, until, clearance, "", "");
    }

    function order(uint256 serial, uint64 units) internal view returns (Budget.Request memory q) {
        q.work = bytes32(serial);
        q.quote = keccak256(abi.encode("quote", serial));
        q.sourceItem = keccak256(abi.encode("unique task", serial));
        q.consent = keccak256(abi.encode("data permit", serial));
        q.service = keccak256("summary.tool.v1");
        q.scope = keccak256("approved-workspace");
        q.units = units;
        q.issuedAt = uint48(block.timestamp);
        q.expiresAt = q.issuedAt + 90;
    }

    function reserve(bytes32 grant, Budget.Request memory q, bytes4 error) internal {
        bytes32 d = b.orderDigest(grant, q);
        bytes memory a = sign(AGENT, d);
        bytes memory v = sign(PROVIDER, d);
        bytes memory p = sign(POLICY, d);
        if (error != bytes4(0)) vm.expectRevert(error);
        vm.prank(sponsor);
        b.reserve(grant, q, a, v, p);
    }

    function start(bytes32 work) internal {
        vm.prank(policy);
        b.start(work, keccak256(abi.encode("permit", work)));
    }

    function deliver(bytes32 work, uint64 units, bytes32 receipt, bytes4 error) internal {
        bytes32 output = keccak256(abi.encode("result", work));
        bytes memory sig = sign(PROVIDER, b.deliveryDigest(work, receipt, output, units));
        if (error != bytes4(0)) vm.expectRevert(error);
        vm.prank(meter);
        b.attest(work, receipt, output, units, sig);
    }

    function runJob(bytes32 grant, uint256 serial, uint64 maximum, uint64 actual) internal {
        reserve(grant, order(serial, maximum), 0);
        start(bytes32(serial));
        deliver(bytes32(serial), actual, keccak256(abi.encode("receipt", serial)), 0);
    }
}

contract AgentServiceBudgetTest is AgentBudgetFixture {
    function testPartialDeliveryNoOtherRecipientAndRefund() public {
        runJob(id, 1, 25, 15);
        assertEq(b.available(id), 2.75 ether);
        (uint256 recent, uint256 count, uint128 held, uint16 open) = b.usage(id);
        assertEq(recent, 0);
        assertEq(count, 1);
        assertEq(held, 0.25 ether);
        assertEq(open, 1);
        vm.expectRevert(Budget.InvalidState.selector);
        b.settle(bytes32(uint256(1)));
        skip(10 minutes);
        vm.prank(other);
        b.settle(bytes32(uint256(1)));
        assertEq(payee.balance, 0.15 ether);
        assertEq(b.available(id), 2.85 ether);
        assertEq(address(b).balance, b.totalEscrow());
        vm.expectRevert(Budget.InvalidState.selector);
        b.settle(bytes32(uint256(1)));
        vm.prank(payer);
        b.stop(id);
        vm.expectRevert(Budget.NotAllowed.selector);
        vm.prank(other);
        b.refund(id);
        vm.prank(payer);
        b.refund(id);
        assertEq(payer.balance, 100 ether - 0.15 ether);
        assertEq(other.balance, 100 ether);
        assertEq(b.available(id), 0);
        assertEq(b.totalEscrow(), 0);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(payer);
        b.refund(id);
    }

    function testLimitsAcrossMidnightAndAtExactRollingBoundary() public {
        for (uint256 i = 1; i <= 4; i++) {
            reserve(id, order(i, 25), 0);
        }
        skip(60);
        reserve(id, order(5, 1), SpendWindow.Capacity.selector);
        for (uint256 i = 1; i <= 4; i++) {
            start(bytes32(i));
            deliver(bytes32(i), 25, bytes32(i), 0);
        }
        skip(10 minutes);
        for (uint256 i = 1; i <= 4; i++) {
            b.settle(bytes32(i));
        }
        skip(1 days - 1);
        reserve(id, order(5, 1), SpendWindow.Capacity.selector);
        skip(1);
        reserve(id, order(5, 1), 0);
        (uint256 recent, uint256 count, uint128 held,) = b.usage(id);
        assertEq(recent, 0);
        assertEq(count, 1);
        assertEq(held, UNIT);
    }

    function testCancellationDoesNotReturnCountOrPermitReuse() public {
        for (uint256 i = 1; i <= 10; i++) {
            reserve(id, order(i, 1), 0);
            vm.prank(payer);
            b.release(bytes32(i));
        }
        reserve(id, order(11, 1), SpendWindow.Capacity.selector);
        assertEq(b.available(id), 3 ether);
        skip(1 days);
        reserve(id, order(10, 1), Budget.InvalidOrder.selector);
        reserve(id, order(11, 1), 0);
    }

    function testStoppedBeforeAndAfterEvidence() public {
        runJob(id, 1, 25, 19);
        reserve(id, order(2, 25), 0);
        start(bytes32(uint256(2)));
        reserve(id, order(3, 25), 0);
        skip(1);
        vm.prank(guardian);
        b.stop(id);
        reserve(id, order(4, 1), Budget.InvalidState.selector);
        vm.expectRevert(Budget.InvalidState.selector);
        start(bytes32(uint256(3)));
        deliver(bytes32(uint256(2)), 20, bytes32(uint256(2)), Budget.InvalidState.selector);
        b.release(bytes32(uint256(3)));
        vm.prank(payer);
        b.refund(id);
        assertEq(b.totalEscrow(), 0.5 ether);
        skip(10 minutes);
        b.settle(bytes32(uint256(1)));
        vm.expectRevert(Budget.InvalidState.selector);
        b.release(bytes32(uint256(2)));
        vm.warp(now0 + 1 days);
        b.release(bytes32(uint256(2)));
        vm.prank(payer);
        b.refund(id);
        assertEq(payee.balance, 0.19 ether);
        assertEq(address(b).balance, 0);
    }

    function testParentExposureSurvivesStopAndNewEpoch() public {
        for (uint256 i = 1; i <= 4; ++i) {
            reserve(id, order(i, 25), 0);
            start(bytes32(i));
            vm.prank(payer);
            b.dispute(bytes32(i), bytes32(i));
        }
        vm.prank(guardian);
        b.stopAll(payer);
        vm.prank(payer);
        b.refund(id);
        assertEq(b.parent(payer).committed, 1 ether);
        skip(1 days + 1);
        bytes32 replacement = fund(payer, terms(2));
        reserve(replacement, order(5, 1), SpendWindow.Capacity.selector);
        reserve(id, order(5, 1), Budget.InvalidState.selector);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(payer);
        b.configure(plan());
        vm.prank(arbiter);
        b.resolve(bytes32(uint256(1)), false);
        reserve(replacement, order(5, 25), 0);
        reserve(replacement, order(6, 1), SpendWindow.Capacity.selector);
        assertEq(b.totalEscrow(), 4 ether);
        skip(7 days);
        for (uint256 i = 2; i <= 5; i++) {
            b.release(bytes32(i));
        }
        vm.prank(payer);
        b.refund(id);
        vm.prank(payer);
        b.refund(replacement);
        assertEq(b.totalEscrow(), 0);
        vm.prank(payer);
        b.configure(plan());
        assertEq(b.parent(payer).committed, 0);
    }

    function testDisputeAndPayeeFreeze() public {
        runJob(id, 1, 20, 14);
        runJob(id, 2, 20, 20);
        reserve(id, order(3, 20), 0);
        start(bytes32(uint256(3)));
        for (uint256 i = 1; i <= 3; i++) {
            vm.prank(payer);
            b.dispute(bytes32(i), bytes32(i));
        }
        skip(11 minutes);
        vm.expectRevert(Budget.InvalidState.selector);
        b.settle(bytes32(uint256(1)));
        vm.expectRevert(Budget.NotAllowed.selector);
        vm.prank(policy);
        b.resolve(bytes32(uint256(1)), true);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(arbiter);
        b.resolve(bytes32(uint256(3)), true);
        vm.prank(arbiter);
        b.resolve(bytes32(uint256(1)), true);
        assertEq(payee.balance, 14 * UNIT);
        vm.prank(guardian);
        b.freezePayee(id);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(arbiter);
        b.resolve(bytes32(uint256(2)), true);
        vm.warp(now0 + 8 days);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(arbiter);
        b.resolve(bytes32(uint256(2)), false);
        b.release(bytes32(uint256(2)));
        b.release(bytes32(uint256(3)));
        vm.prank(payer);
        b.refund(id);
        assertEq(b.totalEscrow(), 0);
    }

    function testExpiryAndQuoteEdges() public {
        Budget.Request memory q = order(1, 1);
        reserve(id, q, 0);
        skip(90);
        reserve(id, newQuoteAt(q, 2), Budget.InvalidOrder.selector);
        vm.expectRevert(Budget.InvalidState.selector);
        start(q.work);
        b.release(q.work);
        reserve(id, order(2, 1), 0);
        start(bytes32(uint256(2)));
        skip(15 minutes);
        deliver(bytes32(uint256(2)), 1, bytes32(uint256(2)), Budget.InvalidState.selector);
        runJob(id, 3, 1, 1);
        skip(1 days);
        vm.expectRevert(Budget.InvalidState.selector);
        b.settle(bytes32(uint256(3)));
        b.release(bytes32(uint256(3)));
        vm.warp(now0 + 7 days - 1);
        reserve(id, order(4, 2), 0);
        start(bytes32(uint256(4)));
        skip(1);
        deliver(bytes32(uint256(4)), 1, bytes32(uint256(4)), Budget.InvalidState.selector);
        reserve(id, order(5, 2), Budget.InvalidState.selector);
    }

    function newQuoteAt(Budget.Request memory original, uint256 serial)
        private
        view
        returns (Budget.Request memory q)
    {
        q = order(serial, 1);
        q.issuedAt = original.issuedAt;
        q.expiresAt = original.expiresAt;
    }

    function testGlobalUniquenessOfWorkQuoteMeterAndPermit() public {
        bytes32 another = fund(payer, terms(2));
        Budget.Request memory first = order(1, 1);
        runJob(id, 1, 1, 1);
        reserve(another, first, Budget.InvalidOrder.selector);
        Budget.Request memory q = order(2, 1);
        q.quote = first.quote;
        reserve(another, q, Budget.InvalidOrder.selector);
        q = order(2, 1);
        q.sourceItem = first.sourceItem;
        reserve(another, q, Budget.InvalidOrder.selector);
        reserve(another, order(2, 1), 0);
        vm.expectRevert(Budget.InvalidState.selector);
        vm.prank(policy);
        b.start(q.work, keccak256(abi.encode("permit", bytes32(uint256(1)))));
        start(q.work);
        deliver(q.work, 1, keccak256(abi.encode("receipt", uint256(1))), Budget.InvalidState.selector);
        deliver(q.work, 1, bytes32(uint256(2)), 0);
        deliver(q.work, 1, bytes32(uint256(3)), Budget.InvalidState.selector);
    }

    function testCorporateNeedsIndependentApproversAndPolicyApproval() public {
        address company = address(new TestBudgetRecipient());
        vm.deal(company, 10 ether);
        vm.prank(company);
        b.configure(plan());
        Budget.Terms memory t = terms(2);
        t.finance = vm.addr(FINANCE);
        t.approver = vm.addr(APPROVER);
        (bytes32 d, uint48 until) = approval(company, t);
        bytes memory clearance = sign(POLICY, d);
        bytes memory finance = sign(FINANCE, d);
        bytes memory director = sign(APPROVER, d);
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(company);
        b.fund{value: t.total}(t, until, clearance, finance, finance);
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(company);
        b.fund{value: t.total}(t, until, "", finance, director);
        t.approver = t.finance;
        vm.expectRevert(Budget.InvalidTerms.selector);
        vm.prank(company);
        b.fund{value: t.total}(t, until, clearance, finance, finance);
        t.approver = vm.addr(APPROVER);
        vm.prank(company);
        bytes32 grant = b.fund{value: t.total}(t, until, clearance, finance, director);
        assertEq(b.available(grant), t.total);
        assertEq(b.grant(grant).owner, company);
        assertEq(b.parent(payer).committed, 3 ether);
        assertEq(b.parent(company).committed, 3 ether);
    }

    function testTermsCannotChangeAfterApprovalOrExceedPayerPlan() public {
        Budget.Terms memory t = terms(2);
        (bytes32 d, uint48 until) = approval(payer, t);
        bytes memory clearance = sign(POLICY, d);
        t.payee = other;
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(payer);
        b.fund{value: t.total}(t, until, clearance, "", "");
        t.payee = payee;
        t.total = 8 ether;
        vm.expectRevert(Budget.InvalidTerms.selector);
        vm.prank(payer);
        b.fund{value: t.total}(t, until, clearance, "", "");
        t.total = 3 ether;
        vm.expectRevert(Budget.InvalidTerms.selector);
        vm.prank(payer);
        b.fund{value: 2 ether}(t, until, clearance, "", "");
        Budget.Terms memory replay = terms(1);
        vm.expectRevert(Budget.InvalidTerms.selector);
        vm.prank(payer);
        b.fund{value: t.total}(replay, until, clearance, "", "");
        skip(90);
        vm.expectRevert(Budget.InvalidTerms.selector);
        vm.prank(payer);
        b.fund{value: t.total}(t, until, clearance, "", "");
        assertEq(address(b).balance, 3 ether);
    }

    function testOnlyFixedServiceWithAllEvidence() public {
        Budget.Request memory q = order(1, 20);
        bytes32 d = b.orderDigest(id, q);
        bytes memory a = sign(AGENT, d);
        bytes memory p = sign(POLICY, d);
        bytes memory v = sign(PROVIDER, d);
        vm.expectRevert(Budget.NotAllowed.selector);
        vm.prank(other);
        b.reserve(id, q, a, v, p);
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(sponsor);
        b.reserve(id, q, a, v, "");
        q.units = 19;
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(sponsor);
        b.reserve(id, q, a, v, p);
        q.units = 26;
        reserve(id, q, Budget.InvalidOrder.selector);
        q.units = 1;
        q.service = keccak256("unapproved");
        reserve(id, q, Budget.InvalidOrder.selector);
        q = order(1, 1);
        q.scope = keccak256("other documents");
        reserve(id, q, Budget.InvalidOrder.selector);
        q = order(1, 1);
        q.consent = bytes32(0);
        reserve(id, q, Budget.InvalidOrder.selector);
        vm.txGasPrice(11 gwei);
        reserve(id, order(1, 1), Budget.NotAllowed.selector);
        assertEq(b.totalEscrow(), 3 ether);
        assertEq(b.available(id), 3 ether);
        vm.txGasPrice(0);
        reserve(id, order(1, 1), 0);
        vm.expectRevert(Budget.NotAllowed.selector);
        vm.prank(sponsor);
        b.start(q.work, keccak256("invalid"));
        start(q.work);
        address provider = vm.addr(PROVIDER);
        vm.expectRevert(Budget.NotAllowed.selector);
        vm.prank(provider);
        b.attest(q.work, q.quote, q.work, 1, v);
        vm.expectRevert(Budget.InvalidEvidence.selector);
        vm.prank(meter);
        b.attest(q.work, q.quote, q.work, 1, v);
        deliver(q.work, 2, q.quote, Budget.InvalidState.selector);
    }

    function testPayeeRefusalDoesNotSpendAndCallbackCannotSettleTwice() public {
        TestBudgetRecipient receiver = new TestBudgetRecipient();
        Budget.Terms memory t = terms(2);
        t.payee = address(receiver);
        bytes32 another = fund(payer, t);
        runJob(another, 1, 10, 8);
        bytes32 ref = bytes32(uint256(1));
        skip(10 minutes);
        receiver.configure(b, ref, true);
        vm.expectRevert(Budget.TransferFailed.selector);
        b.settle(ref);
        assertEq(uint256(b.job(ref).phase), uint256(Budget.Phase.Delivered));
        assertEq(b.totalEscrow(), 6 ether);
        assertEq(b.available(another), 2.9 ether);
        receiver.configure(b, ref, false);
        b.settle(ref);
        assertFalse(receiver.reentered());
        assertEq(receiver.received(), 8 * UNIT);
        assertEq(b.totalEscrow(), 6 ether - 8 * UNIT);
        assertEq(b.available(id), 3 ether);
    }

    function testFixedTariffRefusesPartialAndNoStartsBeforeWindow() public {
        Budget.Terms memory t = terms(2);
        t.begins = now0 + 90;
        t.allowPartial = false;
        bytes32 another = fund(payer, t);
        reserve(another, order(1, 1), Budget.InvalidState.selector);
        skip(90);
        reserve(another, order(1, 10), 0);
        bytes32 work = bytes32(uint256(1));
        start(work);
        deliver(work, 8, work, Budget.InvalidEvidence.selector);
        deliver(work, 10, work, 0);
        vm.prank(payer);
        b.stop(another);
        skip(10 minutes);
        vm.expectRevert(Budget.InvalidState.selector);
        b.settle(work);
    }

    function testNoResetWithNewVersionOrTermBoundaries() public {
        bytes32 another = fund(payer, terms(2));
        for (uint256 i = 1; i <= 10; i++) {
            reserve(i % 2 == 0 ? another : id, order(i, 1), 0);
            vm.prank(payer);
            b.release(bytes32(i));
        }
        reserve(id, order(11, 1), SpendWindow.Capacity.selector);
        (, uint256 count,,) = b.usage(b.sourceKey(payer, keccak256("approved-workspace")));
        assertEq(count, 10);
        skip(1 days);
        reserve(id, order(11, 1), 0);
        assertEq(b.available(another), 3 ether);
    }

    function testFuzzConservation(uint64 maxUnits, uint64 units, uint32 delay) public {
        maxUnits = uint64(bound(maxUnits, 1, 25));
        units = uint64(bound(units, 1, maxUnits));
        delay = uint32(bound(delay, 0, 2 days));
        runJob(id, 1, maxUnits, units);
        skip(1);
        vm.prank(payer);
        b.stop(id);
        vm.prank(payer);
        b.refund(id);
        assertEq(b.totalEscrow(), UNIT * maxUnits);
        skip(10 minutes + delay);
        bool paid = block.timestamp < now0 + 1 days;
        if (paid) b.settle(bytes32(uint256(1)));
        else b.release(bytes32(uint256(1)));
        if (b.available(id) != 0) {
            vm.prank(payer);
            b.refund(id);
        }
        assertEq(b.totalEscrow(), 0);
        assertEq(address(b).balance, 0);
        assertEq(payer.balance + payee.balance, 100 ether);
        assertEq(payee.balance, paid ? UNIT * units : 0);
        assertEq(b.parent(payer).committed, payee.balance);
    }
}

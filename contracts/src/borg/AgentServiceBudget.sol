// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SpendWindow} from "./SpendWindow.sol";

// Info: (20261224 - Luphia) 限定原生 BOLT 的獨立帳本。無升級、移轉管理人、提領至第三方或代執行任意指令的入口。
contract AgentServiceBudget is EIP712, ReentrancyGuard {
    using SpendWindow for SpendWindow.Window;

    bytes32 public immutable genesis;
    uint256 public immutable network;
    address public immutable policy;
    address public immutable sponsor;
    address public immutable meter;
    address public immutable arbitrator;
    address public immutable guardian;

    uint48 public constant QUOTE_TTL = 90 seconds;
    uint48 public constant RUN_TTL = 15 minutes;
    uint48 public constant CLAIM_TTL = 1 days;
    uint48 public constant REVIEW = 10 minutes;
    uint48 public constant DISPUTE_TTL = 7 days;

    bytes32 private constant ACTIVATE = keccak256("Activate(bytes32 grant,uint48 until)");
    bytes32 private constant ORDER = keccak256(
        "Order(bytes32 grant,bytes32 work,bytes32 quote,bytes32 sourceItem,bytes32 consent,bytes32 service,bytes32 scope,uint64 units,uint48 issuedAt,uint48 expiresAt)"
    );
    bytes32 private constant RECEIPT =
        keccak256("Delivery(bytes32 order,bytes32 permit,bytes32 receipt,bytes32 output,uint64 units)");

    struct Plan {
        uint128 total;
        uint128 daily;
        uint16 uses;
        uint16 perAgent;
        uint16 perSource;
    }

    struct Terms {
        address agent;
        address provider;
        address payee;
        address finance;
        address approver;
        bytes32 service;
        bytes32 scope;
        bytes32 tariff;
        bytes32 policyVersion;
        bytes32 approval;
        uint128 total;
        uint128 daily;
        uint128 single;
        uint128 unitPrice;
        uint128 gasPriceLimit;
        uint16 uses;
        uint48 begins;
        uint48 ends;
        bool allowPartial;
    }

    struct Grant {
        address owner;
        uint64 epoch;
        uint48 stoppedAt;
        uint128 paid;
        uint128 refunded;
        Terms terms;
    }

    struct Request {
        bytes32 work;
        bytes32 quote;
        bytes32 sourceItem;
        bytes32 consent;
        bytes32 service;
        bytes32 scope;
        uint64 units;
        uint48 issuedAt;
        uint48 expiresAt;
    }

    enum Phase {
        None,
        Reserved,
        Started,
        Delivered,
        Disputed,
        Settled,
        Released
    }

    struct Job {
        bytes32 grant;
        bytes32 order;
        bytes32 permit;
        bytes32 receipt;
        uint128 maximum;
        uint128 due;
        uint48 quoteEnd;
        uint48 startedAt;
        uint48 deliveredAt;
        uint48 disputeEnd;
        Phase phase;
    }

    struct Parent {
        Plan limits;
        uint64 epoch;
        uint128 committed;
        uint128 paid;
    }

    mapping(address => Parent) private parents;
    mapping(bytes32 => Grant) private grants;
    mapping(bytes32 => Job) private jobs;
    mapping(bytes32 => SpendWindow.Window) private windows;
    mapping(bytes32 => bool) public usedQuote;
    mapping(bytes32 => bool) public usedItem;
    mapping(bytes32 => bool) public usedReceipt;
    mapping(bytes32 => bool) public usedApproval;
    mapping(bytes32 => bool) public usedPermit;
    mapping(bytes32 => bool) public settlementHold;
    mapping(address => mapping(uint64 => uint48)) public stoppedEpoch;
    uint256 public totalEscrow;

    error NotAllowed();
    error InvalidTerms();
    error InvalidOrder();
    error InvalidEvidence();
    error InvalidState();
    error TransferFailed();

    event Configured(address indexed owner, uint64 epoch, bytes32 plan);
    event Opened(bytes32 indexed grant, address indexed owner, bytes32 indexed service, uint128 amount, uint48 ends);
    event Reserved(bytes32 indexed grant, bytes32 indexed work, bytes32 indexed quote, uint128 maximum, uint64 units);
    event Started(bytes32 indexed work, bytes32 permit, uint48 deadline);
    event Delivered(bytes32 indexed work, bytes32 indexed receipt, bytes32 output, uint64 units, uint128 due);
    event Disputed(bytes32 indexed work, bytes32 caseId, uint48 deadline);
    event Closed(bytes32 indexed work, bytes32 indexed grant, uint128 paid, uint128 released);
    event Stopped(bytes32 indexed grant, address actor, bool settlementHold);
    event StoppedAll(address indexed owner, uint64 epoch, address actor);
    event Refunded(bytes32 indexed grant, address indexed owner, uint128 amount);

    constructor(
        bytes32 chainGenesis,
        address policy_,
        address sponsor_,
        address meter_,
        address arbitrator_,
        address guardian_
    ) EIP712("CAFECA Agent Service Budget", "1") {
        if (chainGenesis == 0) revert InvalidTerms();
        address[5] memory roles = [policy_, sponsor_, meter_, arbitrator_, guardian_];
        for (uint256 i; i < roles.length; ++i) {
            if (roles[i] == address(0) || roles[i] == address(this)) revert InvalidTerms();
            for (uint256 j; j < i; ++j) {
                if (roles[i] == roles[j]) revert InvalidTerms();
            }
        }
        genesis = chainGenesis;
        network = block.chainid;
        policy = policy_;
        sponsor = sponsor_;
        meter = meter_;
        arbitrator = arbitrator_;
        guardian = guardian_;
    }

    function parent(address owner) external view returns (Parent memory) {
        return parents[owner];
    }

    function grant(bytes32 id) external view returns (Grant memory) {
        return grants[id];
    }

    function job(bytes32 work) external view returns (Job memory) {
        return jobs[work];
    }

    function usage(bytes32 id) external view returns (uint256 recent, uint256 count, uint128 held, uint16 open) {
        SpendWindow.Window storage w = windows[id];
        (recent, count) = w.usage();
        return (recent, count, w.held, w.open);
    }

    function parentKey(address owner) public pure returns (bytes32) {
        return keccak256(abi.encode("payer", owner));
    }

    function agentKey(address owner, address agent) public pure returns (bytes32) {
        return keccak256(abi.encode("agent", owner, agent));
    }

    function sourceKey(address owner, bytes32 scope) public pure returns (bytes32) {
        return keccak256(abi.encode("source", owner, scope));
    }

    function configure(Plan calldata limits) external nonReentrant {
        Parent storage p = parents[msg.sender];
        (uint256 recent, uint256 count) = windows[parentKey(msg.sender)].usage();
        if (recent != 0 || count != 0 || p.committed != p.paid) revert InvalidState();
        if (
            limits.total < limits.daily || limits.daily == 0 || limits.uses > SpendWindow.MAX_USES
                || limits.perAgent == 0 || limits.perAgent > limits.uses || limits.perSource == 0
                || limits.perSource > limits.uses || block.timestamp == 0
        ) revert InvalidTerms();
        p.limits = limits;
        p.epoch++;
        p.committed = 0;
        p.paid = 0;
        emit Configured(msg.sender, p.epoch, keccak256(abi.encode(limits)));
    }

    function grantId(address owner, Terms calldata t) public view returns (bytes32) {
        Parent storage p = parents[owner];
        return keccak256(
            abi.encode("CAFECA service grant 1", network, genesis, address(this), owner, p.epoch, p.limits, t)
        );
    }

    function activationDigest(bytes32 id, uint48 until) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ACTIVATE, id, until)));
    }

    function orderDigest(bytes32 id, Request calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ORDER, id, q)));
    }

    function deliveryDigest(bytes32 work, bytes32 receipt, bytes32 output, uint64 units)
        public
        view
        returns (bytes32)
    {
        Job storage j = jobs[work];
        return _hashTypedDataV4(keccak256(abi.encode(RECEIPT, j.order, j.permit, receipt, output, units)));
    }

    function _independent(address a) private view returns (bool) {
        return a != address(0) && a != address(this) && a != policy && a != meter && a != sponsor && a != guardian
            && a != arbitrator;
    }

    function _checkRoles(Terms calldata t, bool enterprise) private {
        address[6] memory roles = [msg.sender, t.agent, t.provider, t.payee, t.finance, t.approver];
        uint256 n = enterprise ? 6 : 4;
        for (uint256 i; i < n; ++i) {
            if (!_independent(roles[i])) revert InvalidTerms();
            for (uint256 j; j < i; ++j) {
                if (roles[i] == roles[j]) revert InvalidTerms();
            }
        }
        _bindParticipants(roles, n);
    }

    // Info: (20261224 - Luphia) 多簽版另將已核准的參與地址與服務操作金鑰隔離。固定地址版只需上面的角色檢查。
    function _bindParticipants(address[6] memory, uint256) internal virtual {}

    // Info: (20261224 - Luphia) 出資者直接鎖款。政策服務另核對實名、企業類別及自然人分工。企業還須兩個獨立核准。
    function fund(
        Terms calldata t,
        uint48 until,
        bytes calldata clearance,
        bytes calldata financeSig,
        bytes calldata approverSig
    ) external payable nonReentrant returns (bytes32 id) {
        Parent storage p = parents[msg.sender];
        bool enterprise = t.finance != address(0) || t.approver != address(0);
        _checkRoles(t, enterprise);
        if (
            network != block.chainid || p.epoch == 0 || t.approval == 0 || usedApproval[t.approval] || t.service == 0
                || t.scope == 0 || t.tariff == 0 || t.policyVersion == 0 || msg.value != t.total
                || t.total > p.limits.total - p.committed || t.daily > p.limits.daily || t.daily > t.total
                || t.single > t.daily || t.unitPrice == 0 || t.single < t.unitPrice || t.uses == 0 || t.uses > p.limits.uses
                || t.gasPriceLimit == 0 || t.ends <= block.timestamp || t.begins >= t.ends || t.ends - t.begins > 30 days
                || t.begins > block.timestamp + 30 days || until <= block.timestamp || until > block.timestamp + 5 minutes
        ) {
            revert InvalidTerms();
        }
        id = grantId(msg.sender, t);
        bytes32 digest = activationDigest(id, until);
        if (!SignatureChecker.isValidSignatureNow(policy, digest, clearance)) revert InvalidEvidence();
        if (enterprise) {
            if (
                msg.sender.code.length == 0 || !SignatureChecker.isValidSignatureNow(t.finance, digest, financeSig)
                    || !SignatureChecker.isValidSignatureNow(t.approver, digest, approverSig)
            ) revert InvalidEvidence();
        } else if (financeSig.length != 0 || approverSig.length != 0) {
            revert InvalidTerms();
        }
        usedApproval[t.approval] = true;
        p.committed += t.total;
        totalEscrow += t.total;
        Grant storage g = grants[id];
        g.owner = msg.sender;
        g.epoch = p.epoch;
        g.terms = t;
        emit Opened(id, msg.sender, t.service, t.total, t.ends);
    }

    function _active(Grant storage g) private view {
        if (
            g.owner == address(0) || g.stoppedAt != 0 || g.epoch != parents[g.owner].epoch
                || block.timestamp < g.terms.begins || block.timestamp >= g.terms.ends || block.chainid != network
        ) {
            revert InvalidState();
        }
    }

    function available(bytes32 id) public view returns (uint128) {
        Grant storage g = grants[id];
        return g.terms.total - g.paid - g.refunded - windows[id].held;
    }

    function _hold(Grant storage g, bytes32 id, uint128 cost) private {
        Plan storage p = parents[g.owner].limits;
        if (cost > g.terms.single || cost > available(id)) revert SpendWindow.Capacity();
        windows[id].reserve(cost, g.terms.daily, g.terms.uses);
        windows[parentKey(g.owner)].reserve(cost, p.daily, p.uses);
        windows[agentKey(g.owner, g.terms.agent)].reserve(cost, p.daily, p.perAgent);
        windows[sourceKey(g.owner, g.terms.scope)].reserve(cost, p.daily, p.perSource);
    }

    // Info: (20261224 - Luphia) 代送者自行付網路費。訂單須有代理、供應商、資料及用途核驗服務三方對相同欄位的同意。
    function reserve(
        bytes32 id,
        Request calldata q,
        bytes calldata agentSig,
        bytes calldata quoteSig,
        bytes calldata policySig
    ) external nonReentrant {
        Grant storage g = grants[id];
        _active(g);
        Terms storage t = g.terms;
        if (msg.sender != sponsor || tx.gasprice > t.gasPriceLimit) revert NotAllowed();
        if (
            q.work == 0 || jobs[q.work].phase != Phase.None || q.quote == 0 || usedQuote[q.quote] || q.sourceItem == 0
                || usedItem[q.sourceItem] || q.consent == 0 || q.service != t.service || q.scope != t.scope || q.units == 0
                || q.units > t.single / t.unitPrice || q.issuedAt > block.timestamp || q.expiresAt <= block.timestamp
                || q.expiresAt > q.issuedAt + QUOTE_TTL
        ) {
            revert InvalidOrder();
        }
        bytes32 digest = orderDigest(id, q);
        if (
            !SignatureChecker.isValidSignatureNow(t.agent, digest, agentSig)
                || !SignatureChecker.isValidSignatureNow(t.provider, digest, quoteSig)
                || !SignatureChecker.isValidSignatureNow(policy, digest, policySig)
        ) revert InvalidEvidence();
        uint128 cost = t.unitPrice * q.units;
        _hold(g, id, cost);
        usedQuote[q.quote] = true;
        usedItem[q.sourceItem] = true;
        Job storage j = jobs[q.work];
        j.grant = id;
        j.order = digest;
        j.maximum = cost;
        j.quoteEnd = q.expiresAt;
        j.phase = Phase.Reserved;
        emit Reserved(id, q.work, q.quote, cost, q.units);
    }

    // Info: (20261224 - Luphia) 確認保留後須由獨立服務重新驗權及核發一次性的開工許可。未開始的預約不得計費。
    function start(bytes32 work, bytes32 permit) external nonReentrant {
        if (msg.sender != policy) revert NotAllowed();
        Job storage j = jobs[work];
        Grant storage g = grants[j.grant];
        _active(g);
        if (j.phase != Phase.Reserved || permit == 0 || usedPermit[permit] || block.timestamp >= j.quoteEnd) {
            revert InvalidState();
        }
        usedPermit[permit] = true;
        j.permit = permit;
        j.phase = Phase.Started;
        j.startedAt = uint48(block.timestamp);
        uint48 end = j.startedAt + RUN_TTL;
        emit Started(work, permit, end < g.terms.ends ? end : g.terms.ends);
    }

    // Info: (20261224 - Luphia) 獨立計量方在停止前送出供應商簽署的收據。鏈上時間決定是否及時，無法事後自填交付時間。
    function attest(bytes32 work, bytes32 receipt, bytes32 output, uint64 units, bytes calldata providerSig)
        external
        nonReentrant
    {
        if (msg.sender != meter) revert NotAllowed();
        Job storage j = jobs[work];
        Grant storage g = grants[j.grant];
        _active(g);
        if (
            j.phase != Phase.Started || block.timestamp >= j.startedAt + RUN_TTL || units == 0
                || units > j.maximum / g.terms.unitPrice || receipt == 0 || usedReceipt[receipt] || output == 0
        ) {
            revert InvalidState();
        }
        uint128 due = units * g.terms.unitPrice;
        if (!g.terms.allowPartial && due != j.maximum) revert InvalidEvidence();
        if (
            !SignatureChecker.isValidSignatureNow(
                g.terms.provider, deliveryDigest(work, receipt, output, units), providerSig
            )
        ) {
            revert InvalidEvidence();
        }
        usedReceipt[receipt] = true;
        j.phase = Phase.Delivered;
        j.receipt = receipt;
        j.due = due;
        j.deliveredAt = uint48(block.timestamp);
        emit Delivered(work, receipt, output, units, due);
    }

    function _controller(address owner) private view {
        if (owner == address(0) || (msg.sender != owner && msg.sender != guardian && msg.sender != policy)) {
            revert NotAllowed();
        }
    }

    function stop(bytes32 id) external nonReentrant {
        Grant storage g = grants[id];
        _controller(g.owner);
        if (g.stoppedAt != 0) revert InvalidState();
        g.stoppedAt = uint48(block.timestamp);
        emit Stopped(id, msg.sender, settlementHold[id]);
    }

    function stopAll(address owner) external nonReentrant {
        _controller(owner);
        Parent storage p = parents[owner];
        if (p.epoch == 0) revert InvalidState();
        uint64 old = p.epoch++;
        stoppedEpoch[owner][old] = uint48(block.timestamp);
        emit StoppedAll(owner, old, msg.sender);
    }

    // Info: (20261224 - Luphia) 服務商停權時封鎖未付的請款。可釋回保留款，無人可變更收款帳戶或解除舊授權。
    function freezePayee(bytes32 id) external nonReentrant {
        if (msg.sender != guardian && msg.sender != policy) revert NotAllowed();
        Grant storage g = grants[id];
        if (g.owner == address(0)) revert InvalidState();
        settlementHold[id] = true;
        if (g.stoppedAt == 0) g.stoppedAt = uint48(block.timestamp);
        emit Stopped(id, msg.sender, true);
    }

    function _closed(Grant storage g) private view returns (bool) {
        return g.stoppedAt != 0 || block.timestamp >= g.terms.ends || parents[g.owner].epoch != g.epoch;
    }

    function _payable(Job storage j) private view {
        Grant storage g = grants[j.grant];
        uint48 stoppedAt = stoppedEpoch[g.owner][g.epoch];
        if (
            settlementHold[j.grant] || block.chainid != network || j.deliveredAt == 0 || j.due == 0
                || (g.stoppedAt != 0 && j.deliveredAt >= g.stoppedAt) || (stoppedAt != 0 && j.deliveredAt >= stoppedAt)
                || block.timestamp < j.deliveredAt + REVIEW
        ) revert InvalidState();
    }

    function settle(bytes32 work) external nonReentrant {
        Job storage j = jobs[work];
        if (j.phase != Phase.Delivered || block.timestamp >= j.startedAt + CLAIM_TTL) revert InvalidState();
        _payable(j);
        _close(work, j, j.due);
    }

    function dispute(bytes32 work, bytes32 caseId) external nonReentrant {
        Job storage j = jobs[work];
        _controller(grants[j.grant].owner);
        if (
            caseId == 0 || (j.phase != Phase.Started && j.phase != Phase.Delivered)
                || block.timestamp >= j.startedAt + CLAIM_TTL
        ) revert InvalidState();
        j.phase = Phase.Disputed;
        j.disputeEnd = j.startedAt + CLAIM_TTL + DISPUTE_TTL;
        emit Disputed(work, caseId, j.disputeEnd);
    }

    function resolve(bytes32 work, bool acceptDelivery) external nonReentrant {
        if (msg.sender != arbitrator) revert NotAllowed();
        Job storage j = jobs[work];
        if (j.phase != Phase.Disputed || block.timestamp >= j.disputeEnd) revert InvalidState();
        if (acceptDelivery) _payable(j);
        _close(work, j, acceptDelivery ? j.due : 0);
    }

    function release(bytes32 work) external nonReentrant {
        Job storage j = jobs[work];
        Grant storage g = grants[j.grant];
        bool canRelease;
        if (j.phase == Phase.Reserved) {
            canRelease = msg.sender == g.owner || msg.sender == policy || block.timestamp >= j.quoteEnd || _closed(g);
        } else if (j.phase == Phase.Disputed) {
            canRelease = block.timestamp >= j.disputeEnd;
        } else if (j.phase == Phase.Started || j.phase == Phase.Delivered) {
            canRelease = block.timestamp >= j.startedAt + CLAIM_TTL;
        }
        if (!canRelease) revert InvalidState();
        _close(work, j, 0);
    }

    function _close(bytes32 work, Job storage j, uint128 pay) private {
        Grant storage g = grants[j.grant];
        j.phase = pay > 0 ? Phase.Settled : Phase.Released;
        windows[j.grant].close(j.maximum, pay);
        windows[parentKey(g.owner)].close(j.maximum, pay);
        windows[agentKey(g.owner, g.terms.agent)].close(j.maximum, pay);
        windows[sourceKey(g.owner, g.terms.scope)].close(j.maximum, pay);
        emit Closed(work, j.grant, pay, j.maximum - pay);
        if (pay != 0) {
            g.paid += pay;
            parents[g.owner].paid += pay;
            totalEscrow -= pay;
            _send(g.terms.payee, pay);
        }
    }

    function refund(bytes32 id) external nonReentrant {
        Grant storage g = grants[id];
        if (msg.sender != g.owner || !_closed(g)) revert NotAllowed();
        uint128 amount = available(id);
        if (amount == 0) revert InvalidState();
        g.refunded += amount;
        parents[g.owner].committed -= amount;
        totalEscrow -= amount;
        emit Refunded(id, g.owner, amount);
        _send(g.owner, amount);
    }

    function _send(address recipient, uint128 amount) private {
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {CafecaMultisig} from "../governance/CafecaMultisig.sol";
import {AgentServiceBudget} from "./AgentServiceBudget.sol";

enum BudgetRole {
    Policy,
    Sponsor,
    Meter,
    Arbitrator,
    Guardian
}

// Info: (20261224 - Luphia) 固定服務地址只轉交指定預算合約的業務操作。無資產保管、代出資、任意呼叫或變更收款人的能力。
contract BudgetRoleAccount is IERC1271 {
    AgentBudgetRoles public immutable registry;
    BudgetRole public immutable role;

    error WrongOperator();

    constructor(BudgetRole kind) {
        registry = AgentBudgetRoles(msg.sender);
        role = kind;
    }

    modifier onlyOperator(BudgetRole required) {
        if (role != required || msg.sender != registry.activeOperator(role)) revert WrongOperator();
        _;
    }

    modifier onlySafety() {
        if ((role != BudgetRole.Guardian && role != BudgetRole.Policy) || msg.sender != registry.activeOperator(role)) {
            revert WrongOperator();
        }
        _;
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        if (role != BudgetRole.Policy || msg.sender != address(registry.budget())) return 0xffffffff;
        address signer = registry.activeOperator(role);
        if (signer == address(0) || !SignatureChecker.isValidSignatureNow(signer, digest, signature)) return 0xffffffff;
        return IERC1271.isValidSignature.selector;
    }

    function reserve(
        bytes32 grant,
        AgentServiceBudget.Request calldata request,
        bytes calldata agentSig,
        bytes calldata quoteSig,
        bytes calldata policySig
    ) external onlyOperator(BudgetRole.Sponsor) {
        registry.budget().reserve(grant, request, agentSig, quoteSig, policySig);
    }

    function start(bytes32 work, bytes32 permit) external onlyOperator(BudgetRole.Policy) {
        registry.budget().start(work, permit);
    }

    function attest(bytes32 work, bytes32 receipt, bytes32 output, uint64 units, bytes calldata sig)
        external
        onlyOperator(BudgetRole.Meter)
    {
        registry.budget().attest(work, receipt, output, units, sig);
    }

    function resolve(bytes32 work, bool acceptDelivery) external onlyOperator(BudgetRole.Arbitrator) {
        registry.budget().resolve(work, acceptDelivery);
    }

    function stop(bytes32 grant) external onlySafety {
        registry.budget().stop(grant);
    }

    function stopAll(address payer) external onlySafety {
        registry.budget().stopAll(payer);
    }

    function freezePayee(bytes32 grant) external onlySafety {
        registry.budget().freezePayee(grant);
    }

    function dispute(bytes32 work, bytes32 caseId) external onlySafety {
        registry.budget().dispute(work, caseId);
    }
}

// Info: (20261224 - Luphia) 先前出資、提供服務或收款的地址不得在換鑰時取得政策、計量或仲裁等服務權力。
contract ManagedAgentBudget is AgentServiceBudget {
    AgentBudgetRoles private immutable registry;
    mapping(address => bool) public participant;

    constructor(bytes32 genesis_, address[5] memory accounts)
        AgentServiceBudget(genesis_, accounts[0], accounts[1], accounts[2], accounts[3], accounts[4])
    {
        registry = AgentBudgetRoles(msg.sender);
    }

    function _bindParticipants(address[6] memory parties, uint256 count) internal override {
        for (uint256 i; i < count; ++i) {
            if (!registry.allowedParty(parties[i])) revert InvalidTerms();
            participant[parties[i]] = true;
        }
    }
}

// Info: (20261224 - Luphia) 五組獨立多簽各管理一個服務角色。部署者沒有後門。核心、角色地址、原出資者、收款人與授權均不隨換鑰改變。
contract AgentBudgetRoles {
    uint48 public constant DELAY = 1 days;
    uint48 public constant ACCEPT_WINDOW = 7 days;

    struct Proposal {
        address nominee;
        uint48 readyAt;
        uint48 expiresAt;
        uint64 serial;
        uint256 councilNonce;
    }

    ManagedAgentBudget public immutable budget;
    mapping(BudgetRole => CafecaMultisig) public council;
    mapping(BudgetRole => BudgetRoleAccount) public account;
    mapping(BudgetRole => address) public operator;
    mapping(BudgetRole => Proposal) public pending;
    mapping(address => bool) public reserved;
    uint64 private serial;

    error InvalidRoleSetup();
    error NotCouncil();
    error StaleOperation();
    error InvalidNomination();

    event Appointed(BudgetRole indexed role, address indexed council, address account, address indexed operator);
    event Nominated(
        BudgetRole indexed role, uint64 indexed serial, address indexed nominee, uint48 readyAt, uint48 expiresAt
    );
    event Cancelled(BudgetRole indexed role, uint64 indexed serial);
    event Rotated(BudgetRole indexed role, address indexed previous, address indexed current);
    event Suspended(BudgetRole indexed role, address indexed previous);

    constructor(bytes32 genesis, address[5] memory councils, address[5] memory operators) {
        reserved[address(this)] = true;
        address[5] memory accounts;
        for (uint256 i; i < 5; ++i) {
            BudgetRole r = BudgetRole(i);
            address c = councils[i];
            if (reserved[c] || c.codehash != keccak256(type(CafecaMultisig).runtimeCode)) revert InvalidRoleSetup();
            council[r] = CafecaMultisig(payable(c));
            if (council[r].threshold() < 2) revert InvalidRoleSetup();
            reserved[c] = true;
            account[r] = new BudgetRoleAccount(r);
            accounts[i] = address(account[r]);
            reserved[accounts[i]] = true;
        }
        budget = new ManagedAgentBudget(genesis, accounts);
        reserved[address(budget)] = true;
        for (uint256 i; i < 5; ++i) {
            BudgetRole r = BudgetRole(i);
            _independentCouncil(r);
            _eligible(operators[i]);
            reserved[operators[i]] = true;
            operator[r] = operators[i];
            emit Appointed(r, councils[i], accounts[i], operators[i]);
        }
    }

    modifier onlyCouncil(BudgetRole r) {
        if (msg.sender != address(council[r]) || council[r].threshold() < 2) revert NotCouncil();
        _;
    }

    function _isCouncilMember(address candidate) private view returns (bool) {
        for (uint256 i; i < 5; ++i) {
            if (council[BudgetRole(i)].isOwner(candidate)) return true;
        }
        return false;
    }

    function activeOperator(BudgetRole r) external view returns (address) {
        address key = operator[r];
        if (key == address(0) || council[r].threshold() < 2 || _isCouncilMember(key)) return address(0);
        return key;
    }

    function allowedParty(address candidate) public view returns (bool) {
        return candidate != address(0) && !reserved[candidate] && !_isCouncilMember(candidate);
    }

    function _independentCouncil(BudgetRole r) private view {
        address[] memory owners = council[r].owners();
        for (uint256 i; i < owners.length; ++i) {
            if (reserved[owners[i]] || budget.participant(owners[i])) revert InvalidRoleSetup();
            for (uint256 j; j < 5; ++j) {
                if (BudgetRole(j) != r && council[BudgetRole(j)].isOwner(owners[i])) revert InvalidRoleSetup();
            }
        }
    }

    function _eligible(address candidate) private view {
        if (!allowedParty(candidate) || budget.participant(candidate)) revert InvalidNomination();
    }

    function nominate(BudgetRole r, address expected, address nominee) external onlyCouncil(r) {
        if (operator[r] != expected || pending[r].expiresAt > block.timestamp) revert StaleOperation();
        _independentCouncil(r);
        _eligible(nominee);
        uint48 readyAt = uint48(block.timestamp) + DELAY;
        uint48 expiresAt = readyAt + ACCEPT_WINDOW;
        // Info: (20261224 - Luphia) 多簽在呼叫前已遞增 nonce。受領前如已另做決議（包括變更成員或門檻），須重新提名。
        pending[r] = Proposal(nominee, readyAt, expiresAt, ++serial, council[r].nonce());
        emit Nominated(r, serial, nominee, readyAt, expiresAt);
    }

    function cancel(BudgetRole r, uint64 ref) external onlyCouncil(r) {
        if (ref == 0 || pending[r].serial != ref) revert StaleOperation();
        delete pending[r];
        emit Cancelled(r, ref);
    }

    // Info: (20261224 - Luphia) 受領時重查角色分離，舊操作地址永久保留為禁用，防止舊授權因地址重新指派而恢復。
    function accept(BudgetRole r, uint64 ref) external {
        Proposal memory p = pending[r];
        if (
            msg.sender != p.nominee || ref != p.serial || block.timestamp < p.readyAt || block.timestamp >= p.expiresAt
                || council[r].threshold() < 2 || council[r].nonce() != p.councilNonce
        ) revert InvalidNomination();
        _independentCouncil(r);
        _eligible(msg.sender);
        address previous = operator[r];
        operator[r] = msg.sender;
        reserved[msg.sender] = true;
        delete pending[r];
        emit Rotated(r, previous, msg.sender);
    }

    function suspend(BudgetRole r, address expected) external onlyCouncil(r) {
        if (expected == address(0) || operator[r] != expected) revert StaleOperation();
        delete operator[r];
        uint64 ref = pending[r].serial;
        if (ref != 0) {
            delete pending[r];
            emit Cancelled(r, ref);
        }
        emit Suspended(r, expected);
    }
}

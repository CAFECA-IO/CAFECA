// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {CafecaMultisig} from "../governance/CafecaMultisig.sol";
import {IdentityRegistry} from "./IdentityRegistry.sol";

/// @title RotatingAttestationRegistry
/// @notice 新部署的三項授權及兩階段治理。建立唯一一份個人與法人資格紀錄供全站查核。
/// @dev 每種用途一個地址。接管時一併切換三種簽發權，歷史資格依原期限及撤銷狀態判定。
contract RotatingAttestationRegistry {
    enum Role {
        Kyc,
        Card,
        Guardian
    }

    struct Nomination {
        address receiver;
        uint48 deadline;
        bytes32 commitment;
    }

    uint48 public constant MAX_WINDOW = 7 days;
    IdentityRegistry public immutable identityRegistry;
    IdentityRegistry.SignerClass public immutable issuerClass;
    address public governance;
    uint64 public epoch;
    uint64 public proposalId;
    Nomination public pending;
    mapping(Role => address) public authorities;
    mapping(address => bool) public used;
    mapping(address => bool) public pastOrCurrentKyc;
    mapping(address => bool) public distrusted;

    event Proposed(uint64 indexed id, address indexed receiver, uint48 deadline, bytes32 commitment);
    event Cancelled(uint64 indexed id);
    event GovernanceTransferred(address indexed previous, address indexed current, uint64 epoch);
    event AuthorityChanged(Role indexed role, address indexed previous, address indexed current);
    event Distrusted(address indexed signer);

    error Unauthorized();
    error InvalidProposal();
    error InvalidAddress();
    error InvalidAuthority();
    error InvalidCouncil();

    constructor(address initial, address[3] memory roles, IdentityRegistry.SignerClass cls) {
        if (cls == IdentityRegistry.SignerClass.NONE) revert InvalidAuthority();
        issuerClass = cls;
        identityRegistry = new IdentityRegistry(address(this));
        used[address(identityRegistry)] = true;
        _handoff(initial, roles);
    }

    modifier onlyGovernance() {
        if (msg.sender != governance) revert Unauthorized();
        if (governance.code.length != 0) _council(governance);
        _;
    }

    /// @dev 接收方的多簽交易必須明列本次提案序號和三把新金鑰，取消重提後舊受領交易無效。
    function nominate(address receiver, address[3] calldata roles, uint48 deadline) external onlyGovernance {
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_WINDOW || pending.receiver != address(0)) {
            revert InvalidProposal();
        }
        _validate(receiver, roles);
        bytes32 commitment = keccak256(abi.encode(roles));
        pending = Nomination(receiver, deadline, commitment);
        emit Proposed(++proposalId, receiver, deadline, commitment);
    }

    function cancel() external onlyGovernance {
        if (pending.receiver == address(0)) revert InvalidProposal();
        _cancel();
    }

    function accept(uint64 id, address[3] calldata roles) external {
        Nomination memory p = pending;
        if (msg.sender != p.receiver) revert Unauthorized();
        if (id != proposalId || block.timestamp >= p.deadline || p.commitment != keccak256(abi.encode(roles))) {
            revert InvalidProposal();
        }
        delete pending;
        _handoff(msg.sender, roles);
    }

    /// @notice 日常換鑰。設為零地址可緊急停發，已退場的地址不可再獲任何角色。
    function rotate(Role role, address expected, address next) external onlyGovernance {
        if (expected != authorities[role] || next == expected) revert InvalidAuthority();
        if (next != address(0)) {
            _fresh(next);
            if (governance.code.length != 0 && CafecaMultisig(payable(governance)).isOwner(next)) {
                revert InvalidCouncil();
            }
        }
        if (pending.receiver != address(0)) _cancel();
        _change(role, next);
        if (role == Role.Kyc) ++epoch;
    }

    /// @notice 專供金鑰失陷時撤銷該簽發者的歷史效力，正常換鑰不影響原資格。
    function distrust(address signer) external onlyGovernance {
        if (!pastOrCurrentKyc[signer] || distrusted[signer]) revert InvalidAddress();
        distrusted[signer] = true;
        if (pending.receiver != address(0)) _cancel();
        if (signer == authorities[Role.Kyc]) {
            _change(Role.Kyc, address(0));
            ++epoch;
        }
        identityRegistry.setSigner(signer, IdentityRegistry.SignerClass.NONE);
        emit Distrusted(signer);
    }

    function isKycSigner(address signer) public view returns (bool) {
        return signer != address(0) && signer == authorities[Role.Kyc];
    }

    function isCardIssuer(address signer) external view returns (bool) {
        return signer != address(0) && signer == authorities[Role.Card];
    }

    function isGuardianAuthority(address signer) external view returns (bool) {
        return signer != address(0) && signer == authorities[Role.Guardian];
    }

    /// @notice 驗證模組只需查詢，不再雙寫兩份可能互相矛盾的證明。
    function levelOf(address account) external view returns (uint8) {
        return identityRegistry.levelOf(account);
    }

    function attestations(address account) external view returns (uint8, uint48, bytes32, address) {
        return identityRegistry.attestations(account);
    }

    function revoke(address account, uint8 reason, uint64 nonce) external onlyGovernance {
        identityRegistry.revoke(account, reason, nonce, "");
    }

    function suspend(address account, uint8 reason, uint64 nonce) external onlyGovernance {
        identityRegistry.suspend(account, reason, nonce, "");
    }

    function _fresh(address a) private view {
        if (a == address(0) || a == address(this) || used[a]) revert InvalidAddress();
    }

    /// @dev 多簽接管後，下一屆只能由相同受審程式碼及至少兩位簽署人接管。成員自身不可兼任簽發角色。
    function _council(address receiver) private view returns (CafecaMultisig council) {
        if (receiver.codehash != keccak256(type(CafecaMultisig).runtimeCode)) revert InvalidCouncil();
        council = CafecaMultisig(payable(receiver));
        if (council.threshold() < 2) revert InvalidCouncil();
        address[] memory members = council.owners();
        for (uint256 i; i < members.length; ++i) {
            if (used[members[i]] || members[i] == address(this)) revert InvalidCouncil();
        }
    }

    function _validate(address receiver, address[3] memory roles) private view {
        _fresh(receiver);
        if (receiver.code.length != 0 || governance.code.length != 0) {
            CafecaMultisig council = _council(receiver);
            for (uint256 i; i < roles.length; ++i) {
                if (council.isOwner(roles[i])) revert InvalidCouncil();
            }
            if (governance.code.length != 0) {
                CafecaMultisig prior = CafecaMultisig(payable(governance));
                address[] memory members = council.owners();
                for (uint256 i; i < members.length; ++i) {
                    if (prior.isOwner(members[i])) revert InvalidCouncil();
                }
                for (uint256 i; i < roles.length; ++i) {
                    if (prior.isOwner(roles[i])) revert InvalidCouncil();
                }
            }
        }
        for (uint256 i; i < roles.length; ++i) {
            _fresh(roles[i]);
            if (roles[i] == receiver) revert InvalidAddress();
            for (uint256 j; j < i; ++j) {
                if (roles[i] == roles[j]) revert InvalidAddress();
            }
        }
    }

    function _cancel() private {
        delete pending;
        emit Cancelled(proposalId);
    }

    function _change(Role role, address next) private {
        address previous = authorities[role];
        if (role == Role.Kyc) {
            if (previous != address(0)) identityRegistry.retireSigner(previous);
            if (next != address(0)) identityRegistry.setSigner(next, issuerClass);
        }
        emit AuthorityChanged(role, previous, next);
        authorities[role] = next;
        if (next != address(0)) used[next] = true;
        if (role == Role.Kyc && next != address(0)) pastOrCurrentKyc[next] = true;
    }

    function _handoff(address receiver, address[3] memory roles) private {
        _validate(receiver, roles);
        address previous = governance;
        governance = receiver;
        used[receiver] = true;
        for (uint256 i; i < roles.length; ++i) {
            _change(Role(i), roles[i]);
        }
        emit GovernanceTransferred(previous, receiver, ++epoch);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @title RotatingAttestationRegistry
/// @notice 僅供新部署的綁卡與復原信任來源。現有模組的 immutable 參照不因部署本合約而變更。
/// @dev 每種用途一個地址。接管時一併切換三種簽發權，歷史資格依原期限及撤銷狀態判定。
contract RotatingAttestationRegistry {
    enum Role {
        Kyc,
        Card,
        Guardian
    }

    struct Attestation {
        uint8 level;
        uint48 expiry;
        bytes32 claimsRoot;
        address signer;
    }

    struct Nomination {
        address receiver;
        uint48 deadline;
        bytes32 commitment;
    }

    uint48 public constant MAX_WINDOW = 7 days;
    bytes32 private constant DOMAIN = keccak256("CAFECA_ROTATING_ATTESTATION_V1");
    address public governance;
    uint64 public epoch;
    uint64 public proposalId;
    Nomination public pending;
    mapping(Role => address) public authorities;
    mapping(address => bool) public used;
    mapping(address => bool) public pastOrCurrentKyc;
    mapping(address => bool) public distrusted;
    mapping(address => Attestation) public attestations;
    mapping(address => uint64) public nonceOf;
    mapping(address => bool) public revoked;

    event Proposed(uint64 indexed id, address indexed receiver, uint48 deadline, bytes32 commitment);
    event Cancelled(uint64 indexed id);
    event GovernanceTransferred(address indexed previous, address indexed current, uint64 epoch);
    event AuthorityChanged(Role indexed role, address indexed previous, address indexed current);
    event Attested(address indexed account, uint8 level, uint48 expiry, bytes32 claimsRoot, address signer);
    event Revoked(address indexed account, uint64 nonce);
    event Distrusted(address indexed signer);

    error Unauthorized();
    error InvalidProposal();
    error InvalidAddress();
    error InvalidAttestation();

    constructor(address initial, address[3] memory roles) {
        _handoff(initial, roles);
    }

    modifier onlyGovernance() {
        if (msg.sender != governance) revert Unauthorized();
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
    function rotate(Role role, address next) external onlyGovernance {
        if (next != address(0)) _fresh(next);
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

    function attestationDigest(address account, uint8 level, bytes32 root, uint48 expiry)
        public
        view
        returns (bytes32)
    {
        return MessageHashUtils.toEthSignedMessageHash(
            keccak256(
                abi.encode(
                    DOMAIN, block.chainid, address(this), epoch, account, nonceOf[account] + 1, level, root, expiry
                )
            )
        );
    }

    function attest(address account, uint8 level, bytes32 root, uint48 expiry, bytes calldata sig) external {
        if (account == address(0) || level == 0 || level > 2 || root == bytes32(0) || expiry <= block.timestamp) {
            revert InvalidAttestation();
        }
        address signer = ECDSA.recover(attestationDigest(account, level, root, expiry), sig);
        if (!isKycSigner(signer)) revert Unauthorized();
        ++nonceOf[account];
        revoked[account] = false;
        attestations[account] = Attestation(level, expiry, root, signer);
        emit Attested(account, level, expiry, root, signer);
    }

    function revoke(address account, uint64 expected) external {
        if (msg.sender != account && msg.sender != governance) revert Unauthorized();
        if (expected != nonceOf[account] || account == address(0)) revert InvalidAttestation();
        revoked[account] = true;
        emit Revoked(account, ++nonceOf[account]);
    }

    function levelOf(address account) external view returns (uint8) {
        Attestation storage a = attestations[account];
        if (revoked[account] || a.expiry <= block.timestamp || distrusted[a.signer]) return 0;
        return a.level;
    }

    function _fresh(address a) private view {
        if (a == address(0) || a == address(this) || used[a]) revert InvalidAddress();
    }

    function _validate(address receiver, address[3] memory roles) private view {
        _fresh(receiver);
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
        emit AuthorityChanged(role, authorities[role], next);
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

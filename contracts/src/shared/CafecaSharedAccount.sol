// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title CafecaSharedAccount（共同帳戶）
/// @notice M-of-N 共同帳戶：成員是 CAFECA 身分錢包或法人帳戶（合約帳戶），以 ERC-1271 驗證各自的 Passkey 簽章。
///         任何轉出、合約呼叫、成員與門檻變更都要達到門檻；`execute` 任何人都可以代送（CAFECA 代送錢包付手續費）。
///
///         - 不可升級；CAFECA 沒有任何權限（不能動用、凍結或修改）。
///         - 成員資格（實名 L2）只在 CAFECA 端檢查，合約不讀 IdentityRegistry：撤銷實名不會凍結共同帳戶。
///         - 快速通道：由帳戶自己（達門檻）登記某一筆「精確的呼叫」（to + calldata，不附 BOLT），之後任一位成員即可送出，
///           例如入金合約的 `setPaused(true)`。快速通道有自己的 nonce，不會讓排隊中的一般交易失效。
///         - 由 CafecaSharedAccountFactory 以 clone 建立（實作合約不可升級）；地址由（成員、門檻、salt）決定，
///           測試網換創世後以相同參數重建得到相同地址。
/// @dev 一般交易簽署內容（EIP-712，domain name "CafecaSharedAccount"、version "1"、verifyingContract＝本帳戶）：
///        SharedTx(address to,uint256 value,bytes data,uint256 nonce,uint256 deadline)
///      快速通道：
///        FastCall(address to,bytes data,uint256 nonce,uint256 deadline)
///      簽章依成員地址遞增排列（避免重複計算）。
contract CafecaSharedAccount is EIP712 {
    bytes32 public constant SHARED_TX_TYPEHASH =
        keccak256("SharedTx(address to,uint256 value,bytes data,uint256 nonce,uint256 deadline)");
    bytes32 public constant FAST_CALL_TYPEHASH = keccak256("FastCall(address to,bytes data,uint256 nonce,uint256 deadline)");

    /// @notice 成員數上限（避免執行時的 gas 失控）
    uint256 public constant MAX_OWNERS = 20;

    struct Sig {
        address signer;
        bytes signature;
    }

    bool private _initialized;
    address[] internal _owners;
    mapping(address => bool) public isOwner;
    uint256 public threshold;
    /// @notice 一般交易的序號
    uint256 public nonce;
    /// @notice 快速通道的序號（與一般交易分開）
    uint256 public fastNonce;
    /// @notice 已登記的快速通道：keccak256(abi.encode(to, keccak256(data)))
    mapping(bytes32 => bool) public isFastPath;

    event Initialized(address[] owners, uint256 threshold);
    event Executed(uint256 indexed nonce, address indexed to, uint256 value, bytes data);
    event FastExecuted(uint256 indexed fastNonce, address indexed to, bytes data, address indexed signer);
    event Received(address indexed from, uint256 amount);
    event OwnerAdded(address indexed owner);
    event OwnerRemoved(address indexed owner);
    event ThresholdChanged(uint256 threshold);
    event FastPathSet(bytes32 indexed id, address indexed to, bytes data, bool enabled);

    error AlreadyInitialized();
    error BadThreshold();
    error BadOwner();
    error TooManyOwners();
    error Expired();
    error NotEnoughSignatures();
    error SignerNotOwner(address signer);
    error SignersNotSorted();
    error BadSignature(address signer);
    error OnlySelf();
    error NotFastPath();
    error CallFailed(bytes reason);

    constructor() EIP712("CafecaSharedAccount", "1") {
        _initialized = true; // Info: (20261215 - Luphia) 實作合約本身不能被初始化
    }

    /// @notice 由工廠在建立 clone 的同一筆交易呼叫
    function initialize(address[] calldata owners_, uint256 threshold_) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        if (owners_.length > MAX_OWNERS) revert TooManyOwners();
        for (uint256 i; i < owners_.length; i++) _addOwner(owners_[i]);
        _setThreshold(threshold_);
        emit Initialized(owners_, threshold_);
    }

    /// @notice 收款不會失敗（入金合約以 call{value} 轉入）
    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert OnlySelf();
        _;
    }

    // Info: (20261215 - Luphia) ───────────────────────── 查詢 ─────────────────────────

    function owners() external view returns (address[] memory) {
        return _owners;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice 成員要簽的 EIP-712 digest（一般交易）
    function txHash(address to, uint256 value, bytes calldata data, uint256 nonce_, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(SHARED_TX_TYPEHASH, to, value, keccak256(data), nonce_, deadline)));
    }

    /// @notice 成員要簽的 EIP-712 digest（快速通道）
    function fastHash(address to, bytes calldata data, uint256 fastNonce_, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(FAST_CALL_TYPEHASH, to, keccak256(data), fastNonce_, deadline)));
    }

    function fastPathId(address to, bytes calldata data) public pure returns (bytes32) {
        return keccak256(abi.encode(to, keccak256(data)));
    }

    // Info: (20261215 - Luphia) ───────────────────────── 執行 ─────────────────────────

    /// @param sigs 至少 threshold 位成員的簽章，依成員地址遞增排列
    function execute(address to, uint256 value, bytes calldata data, uint256 deadline, Sig[] calldata sigs)
        external
        returns (bytes memory)
    {
        if (block.timestamp > deadline) revert Expired();
        if (sigs.length < threshold) revert NotEnoughSignatures();
        uint256 n = nonce;
        bytes32 digest = txHash(to, value, data, n, deadline);
        address last;
        for (uint256 i; i < sigs.length; i++) {
            address s = sigs[i].signer;
            if (s <= last) revert SignersNotSorted();
            if (!isOwner[s]) revert SignerNotOwner(s);
            if (!SignatureChecker.isValidSignatureNow(s, digest, sigs[i].signature)) revert BadSignature(s);
            last = s;
        }
        nonce = n + 1;
        emit Executed(n, to, value, data);
        return _call(to, value, data);
    }

    /// @notice 快速通道：已登記的精確呼叫，任一位成員簽署即可（不附 BOLT）
    function executeFast(address to, bytes calldata data, uint256 deadline, Sig calldata sig) external returns (bytes memory) {
        if (block.timestamp > deadline) revert Expired();
        if (!isFastPath[fastPathId(to, data)]) revert NotFastPath();
        if (!isOwner[sig.signer]) revert SignerNotOwner(sig.signer);
        uint256 n = fastNonce;
        if (!SignatureChecker.isValidSignatureNow(sig.signer, fastHash(to, data, n, deadline), sig.signature)) {
            revert BadSignature(sig.signer);
        }
        fastNonce = n + 1;
        emit FastExecuted(n, to, data, sig.signer);
        return _call(to, 0, data);
    }

    function _call(address to, uint256 value, bytes calldata data) internal returns (bytes memory) {
        (bool ok, bytes memory ret) = to.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
        return ret;
    }

    // Info: (20261215 - Luphia) ───────────────────────── 設定（只能經由 execute，達門檻） ─────────────────────────

    function addOwner(address o, uint256 newThreshold) external onlySelf {
        if (_owners.length >= MAX_OWNERS) revert TooManyOwners();
        _addOwner(o);
        _setThreshold(newThreshold);
    }

    function removeOwner(address o, uint256 newThreshold) external onlySelf {
        if (!isOwner[o]) revert BadOwner();
        isOwner[o] = false;
        for (uint256 i; i < _owners.length; i++) {
            if (_owners[i] == o) {
                _owners[i] = _owners[_owners.length - 1];
                _owners.pop();
                break;
            }
        }
        emit OwnerRemoved(o);
        _setThreshold(newThreshold);
    }

    /// @notice 換掉一位成員（例如成員改用另一個 CAFECA 身分），門檻不變
    function replaceOwner(address oldOwner, address newOwner) external onlySelf {
        if (!isOwner[oldOwner]) revert BadOwner();
        if (newOwner == address(0) || newOwner == address(this) || isOwner[newOwner]) revert BadOwner();
        for (uint256 i; i < _owners.length; i++) {
            if (_owners[i] == oldOwner) {
                _owners[i] = newOwner;
                break;
            }
        }
        isOwner[oldOwner] = false;
        isOwner[newOwner] = true;
        emit OwnerRemoved(oldOwner);
        emit OwnerAdded(newOwner);
    }

    function changeThreshold(uint256 t) external onlySelf {
        _setThreshold(t);
    }

    /// @notice 登記或取消快速通道；不能把帳戶自己當目標（成員、門檻與快速通道的變更永遠要達門檻）
    function setFastPath(address to, bytes calldata data, bool enabled) external onlySelf {
        if (to == address(this)) revert NotFastPath();
        bytes32 id = fastPathId(to, data);
        isFastPath[id] = enabled;
        emit FastPathSet(id, to, data, enabled);
    }

    function _addOwner(address o) internal {
        if (o == address(0) || o == address(this) || isOwner[o]) revert BadOwner();
        isOwner[o] = true;
        _owners.push(o);
        emit OwnerAdded(o);
    }

    function _setThreshold(uint256 t) internal {
        if (t == 0 || t > _owners.length) revert BadThreshold();
        threshold = t;
        emit ThresholdChanged(t);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {WebAuthnLib} from "../lib/WebAuthnLib.sol";

/// @notice Borg 協定（BorgChain 上的 precompile，0x…b046）中主人合約會用到的部分
interface IBorgProtocol {
    function accountOf(address account)
        external
        view
        returns (
            uint8 kind,
            uint8 status,
            uint64 ownerId,
            address owner,
            address controller,
            uint64 activatedEpoch,
            uint256 debt,
            uint256 floor,
            bytes32 anchorHead,
            uint64 anchorEvents
        );
    function fund(address drone) external payable;
    function transferFrom(address drone, address to, uint256 amount) external;
    function setLimits(address drone, uint256 perTx, uint256 daily) external;
    function publishDirective(uint8 kind, address drone, uint64 version, string calldata text) external;
    function revokeDirective(uint8 kind, address drone) external;
    function pause(address drone, uint64 epochs) external;
    function unpause(address drone) external;
}

/// @title CAFECA 的 Borg 主人合約（ADR-15）
/// @notice drone 的鏈上主人是這個合約（ERC-1271）。由會員的 Passkey 控制；CAFECA 伺服器持有的工作階段金鑰
/// 只能簽 drone 的 RPC 請求（`isValidSignature`），不能執行任何鏈上操作。
///
/// nanite 只在封閉範圍流動（不是一般錢包）：
/// - 任何人都可以轉入（Borg 平台或測試網的撥款）；
/// - 只能撥給「這個合約是鏈上主人」的 drone（`fund`），以控制者身分收回自己 drone 的 nanite 到這個合約
///   （`transferFrom(drone, this, amount)`），以及不帶金額的主人操作（花費上限、主人指令、暫停）；
/// - 不能呼叫 Borg 協定以外的地址、不能轉給任意地址、不能把 drone 改派給別人。
///
/// 簽章格式（`isValidSignature` 與 `execute`）：`abi.encode(uint8 kind, bytes data)`
/// - kind 1，Passkey：`data = abi.encode(bytes32 keyId, WebAuthnLib.Sig)`，challenge 為摘要本身；
/// - kind 2，工作階段金鑰：`data` 為摘要的 65 位元組 `r ‖ s ‖ v` 簽章（只限 `isValidSignature`）。
contract CafecaBorgOwner {
    bytes4 internal constant MAGIC = 0x1626ba7e;
    uint8 internal constant KIND_PASSKEY = 1;
    uint8 internal constant KIND_SESSION = 2;
    uint256 internal constant SECP256K1_N_DIV_2 = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    struct Passkey {
        bytes32 qx;
        bytes32 qy;
        bytes32 rpIdHash;
    }

    /// @notice Borg 協定（正式為 0x…b046；測試以建構子指定）
    IBorgProtocol public immutable protocol;

    mapping(bytes32 => Passkey) public passkeys;
    uint256 public passkeyCount;
    /// @notice 工作階段金鑰 → 到期時間（unix 秒）；0 = 沒有
    mapping(address => uint64) public sessionKeys;
    uint256 public nonce;

    event PasskeyAdded(bytes32 indexed keyId, bytes32 qx, bytes32 qy, bytes32 rpIdHash);
    event PasskeyRemoved(bytes32 indexed keyId);
    event SessionKeySet(address indexed key, uint64 expiry);
    event Executed(address indexed target, uint256 value, bytes4 selector, uint256 nonce);
    event Received(address indexed from, uint256 amount);

    error NotSelf();
    error BadSignature();
    error Expired();
    error LastPasskey();
    error NotAllowed();
    error NotOwnedDrone(address drone);
    error CallFailed(bytes reason);

    constructor(IBorgProtocol protocol_, bytes32 qx, bytes32 qy, bytes32 rpIdHash) {
        protocol = protocol_;
        _addPasskey(qx, qy, rpIdHash);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotSelf();
        _;
    }

    // Info: (20261210 - Luphia) ───────────────────────── 管理（只能經 execute 呼叫自己） ─────────────────────────

    function addPasskey(bytes32 qx, bytes32 qy, bytes32 rpIdHash) external onlySelf {
        _addPasskey(qx, qy, rpIdHash);
    }

    function removePasskey(bytes32 keyId) external onlySelf {
        if (passkeys[keyId].qx == 0 && passkeys[keyId].qy == 0) return;
        if (passkeyCount == 1) revert LastPasskey();
        delete passkeys[keyId];
        passkeyCount--;
        emit PasskeyRemoved(keyId);
    }

    /// @notice 設定或撤銷（expiry = 0）工作階段金鑰
    function setSessionKey(address key, uint64 expiry) external onlySelf {
        sessionKeys[key] = expiry;
        emit SessionKeySet(key, expiry);
    }

    function keyIdOf(bytes32 qx, bytes32 qy) public pure returns (bytes32) {
        return keccak256(abi.encode(qx, qy));
    }

    function _addPasskey(bytes32 qx, bytes32 qy, bytes32 rpIdHash) internal {
        bytes32 id = keyIdOf(qx, qy);
        if (passkeys[id].qx == 0 && passkeys[id].qy == 0) passkeyCount++;
        passkeys[id] = Passkey(qx, qy, rpIdHash);
        emit PasskeyAdded(id, qx, qy, rpIdHash);
    }

    // Info: (20261210 - Luphia) ───────────────────────── ERC-1271 ─────────────────────────

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        return _valid(hash, sig, true) ? MAGIC : bytes4(0xffffffff);
    }

    // Info: (20261210 - Luphia) ───────────────────────── 執行（Passkey 簽章、任何人代送） ─────────────────────────

    /// @notice Passkey 要簽的摘要
    function executeDigest(address target, uint256 value, bytes calldata data, uint256 n, uint64 deadline)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode("cafeca-borg-owner-execute", block.chainid, address(this), target, value, keccak256(data), n, deadline)
        );
    }

    /// @notice 執行一個允許的呼叫：管理自己（target = 這個合約，不帶金額）或 Borg 協定的主人操作
    function execute(address target, uint256 value, bytes calldata data, uint64 deadline, bytes calldata sig)
        external
        returns (bytes memory out)
    {
        if (block.timestamp > deadline) revert Expired();
        uint256 n = nonce;
        if (!_valid(executeDigest(target, value, data, n, deadline), sig, false)) revert BadSignature();
        _checkAllowed(target, value, data);
        nonce = n + 1;
        bool ok;
        (ok, out) = target.call{value: value}(data);
        if (!ok) revert CallFailed(out);
        emit Executed(target, value, bytes4(data), n);
    }

    /// @notice 這個呼叫是否被允許（UI 與代送前先檢查）
    function allowed(address target, uint256 value, bytes calldata data) external view returns (bool) {
        try this.checkAllowed(target, value, data) {
            return true;
        } catch {
            return false;
        }
    }

    function checkAllowed(address target, uint256 value, bytes calldata data) external view {
        _checkAllowed(target, value, data);
    }

    function _checkAllowed(address target, uint256 value, bytes calldata data) internal view {
        if (data.length < 4) revert NotAllowed();
        bytes4 sel = bytes4(data[:4]);
        if (target == address(this)) {
            if (value != 0) revert NotAllowed();
            if (sel == this.addPasskey.selector || sel == this.removePasskey.selector || sel == this.setSessionKey.selector) {
                return;
            }
            revert NotAllowed();
        }
        if (target != address(protocol)) revert NotAllowed();
        bytes calldata args = data[4:];
        if (sel == IBorgProtocol.fund.selector) {
            _requireOwned(abi.decode(args, (address)));
            return; // Info: (20261210 - Luphia) value 可以大於 0：撥給自己的 drone
        }
        if (value != 0) revert NotAllowed();
        if (sel == IBorgProtocol.transferFrom.selector) {
            (address drone, address to,) = abi.decode(args, (address, address, uint256));
            if (to != address(this)) revert NotAllowed(); // Info: (20261210 - Luphia) 只能收回到這個合約
            _requireOwned(drone);
            return;
        }
        if (
            sel == IBorgProtocol.setLimits.selector || sel == IBorgProtocol.pause.selector
                || sel == IBorgProtocol.unpause.selector
        ) {
            _requireOwned(abi.decode(args, (address)));
            return;
        }
        if (sel == IBorgProtocol.publishDirective.selector || sel == IBorgProtocol.revokeDirective.selector) {
            (, address drone) = abi.decode(args, (uint8, address));
            _requireOwned(drone);
            return;
        }
        revert NotAllowed();
    }

    function _requireOwned(address drone) internal view {
        (,,, address owner,,,,,,) = protocol.accountOf(drone);
        if (owner != address(this)) revert NotOwnedDrone(drone);
    }

    // Info: (20261210 - Luphia) ───────────────────────── 驗章 ─────────────────────────

    function _valid(bytes32 hash, bytes calldata sig, bool sessionOk) internal view returns (bool) {
        if (sig.length < 64) return false;
        (uint8 kind, bytes memory data) = abi.decode(sig, (uint8, bytes));
        if (kind == KIND_PASSKEY) {
            (bytes32 keyId, WebAuthnLib.Sig memory w) = abi.decode(data, (bytes32, WebAuthnLib.Sig));
            Passkey memory p = passkeys[keyId];
            if (p.qx == 0 && p.qy == 0) return false;
            return WebAuthnLib.verify(abi.encodePacked(hash), w, p.rpIdHash, p.qx, p.qy);
        }
        if (kind == KIND_SESSION && sessionOk) {
            address k = _recover(hash, data);
            uint64 exp = sessionKeys[k];
            return k != address(0) && exp != 0 && block.timestamp <= exp;
        }
        return false;
    }

    function _recover(bytes32 hash, bytes memory s65) internal pure returns (address) {
        if (s65.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(s65, 32))
            s := mload(add(s65, 64))
            v := byte(0, mload(add(s65, 96)))
        }
        if (v < 27) v += 27;
        if (uint256(s) > SECP256K1_N_DIV_2) return address(0);
        return ecrecover(hash, v, r, s);
    }
}

/// @title 主人合約的 CREATE2 工廠
/// @notice 地址只由（工廠、salt、Borg 協定、根 Passkey）決定。salt 由 CAFECA 以伺服器金鑰從 identityId 推導，
/// 所以同一位會員永遠得到同一個地址，鏈上卻無法反推回 CAFECA 身分。
contract CafecaBorgOwnerFactory {
    IBorgProtocol public immutable protocol;

    event OwnerDeployed(address indexed owner, bytes32 indexed salt);

    constructor(IBorgProtocol protocol_) {
        protocol = protocol_;
    }

    function deploy(bytes32 salt, bytes32 qx, bytes32 qy, bytes32 rpIdHash) external returns (address a) {
        a = predict(salt, qx, qy, rpIdHash);
        if (a.code.length > 0) return a;
        a = address(new CafecaBorgOwner{salt: salt}(protocol, qx, qy, rpIdHash));
        emit OwnerDeployed(a, salt);
    }

    function predict(bytes32 salt, bytes32 qx, bytes32 qy, bytes32 rpIdHash) public view returns (address) {
        bytes32 h = keccak256(
            abi.encodePacked(
                bytes1(0xff),
                address(this),
                salt,
                keccak256(abi.encodePacked(type(CafecaBorgOwner).creationCode, abi.encode(protocol, qx, qy, rpIdHash)))
            )
        );
        return address(uint160(uint256(h)));
    }
}

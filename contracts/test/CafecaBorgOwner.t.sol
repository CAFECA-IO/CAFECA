// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {WebAuthnLib} from "../src/lib/WebAuthnLib.sol";
import {CafecaBorgOwner, CafecaBorgOwnerFactory, IBorgProtocol} from "../src/borg/CafecaBorgOwner.sol";

/// @dev Borg 協定的最小模擬：主人登錄、撥款、控制者收回、主人操作
contract MockBorgProtocol {
    function credentialVersion() external pure returns (uint8) {
        return 2;
    }

    mapping(address => address) public ownerOf;
    mapping(address => uint256) public funded;
    mapping(address => uint256) public balance;
    mapping(address => uint256) public limit;

    function setOwner(address drone, address owner) external {
        ownerOf[drone] = owner;
    }

    function accountOf(address a)
        external
        view
        returns (uint8, uint8, uint64, address, address, uint64, uint256, uint256, bytes32, uint64)
    {
        return (1, 1, 1, ownerOf[a], ownerOf[a], 0, 0, 0, bytes32(0), 0);
    }

    function fund(address drone) external payable {
        funded[drone] += msg.value;
        balance[drone] += msg.value;
    }

    function transferFrom(address drone, address to, uint256 amount) external {
        require(msg.sender == ownerOf[drone], "not controller");
        balance[drone] -= amount;
        (bool ok,) = to.call{value: amount}("");
        require(ok, "send");
    }

    function setLimits(address drone, uint256 perTx, uint256) external {
        require(msg.sender == ownerOf[drone], "not owner");
        limit[drone] = perTx;
    }

    function publishDirective(uint8, address, uint64, string calldata) external {}
    function revokeDirective(uint8, address) external {}
    function pause(address, uint64) external {}
    function unpause(address) external {}
    function register(address, bytes32, bytes calldata, bytes calldata) external {}
    function reassignOwner(address, address, bytes32, bytes calldata) external {}
}

contract CafecaBorgOwnerTest is Test {
    bytes32 constant RP = keccak256("cafeca.io");
    uint256 constant PK = 0xA11CE;
    uint256 constant PK2 = 0xB0B;
    uint256 constant SESSION = 0x5E55;

    MockBorgProtocol proto;
    CafecaBorgOwnerFactory factory;
    CafecaBorgOwner owner;
    address myDrone = address(0xD1);
    address otherDrone = address(0xD2);
    bytes32 salt = keccak256("hmac(identityId)");

    function setUp() public {
        vm.warp(1_800_000_000);
        proto = new MockBorgProtocol();
        factory = new CafecaBorgOwnerFactory(IBorgProtocol(address(proto)));
        (bytes32 qx, bytes32 qy) = _pub(PK);
        address predicted = factory.predict(salt, qx, qy, RP);
        owner = CafecaBorgOwner(payable(factory.deploy(salt, qx, qy, RP)));
        assertEq(address(owner), predicted, "CREATE2 address");
        proto.setOwner(myDrone, address(owner));
        proto.setOwner(otherDrone, address(0xBEEF));
        vm.deal(address(this), 100 ether);
        (bool ok,) = address(owner).call{value: 10 ether}(""); // Info: (20261210 - Luphia) Borg 平台撥款轉入
        assertTrue(ok);
    }

    // Info: (20261210 - Luphia) ───────────────────────── 工廠 ─────────────────────────

    function test_DeployIsIdempotent() public {
        (bytes32 qx, bytes32 qy) = _pub(PK);
        assertEq(factory.deploy(salt, qx, qy, RP), address(owner));
        assertEq(owner.passkeyCount(), 1);
    }

    // Info: (20261210 - Luphia) ───────────────────────── ERC-1271 ─────────────────────────

    function test_PasskeySignsRpc() public view {
        bytes32 h = keccak256("borg_createTask");
        assertEq(owner.isValidSignature(h, _passkeySig(h, PK)), bytes4(0x1626ba7e));
        assertEq(owner.isValidSignature(h, _passkeySig(h, PK2)), bytes4(0xffffffff), "unknown passkey");
        assertEq(owner.isValidSignature(keccak256("other"), _passkeySig(h, PK)), bytes4(0xffffffff), "wrong digest");
    }

    function test_SessionKeySignsRpcUntilExpiryOrRevoked() public {
        bytes32 h = keccak256("borg_events");
        assertEq(owner.isValidSignature(h, _sessionSig(h)), bytes4(0xffffffff), "not set yet");
        _exec(address(owner), 0, abi.encodeCall(CafecaBorgOwner.setSessionKey, (vm.addr(SESSION), uint64(block.timestamp + 90 days))));
        assertEq(owner.isValidSignature(h, _sessionSig(h)), bytes4(0x1626ba7e));
        vm.warp(block.timestamp + 91 days);
        assertEq(owner.isValidSignature(h, _sessionSig(h)), bytes4(0xffffffff), "expired");
        vm.warp(block.timestamp - 91 days);
        _exec(address(owner), 0, abi.encodeCall(CafecaBorgOwner.setSessionKey, (vm.addr(SESSION), uint64(0))));
        assertEq(owner.isValidSignature(h, _sessionSig(h)), bytes4(0xffffffff), "revoked");
    }

    function test_SessionKeyCannotExecute() public {
        _exec(address(owner), 0, abi.encodeCall(CafecaBorgOwner.setSessionKey, (vm.addr(SESSION), uint64(block.timestamp + 1 days))));
        bytes memory data = abi.encodeCall(IBorgProtocol.fund, (myDrone));
        uint64 dl = uint64(block.timestamp + 600);
        bytes32 d = owner.executeDigest(address(proto), 1 ether, data, owner.nonce(), dl);
        vm.expectRevert(CafecaBorgOwner.BadSignature.selector);
        owner.execute(address(proto), 1 ether, data, dl, _sessionSig(d));
    }

    // Info: (20261210 - Luphia) ───────────────────────── 封閉流向 ─────────────────────────

    function test_FundOwnDrone() public {
        _exec(address(proto), 3 ether, abi.encodeCall(IBorgProtocol.fund, (myDrone)));
        assertEq(proto.funded(myDrone), 3 ether);
        assertEq(address(owner).balance, 7 ether);
    }

    function test_CannotFundSomeoneElsesDrone() public {
        _expectExecRevert(
            address(proto), 1 ether, abi.encodeCall(IBorgProtocol.fund, (otherDrone)),
            abi.encodeWithSelector(CafecaBorgOwner.NotOwnedDrone.selector, otherDrone)
        );
    }

    function test_ReclaimFromOwnDroneOnlyToSelf() public {
        _exec(address(proto), 3 ether, abi.encodeCall(IBorgProtocol.fund, (myDrone)));
        _exec(address(proto), 0, abi.encodeCall(IBorgProtocol.transferFrom, (myDrone, address(owner), 2 ether)));
        assertEq(address(owner).balance, 9 ether);
        _expectExecRevert(
            address(proto), 0, abi.encodeCall(IBorgProtocol.transferFrom, (myDrone, address(0xCAFE), 1 ether)),
            abi.encodeWithSelector(CafecaBorgOwner.NotAllowed.selector)
        );
    }

    function test_NoWithdrawalToAnyAddress() public {
        // Info: (20261210 - Luphia) 直接轉帳給外部地址
        _expectExecRevert(address(0xCAFE), 1 ether, hex"00000000", abi.encodeWithSelector(CafecaBorgOwner.NotAllowed.selector));
        // Info: (20261210 - Luphia) 協定的其他函式：改派主人、登記
        _expectExecRevert(
            address(proto), 0,
            abi.encodeCall(MockBorgProtocol.reassignOwner, (myDrone, address(0xCAFE), bytes32(0), bytes(""))),
            abi.encodeWithSelector(CafecaBorgOwner.NotAllowed.selector)
        );
        // Info: (20261210 - Luphia) 不帶金額的主人操作不能附帶 nanite
        _expectExecRevert(
            address(proto), 1 ether, abi.encodeCall(IBorgProtocol.setLimits, (myDrone, 1, 1)),
            abi.encodeWithSelector(CafecaBorgOwner.NotAllowed.selector)
        );
        // Info: (20261210 - Luphia) 管理自己不能附帶 nanite
        _expectExecRevert(
            address(owner), 1 ether, abi.encodeCall(CafecaBorgOwner.setSessionKey, (address(1), uint64(1))),
            abi.encodeWithSelector(CafecaBorgOwner.NotAllowed.selector)
        );
        assertEq(address(owner).balance, 10 ether);
    }

    function test_OwnerOperations() public {
        _exec(address(proto), 0, abi.encodeCall(IBorgProtocol.setLimits, (myDrone, 5 ether, 10 ether)));
        assertEq(proto.limit(myDrone), 5 ether);
        _exec(address(proto), 0, abi.encodeCall(IBorgProtocol.publishDirective, (uint8(1), myDrone, uint64(1), "no public Locutus")));
        _exec(address(proto), 0, abi.encodeCall(IBorgProtocol.pause, (myDrone, uint64(2))));
        _expectExecRevert(
            address(proto), 0, abi.encodeCall(IBorgProtocol.pause, (otherDrone, uint64(2))),
            abi.encodeWithSelector(CafecaBorgOwner.NotOwnedDrone.selector, otherDrone)
        );
    }

    function test_AllowedView() public view {
        assertTrue(owner.allowed(address(proto), 1, abi.encodeCall(IBorgProtocol.fund, (myDrone))));
        assertFalse(owner.allowed(address(proto), 1, abi.encodeCall(IBorgProtocol.fund, (otherDrone))));
        assertFalse(owner.allowed(address(0xCAFE), 1, hex"00000000"));
    }

    // Info: (20261210 - Luphia) ───────────────────────── 重放、期限、Passkey 管理 ─────────────────────────

    function test_ReplayAndDeadline() public {
        bytes memory data = abi.encodeCall(IBorgProtocol.fund, (myDrone));
        uint64 dl = uint64(block.timestamp + 600);
        bytes memory sig = _passkeySig(owner.executeDigest(address(proto), 1 ether, data, owner.nonce(), dl), PK);
        owner.execute(address(proto), 1 ether, data, dl, sig);
        vm.expectRevert(CafecaBorgOwner.BadSignature.selector);
        owner.execute(address(proto), 1 ether, data, dl, sig);

        uint64 past = uint64(block.timestamp - 1);
        bytes memory late = _passkeySig(owner.executeDigest(address(proto), 1 ether, data, owner.nonce(), past), PK);
        vm.expectRevert(CafecaBorgOwner.Expired.selector);
        owner.execute(address(proto), 1 ether, data, past, late);
    }

    function test_AddAndRemovePasskeys() public {
        (bytes32 qx2, bytes32 qy2) = _pub(PK2);
        _exec(address(owner), 0, abi.encodeCall(CafecaBorgOwner.addPasskey, (qx2, qy2, RP)));
        assertEq(owner.passkeyCount(), 2);
        bytes32 h = keccak256("x");
        assertEq(owner.isValidSignature(h, _passkeySig(h, PK2)), bytes4(0x1626ba7e));
        (bytes32 qx, bytes32 qy) = _pub(PK);
        _execWith(PK2, address(owner), 0, abi.encodeCall(CafecaBorgOwner.removePasskey, (owner.keyIdOf(qx, qy))));
        assertEq(owner.passkeyCount(), 1);
        assertEq(owner.isValidSignature(h, _passkeySig(h, PK)), bytes4(0xffffffff), "removed");
        _expectExecRevertWith(
            PK2, address(owner), 0, abi.encodeCall(CafecaBorgOwner.removePasskey, (owner.keyIdOf(qx2, qy2))),
            abi.encodeWithSelector(CafecaBorgOwner.CallFailed.selector, abi.encodeWithSelector(CafecaBorgOwner.LastPasskey.selector))
        );
    }

    function test_AdminOnlyThroughExecute() public {
        vm.expectRevert(CafecaBorgOwner.NotSelf.selector);
        owner.setSessionKey(address(this), type(uint64).max);
    }

    // Info: (20261210 - Luphia) ───────────────────────── helpers ─────────────────────────

    function _exec(address target, uint256 value, bytes memory data) internal {
        _execWith(PK, target, value, data);
    }

    function _execWith(uint256 pk, address target, uint256 value, bytes memory data) internal {
        uint64 dl = uint64(block.timestamp + 600);
        bytes32 d = owner.executeDigest(target, value, data, owner.nonce(), dl);
        owner.execute(target, value, data, dl, _passkeySig(d, pk));
    }

    function _expectExecRevert(address target, uint256 value, bytes memory data, bytes memory err) internal {
        _expectExecRevertWith(PK, target, value, data, err);
    }

    function _expectExecRevertWith(uint256 pk, address target, uint256 value, bytes memory data, bytes memory err) internal {
        uint64 dl = uint64(block.timestamp + 600);
        bytes32 d = owner.executeDigest(target, value, data, owner.nonce(), dl);
        bytes memory sig = _passkeySig(d, pk);
        vm.expectRevert(err);
        owner.execute(target, value, data, dl, sig);
    }

    function _pub(uint256 pk) internal pure returns (bytes32, bytes32) {
        (uint256 x, uint256 y) = vm.publicKeyP256(pk);
        return (bytes32(x), bytes32(y));
    }

    function _passkeySig(bytes32 challenge, uint256 pk) internal pure returns (bytes memory) {
        bytes memory authData = abi.encodePacked(RP, bytes1(0x05), uint32(1));
        string memory cd = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"https://cafeca.io","crossOrigin":false}'
        );
        bytes32 h = sha256(abi.encodePacked(authData, sha256(bytes(cd))));
        (bytes32 r, bytes32 s) = vm.signP256(pk, h);
        if (uint256(s) > WebAuthnLib.P256_N_DIV_2) {
            s = bytes32(0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551 - uint256(s));
        }
        (bytes32 qx, bytes32 qy) = _pub(pk);
        WebAuthnLib.Sig memory w = WebAuthnLib.Sig(authData, cd, 23, 1, r, s);
        return abi.encode(uint8(1), abi.encode(keccak256(abi.encode(qx, qy)), w));
    }

    function _sessionSig(bytes32 h) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SESSION, h);
        return abi.encode(uint8(2), abi.encodePacked(r, s, v));
    }
}

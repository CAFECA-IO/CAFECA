// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {Base} from "./Base.t.sol";
import {CafecaAccount} from "../src/account/CafecaAccount.sol";
import {IdentityAccountFactory} from "../src/factory/IdentityAccountFactory.sol";
import {KeyringValidator} from "../src/modules/KeyringValidator.sol";
import {KeyringValidator2} from "../src/modules/KeyringValidator2.sol";
import {RecoveryValidator} from "../src/modules/RecoveryValidator.sol";
import {Erc7739Lib, Erc7739Hasher} from "../src/lib/Erc7739Lib.sol";
import {WebAuthnLib} from "../src/lib/WebAuthnLib.sol";
import {IERC7579ModuleConfig, Execution, MODULE_TYPE_VALIDATOR} from "../src/interfaces/IERC7579.sol";

/// @dev ERC-7739（KeyringValidator2）與第一代身分遷移
contract Erc7739Test is Base {
    KeyringValidator2 internal keyring2;
    RecoveryValidator internal recovery2;
    IdentityAccountFactory internal factory3;

    bytes4 constant MAGIC = 0x1626ba7e;
    bytes32 constant APP_DOMAIN = keccak256("some dapp domain separator");
    address internal bob = makeAddr("bob");

    function setUp() public override {
        super.setUp();
        Erc7739Hasher hasher = new Erc7739Hasher();
        uint64 n = vm.getNonce(address(this));
        address recovery2Addr = vm.computeCreateAddress(address(this), n + 1);
        keyring2 = new KeyringValidator2(
            recovery2Addr, address(cm), address(cv), address(dd), address(att), gov, address(keyring), address(hasher)
        );
        recovery2 = new RecoveryValidator(address(keyring2), address(att));
        assertEq(address(recovery2), recovery2Addr);
        factory3 = new IdentityAccountFactory(
            address(impl), address(keyring2), address(recovery2), address(twdc),
            uint128(PER_TX), uint128(DAILY), uint128(NATIVE_PER_TX), uint128(NATIVE_DAILY)
        );
    }

    // Info: (20261211 - Luphia) ───────────────────────── 工具 ─────────────────────────

    function _newAccount(uint256 pk) internal returns (address acct) {
        (bytes32 qx, bytes32 qy) = _pub(pk);
        acct = factory3.createAccount(qx, qy, RP);
        vm.deal(acct, 10 ether);
        twdc.mint(acct, 1_000_000e6);
    }

    function _sig(bytes32 signed, uint256 pk, bytes32 appSep, bytes32 contents, string memory desc)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(
            address(0), // Info: (20261211 - Luphia) 佔位，下方替換為 validator
            abi.encode(KeyringValidator2.Sig7739(_keyId(pk), _webauthn(signed, pk, _dailyAuthData()), appSep, contents, desc))
        );
    }

    function _wrap(address validator, bytes memory s) internal pure returns (bytes memory out) {
        out = s;
        assembly {
            let p := add(out, 32)
            mstore(p, or(shl(96, validator), and(mload(p), 0x0000000000000000000000000000000000000000ffffffffffffffffffffffff)))
        }
    }

    function _personal(address acct, bytes32 hash, uint256 pk) internal view returns (bytes memory) {
        bytes32 signed = Erc7739Lib.personalHash(acct, hash);
        return _wrap(address(keyring2), _sig(signed, pk, bytes32(0), bytes32(0), ""));
    }

    function _typed(address acct, bytes32 contents, string memory desc, uint256 pk)
        internal
        view
        returns (bytes32 appHash, bytes memory sig)
    {
        appHash = keccak256(abi.encodePacked("\x19\x01", APP_DOMAIN, contents));
        (bytes32 signed,) = Erc7739Lib.typedHash(acct, appHash, APP_DOMAIN, contents, desc);
        require(signed != bytes32(0), "bad desc");
        sig = _wrap(address(keyring2), _sig(signed, pk, APP_DOMAIN, contents, desc));
    }

    function _check(address acct, bytes32 hash, bytes memory sig) internal view returns (bool) {
        return CafecaAccount(payable(acct)).isValidSignature(hash, sig) == MAGIC;
    }

    function _addDaily2(address acct, uint256 signer, uint256 newKey) internal {
        (bytes32 qx, bytes32 qy) = _pub(newKey);
        PackedUserOperation memory op =
            _op(acct, address(keyring2), _exec(address(keyring2), 0, abi.encodeCall(keyring2.addDailyKey, (qx, qy, RP))));
        _signDaily(op, signer);
        _handle(op);
    }

    // Info: (20261211 - Luphia) ───────────────────────── 新身分：ERC-1271 ─────────────────────────

    function test_BurnKeyIsOnCurveAndHashDerived() public view {
        assertTrue(P256.isValidPublicKey(keyring2.BURN_QX(), keyring2.BURN_QY()));
        assertEq(uint256(keyring2.BURN_QX()), uint256(keccak256("CAFECA KeyringValidator v1 burn key")));
        assertEq(uint256(keyring2.BURN_QY()) % 2, 0);
        assertEq(keyring2.BURN_KEY_ID(), keyring2.keyIdOf(keyring2.BURN_QX(), keyring2.BURN_QY()));
    }

    function test_PersonalSign_Valid() public {
        address a = _newAccount(PHONE);
        bytes32 h = keccak256("hello");
        assertTrue(_check(a, h, _personal(a, h, PHONE)));
        assertFalse(_check(a, keccak256("other"), _personal(a, h, PHONE)));
    }

    function test_RawSignatureRejected() public {
        address a = _newAccount(PHONE);
        bytes32 h = keccak256("hello");
        // Info: (20261211 - Luphia) 未經重雜湊、直接對 h 簽：無效
        bytes memory raw = _wrap(address(keyring2), _sig(h, PHONE, bytes32(0), bytes32(0), ""));
        assertFalse(_check(a, h, raw));
        // Info: (20261211 - Luphia) 第一代格式（abi.encode(SignatureData)）解不開
        bytes memory v1 = abi.encodePacked(
            address(keyring2), abi.encode(KeyringValidator.SignatureData(_keyId(PHONE), _webauthn(h, PHONE, _dailyAuthData())))
        );
        vm.expectRevert();
        this.checkExternal(a, h, v1);
    }

    function checkExternal(address a, bytes32 h, bytes memory s) external view returns (bool) {
        return _check(a, h, s);
    }

    function test_CrossAccountReplayRejected() public {
        address a = _newAccount(PHONE);
        address b = _newAccount(NEW_PHONE);
        _addDaily2(b, NEW_PHONE, PHONE); // Info: (20261211 - Luphia) 同一把 PHONE 也是 b 的裝置金鑰
        bytes32 h = keccak256("login nonce");
        bytes memory sigA = _personal(a, h, PHONE);
        assertTrue(_check(a, h, sigA));
        assertFalse(_check(b, h, sigA));
        assertTrue(_check(b, h, _personal(b, h, PHONE)));
    }

    function test_TypedDataSign_ImplicitAndExplicit() public {
        address a = _newAccount(PHONE);
        bytes32 contents = keccak256("mail struct hash");
        (bytes32 h, bytes memory s) = _typed(a, contents, "Mail(address to,string body)", PHONE);
        assertTrue(_check(a, h, s));
        (bytes32 h2, bytes memory s2) =
            _typed(a, contents, "Mail(Person to,string body)Person(address wallet)Mail", PHONE);
        assertTrue(_check(a, h2, s2));
        // Info: (20261211 - Luphia) 應用程式的 hash 與 contents 對不上
        assertFalse(_check(a, keccak256("x"), s));
    }

    function test_TypedDataSign_BadDescriptionRejected() public pure {
        (string memory t, string memory nm) = Erc7739Lib.parseDescription("mail(address to)");
        assertEq(bytes(nm).length, 0);
        (t, nm) = Erc7739Lib.parseDescription("Mail(address to)Ma il");
        assertEq(bytes(nm).length, 0);
        (t, nm) = Erc7739Lib.parseDescription("A(uint256 x)B");
        assertEq(bytes(nm).length, 0); // Info: (20261211 - Luphia) 明確模式：contentsType 必須以 contentsName( 開頭
        (t, nm) = Erc7739Lib.parseDescription("Mail(address to)");
        assertEq(nm, "Mail");
        assertEq(t, "Mail(address to)");
    }

    function test_DailyCannotSignPermit_CardCan() public {
        address a = _newAccount(PHONE);
        bytes32 contents = keccak256("permit struct hash");
        bytes32 appHash = keccak256(abi.encodePacked("\x19\x01", APP_DOMAIN, contents));
        string memory desc =
            "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)";
        (bytes32 signed,) = Erc7739Lib.typedHash(a, appHash, APP_DOMAIN, contents, desc);
        bytes memory s = _wrap(address(keyring2), _sig(signed, PHONE, APP_DOMAIN, contents, desc));
        assertFalse(_check(a, appHash, s));
        (, bool isPermit) = keyring2.hasher().signedHash(a, appHash, APP_DOMAIN, contents, desc);
        assertTrue(isPermit);
        // Info: (20261211 - Luphia) Permit2：PermitSingle 也擋
        string memory d2 = "PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)";
        (, isPermit) = keyring2.hasher().signedHash(a, appHash, APP_DOMAIN, contents, d2);
        assertTrue(isPermit);
        // Info: (20261211 - Luphia) 卡片可以
        _bindCard2(a);
        bytes memory c = _wrap(
            address(keyring2),
            abi.encodePacked(
                address(0),
                abi.encode(KeyringValidator2.Sig7739(_keyId(CARD), _webauthn(signed, CARD, _cardAuthData(bytes32(0))), APP_DOMAIN, contents, desc))
            )
        );
        assertTrue(_check(a, appHash, c));
    }

    function _bindCard2(address acct) internal {
        _kyc(acct);
        (bytes32 qx, bytes32 qy) = _pub(CARD);
        bytes32 serial = keccak256("card-0001");
        bytes memory sig = _ethSign(issuerPk, keyring2.cardAttestationDigest(acct, qx, qy, RP, serial, bytes32(0)));
        bytes memory data = abi.encodeCall(KeyringValidator2.addMasterKey, (qx, qy, RP, serial, bytes32(0), sig));
        PackedUserOperation memory op = _op(acct, address(keyring2), _exec(address(keyring2), 0, data));
        _signDaily(op, PHONE);
        _handle(op);
    }

    function test_NewIdentity_UserOpsAndLimits() public {
        address a = _newAccount(PHONE);
        PackedUserOperation memory op =
            _op(a, address(keyring2), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 1_000e6))));
        _signDaily(op, PHONE);
        _handle(op);
        assertEq(twdc.balanceOf(bob), 1_000e6);
        assertTrue(keyring2.legacySealed(a));
        // Info: (20261211 - Luphia) 第一代 keyring 沒有安裝在新身分上
        assertFalse(IERC7579ModuleConfig(a).isModuleInstalled(MODULE_TYPE_VALIDATOR, address(keyring), ""));
    }

    // Info: (20261211 - Luphia) ───────────────────────── 第一代身分遷移 ─────────────────────────

    function _schedule(address acct, bytes memory installCd) internal {
        uint8 action = uint8(KeyringValidator.Action.MODULE);
        PackedUserOperation memory op =
            _op(acct, address(keyring), _exec(address(keyring), 0, abi.encodeCall(keyring.schedule, (action, installCd))));
        _signDaily(op, PHONE);
        _handle(op);
    }

    function _migrateData() internal view returns (bytes memory) {
        address[] memory tokens = new address[](2);
        tokens[0] = address(twdc);
        tokens[1] = address(0);
        return abi.encode(tokens);
    }

    function _installBoth(address acct) internal {
        bytes memory instR = abi.encodeCall(IERC7579ModuleConfig.installModule, (MODULE_TYPE_VALIDATOR, address(recovery2), ""));
        bytes memory instK = abi.encodeCall(IERC7579ModuleConfig.installModule, (MODULE_TYPE_VALIDATOR, address(keyring2), _migrateData()));
        _schedule(acct, instR);
        _schedule(acct, instK);
        vm.warp(block.timestamp + 72 hours);
        PackedUserOperation memory op = _op(acct, address(keyring), instR);
        _signDaily(op, PHONE);
        _handle(op);
        op = _op(acct, address(keyring), instK);
        _signDaily(op, PHONE);
        _handle(op);
    }

    function _sealBatch(address acct, bytes32[] memory remove) internal view returns (PackedUserOperation memory op) {
        Execution[] memory ex = new Execution[](1 + remove.length);
        ex[0] = Execution(address(keyring), 0, abi.encodeCall(keyring.addDailyKey, (keyring2.BURN_QX(), keyring2.BURN_QY(), RP)));
        for (uint256 i = 0; i < remove.length; i++) {
            ex[i + 1] = Execution(address(keyring), 0, abi.encodeCall(keyring.removeKey, (remove[i])));
        }
        op = _op(acct, address(keyring2), _execBatch(ex));
    }

    function test_Migration_EndToEnd() public {
        address a = _deployAccount(); // Info: (20261211 - Luphia) 第一代身分（PHONE）
        PackedUserOperation memory op;
        // Info: (20261211 - Luphia) 第一代先加一台裝置
        (bytes32 qx, bytes32 qy) = _pub(NEW_PHONE);
        op = _op(a, address(keyring), _exec(address(keyring), 0, abi.encodeCall(keyring.addDailyKey, (qx, qy, RP))));
        _signDaily(op, PHONE);
        _handle(op);
        // Info: (20261211 - Luphia) 用掉一些當日額度（2 × 10,000）
        for (uint256 i = 0; i < 2; i++) {
            op = _op(a, address(keyring), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 10_000e6))));
            _signDaily(op, PHONE);
            _handle(op);
        }

        // Info: (20261211 - Luphia) 未排程不能安裝
        bytes memory instK = abi.encodeCall(IERC7579ModuleConfig.installModule, (MODULE_TYPE_VALIDATOR, address(keyring2), _migrateData()));
        op = _op(a, address(keyring), instK);
        _signDaily(op, PHONE);
        _handleExpectFail(op);

        _installBoth(a);
        assertEq(keyring2.keysOf(a).length, 2);
        (uint128 perTx, uint128 daily) = keyring2.limits(address(twdc), a);
        assertEq(perTx, PER_TX);
        assertEq(daily, DAILY);
        (uint128 used,) = keyring2.spent(address(twdc), a);
        assertEq(used, 20_000e6);
        assertFalse(keyring2.legacySealed(a));

        // Info: (20261211 - Luphia) 封存前，第二代只接受封存操作
        op = _op(a, address(keyring2), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 1e6))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        // Info: (20261211 - Luphia) 第一代只能加入封存金鑰
        op = _op(a, address(keyring2), _exec(address(keyring), 0, abi.encodeCall(keyring.addDailyKey, (qx, bytes32(uint256(qy) + 1), RP))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);

        // Info: (20261211 - Luphia) 封存：加入封存金鑰、移除兩把裝置金鑰
        bytes32[] memory rm = new bytes32[](2);
        rm[0] = _keyId(PHONE);
        rm[1] = _keyId(NEW_PHONE);
        op = _sealBatch(a, rm);
        _signDaily(op, NEW_PHONE);
        _handle(op);
        assertTrue(keyring2.legacySealed(a));
        bytes32[] memory left = keyring.keysOf(a);
        assertEq(left.length, 1);
        assertEq(left[0], keyring2.BURN_KEY_ID());

        // Info: (20261211 - Luphia) 第一代簽章路徑失效：UserOp 與 ERC-1271
        op = _op(a, address(keyring), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 1e6))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        bytes32 h = keccak256("anything");
        bytes memory v1sig = abi.encodePacked(
            address(keyring), abi.encode(KeyringValidator.SignatureData(_keyId(PHONE), _webauthn(h, PHONE, _dailyAuthData())))
        );
        assertFalse(_check(a, h, v1sig));
        // Info: (20261211 - Luphia) 第二代：ERC-7739 簽章有效，額度延續（單筆上限 10,000；當日用量已在上面確認複製，72 小時後視窗已重設）
        assertTrue(_check(a, h, _personal(a, h, PHONE)));
        op = _op(a, address(keyring2), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 9_000e6))));
        _signDaily(op, PHONE);
        _handle(op);
        op = _op(a, address(keyring2), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 10_001e6))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        assertEq(twdc.balanceOf(bob), 29_000e6);

        // Info: (20261211 - Luphia) 封存金鑰不能移除；第一代的其他操作一律拒絕
        op = _op(a, address(keyring2), _exec(address(keyring), 0, abi.encodeCall(keyring.removeKey, (keyring2.BURN_KEY_ID()))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        op = _op(a, address(keyring2), _exec(address(keyring), 0, abi.encodeCall(keyring.cancel, (bytes32(0)))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
    }

    function test_Migration_CardMustRemoveItselfFromLegacy() public {
        address a = _deployAccount();
        _bindCard(a); // Info: (20261211 - Luphia) 第一代綁卡（主金鑰模式：排程與安裝需卡片）
        bytes memory instR = abi.encodeCall(IERC7579ModuleConfig.installModule, (MODULE_TYPE_VALIDATOR, address(recovery2), ""));
        bytes memory instK = abi.encodeCall(IERC7579ModuleConfig.installModule, (MODULE_TYPE_VALIDATOR, address(keyring2), _migrateData()));
        uint8 action = uint8(KeyringValidator.Action.MODULE);
        Execution[] memory ex = new Execution[](2);
        ex[0] = Execution(address(keyring), 0, abi.encodeCall(keyring.schedule, (action, instR)));
        ex[1] = Execution(address(keyring), 0, abi.encodeCall(keyring.schedule, (action, instK)));
        PackedUserOperation memory op = _op(a, address(keyring), _execBatch(ex));
        _signCard(op);
        _handle(op);
        vm.warp(block.timestamp + 72 hours);
        op = _op(a, address(keyring), instR);
        _signCard(op);
        _handle(op);
        op = _op(a, address(keyring), instK);
        _signCard(op);
        _handle(op);
        assertEq(keyring2.masterCount(a), 1);

        // Info: (20261211 - Luphia) 封存裝置金鑰（卡片仍留在第一代）
        bytes32[] memory rm = new bytes32[](1);
        rm[0] = _keyId(PHONE);
        op = _sealBatch(a, rm);
        _signDaily(op, PHONE);
        _handle(op);
        assertTrue(keyring2.legacySealed(a));

        // Info: (20261211 - Luphia) 手機不能把卡片從第一代移除；卡片自己可以（螢幕確認）
        op = _op(a, address(keyring2), _exec(address(keyring), 0, abi.encodeCall(keyring.removeKey, (_keyId(CARD)))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        op = _op(a, address(keyring2), _exec(address(keyring), 0, abi.encodeCall(keyring.removeKey, (_keyId(CARD)))));
        (,,, bytes32 ctxd) = keyring2.previewAssessment(a, op.callData);
        _signWith(op, CARD, _cardAuthData(ctxd));
        _handle(op);
        assertEq(keyring.keysOf(a).length, 1);
    }

    function test_Migration_FreshAccountCannotUseMigrateFormat() public {
        // Info: (20261211 - Luphia) 沒有第一代的帳戶安裝時走新身分格式；遷移格式（address[]）解碼失敗
        address a = _newAccount(PHONE);
        assertEq(keyring2.keysOf(a).length, 1);
        vm.prank(makeAddr("random"));
        vm.expectRevert();
        keyring2.onInstall(_migrateData());
    }

    function test_Recovery2_RestoresIntoKeyring2() public {
        address a = _newAccount(PHONE);
        _kyc(a);
        address g = vm.addr(guardianPk);
        (,,, uint64 n) = recovery2.state(a);
        bytes memory auth = _ethSign(rootPk, recovery2.guardianDigest(a, g, n));
        PackedUserOperation memory op =
            _op(a, address(keyring2), _exec(address(recovery2), 0, abi.encodeCall(recovery2.setGuardian, (g, auth))));
        _signDaily(op, PHONE);
        _handle(op);

        (bytes32 qx, bytes32 qy) = _pub(NEW_PHONE);
        op = _op(a, address(recovery2), _exec(address(recovery2), 0, abi.encodeCall(recovery2.initiateRecovery, (qx, qy, RP, false))));
        _signOperator(op, guardianPk);
        _handle(op);
        vm.warp(block.timestamp + 48 hours + 1);
        op = _op(a, address(recovery2), _exec(address(recovery2), 0, abi.encodeCall(recovery2.executeRecovery, (a))));
        _handle(op);
        bytes32[] memory ks = keyring2.keysOf(a);
        assertEq(ks.length, 1);
        assertEq(ks[0], _keyId(NEW_PHONE));
    }

    function test_LegacyGuardianCanBeRevokedByAuthority() public {
        address a = _deployAccount();
        _kyc(a);
        _setGuardian(a);
        (,,, uint64 n) = recovery.state(a);
        recovery.rotateGuardian(a, address(0), _ethSign(rootPk, recovery.guardianDigest(a, address(0), n)));
        assertEq(recovery.guardianOf(a), address(0));
    }
}

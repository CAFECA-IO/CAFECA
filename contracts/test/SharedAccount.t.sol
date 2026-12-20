// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Base} from "./Base.t.sol";
import {KeyringValidator} from "../src/modules/KeyringValidator.sol";
import {KeyringValidator2} from "../src/modules/KeyringValidator2.sol";
import {RecoveryValidator} from "../src/modules/RecoveryValidator.sol";
import {MemberValidator} from "../src/modules/MemberValidator.sol";
import {IdentityAccountFactory} from "../src/factory/IdentityAccountFactory.sol";
import {EntityAccountFactory} from "../src/factory/EntityAccountFactory.sol";
import {Erc7739Hasher, Erc7739Lib} from "../src/lib/Erc7739Lib.sol";
import {CafecaSharedAccount} from "../src/shared/CafecaSharedAccount.sol";
import {CafecaSharedAccountFactory} from "../src/shared/CafecaSharedAccountFactory.sol";

/// @dev 入金合約的替身：管理者呼叫、兩段式移交、以 call{value} 轉入金庫
contract MockDeposit {
    address public admin;
    address public pendingAdmin;
    bool public paused;
    uint256 public minDeposit = 10e6;
    address payable public treasury;

    constructor(address admin_, address payable treasury_) {
        admin = admin_;
        treasury = treasury_;
    }

    modifier onlyAdmin() {
        require(msg.sender == admin, "not admin");
        _;
    }

    function setPaused(bool p) external onlyAdmin {
        paused = p;
    }

    function setMinDepositUsdMicro(uint256 v) external onlyAdmin {
        minDeposit = v;
    }

    function proposeAdmin(address a) external onlyAdmin {
        pendingAdmin = a;
    }

    function acceptAdmin() external {
        require(msg.sender == pendingAdmin, "not pending");
        admin = pendingAdmin;
        pendingAdmin = address(0);
    }

    function deposit() external payable {
        require(!paused, "paused");
        (bool ok,) = treasury.call{value: msg.value}("");
        require(ok, "treasury rejected");
    }
}

contract SharedAccountTest is Base {
    uint256 internal constant ALICE = 0xA1;
    uint256 internal constant BOB = 0xB2;
    uint256 internal constant CAROL = 0xC3;

    CafecaSharedAccountFactory internal sf;
    CafecaSharedAccount internal shared;
    MockDeposit internal dep;
    address internal alice;
    address internal bob;
    address internal carol;
    address internal payee = makeAddr("payee");
    uint256 internal deadline;

    string internal constant SHARED_TX_DESC = "SharedTx(address to,uint256 value,bytes data,uint256 nonce,uint256 deadline)";

    function setUp() public override {
        super.setUp();
        sf = new CafecaSharedAccountFactory(address(new CafecaSharedAccount()));
        alice = _identity(ALICE);
        bob = _identity(BOB);
        carol = _identity(CAROL);
        shared = CafecaSharedAccount(payable(sf.create(_sorted(alice, bob, carol), 2, keccak256("aihub"))));
        vm.deal(address(shared), 100 ether);
        dep = new MockDeposit(address(shared), payable(address(shared)));
        deadline = block.timestamp + 7 days;
    }

    // Info: (20261215 - Luphia) ───────────────────────── helpers ─────────────────────────

    function _identity(uint256 pk) internal returns (address acct) {
        (bytes32 qx, bytes32 qy) = _pub(pk);
        acct = factory.createAccount(qx, qy, RP);
        vm.deal(acct, 1 ether); // Info: (20261215 - Luphia) UserOp 的預付手續費
    }

    function _sorted(address a, address b, address c) internal pure returns (address[] memory o) {
        o = new address[](3);
        o[0] = a;
        o[1] = b;
        o[2] = c;
        for (uint256 i; i < 3; i++) {
            for (uint256 j = i + 1; j < 3; j++) {
                if (o[j] < o[i]) (o[i], o[j]) = (o[j], o[i]);
            }
        }
    }

    /// @dev 第一代身分錢包（KeyringValidator）的 ERC-1271 簽章
    function _sig1271(uint256 pk, bytes32 digest) internal view returns (bytes memory) {
        return abi.encodePacked(
            address(keyring), abi.encode(KeyringValidator.SignatureData(_keyId(pk), _webauthn(digest, pk, _dailyAuthData())))
        );
    }

    function _pkOf(address who) internal view returns (uint256) {
        if (who == alice) return ALICE;
        if (who == bob) return BOB;
        return CAROL;
    }

    /// @dev 兩位成員的簽章（依地址排序）
    function _sigs2(address x, address y, bytes32 digest) internal view returns (CafecaSharedAccount.Sig[] memory s) {
        (address a, address b) = x < y ? (x, y) : (y, x);
        s = new CafecaSharedAccount.Sig[](2);
        s[0] = CafecaSharedAccount.Sig(a, _sig1271(_pkOf(a), digest));
        s[1] = CafecaSharedAccount.Sig(b, _sig1271(_pkOf(b), digest));
    }

    function _exec2(address to, uint256 value, bytes memory data) internal returns (bytes memory) {
        bytes32 d = shared.txHash(to, value, data, shared.nonce(), deadline);
        return shared.execute(to, value, data, deadline, _sigs2(alice, bob, d));
    }

    // Info: (20261215 - Luphia) ───────────────────────── 建立 ─────────────────────────

    function test_Create_DeterministicAndIdempotent() public {
        address[] memory o = _sorted(alice, bob, carol);
        assertEq(sf.getAddress(o, 2, keccak256("aihub")), address(shared));
        assertEq(sf.create(o, 2, keccak256("aihub")), address(shared)); // Info: (20261215 - Luphia) 已存在：直接回傳
        assertEq(shared.threshold(), 2);
        assertEq(shared.owners().length, 3);
        assertTrue(shared.isOwner(alice) && shared.isOwner(bob) && shared.isOwner(carol));
        // Info: (20261215 - Luphia) 參數不同 → 地址不同（初始化參數綁在 salt）
        assertTrue(sf.getAddress(o, 3, keccak256("aihub")) != address(shared));
    }

    function test_Create_CannotReinitialize() public {
        address[] memory o = new address[](1);
        o[0] = address(this);
        vm.expectRevert(CafecaSharedAccount.AlreadyInitialized.selector);
        shared.initialize(o, 1);
        CafecaSharedAccount impl_ = CafecaSharedAccount(payable(sf.implementation()));
        vm.expectRevert(CafecaSharedAccount.AlreadyInitialized.selector);
        impl_.initialize(o, 1);
    }

    function test_Create_RejectsBadParams() public {
        address[] memory o = _sorted(alice, bob, carol);
        vm.expectRevert(CafecaSharedAccount.BadThreshold.selector);
        sf.create(o, 4, keccak256("x"));
        vm.expectRevert(CafecaSharedAccount.BadThreshold.selector);
        sf.create(o, 0, keccak256("y"));
        address[] memory dup = new address[](2);
        dup[0] = alice;
        dup[1] = alice;
        vm.expectRevert(CafecaSharedAccount.BadOwner.selector);
        sf.create(dup, 1, keccak256("z"));
    }

    // Info: (20261215 - Luphia) ───────────────────────── 收款（T-2） ─────────────────────────

    function test_Receive_FromDepositContractNeverReverts() public {
        address payer = makeAddr("payer");
        vm.deal(payer, 5 ether);
        uint256 before = address(shared).balance;
        vm.prank(payer);
        dep.deposit{value: 1 ether}();
        assertEq(address(shared).balance, before + 1 ether);
    }

    function test_Receive_GasCost() public {
        address payer = makeAddr("payer");
        vm.deal(payer, 1 ether);
        vm.prank(payer);
        uint256 g = gasleft();
        (bool ok,) = address(shared).call{value: 0.1 ether}("");
        uint256 used = g - gasleft();
        assertTrue(ok);
        // Info: (20261215 - Luphia) 含 CALL 附帶金額的固定成本（9,000）與冷帳戶存取；receive 本身只發一個事件
        emit log_named_uint("receive gas (incl. call overhead)", used);
        assertLt(used, 20_000);
    }

    // Info: (20261215 - Luphia) ───────────────────────── 一般交易（T-3、A-1） ─────────────────────────

    function test_Execute_TwoOfThreeTransfersBolt() public {
        _exec2(payee, 3 ether, "");
        assertEq(payee.balance, 3 ether);
        assertEq(shared.nonce(), 1);
    }

    function test_Execute_CallsContractAsAccount() public {
        _exec2(address(dep), 0, abi.encodeCall(MockDeposit.setMinDepositUsdMicro, (5e6)));
        assertEq(dep.minDeposit(), 5e6);
    }

    function test_Execute_AcceptsAdminHandover() public {
        MockDeposit other = new MockDeposit(address(this), payable(address(shared)));
        other.proposeAdmin(address(shared));
        _exec2(address(other), 0, abi.encodeCall(MockDeposit.acceptAdmin, ()));
        assertEq(other.admin(), address(shared));
    }

    function test_Execute_OneSignatureNotEnough() public {
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](1);
        s[0] = CafecaSharedAccount.Sig(alice, _sig1271(ALICE, d));
        vm.expectRevert(CafecaSharedAccount.NotEnoughSignatures.selector);
        shared.execute(payee, 1 ether, "", deadline, s);
    }

    function test_Execute_DuplicateOrUnsortedRejected() public {
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](2);
        s[0] = CafecaSharedAccount.Sig(alice, _sig1271(ALICE, d));
        s[1] = CafecaSharedAccount.Sig(alice, _sig1271(ALICE, d));
        vm.expectRevert(CafecaSharedAccount.SignersNotSorted.selector);
        shared.execute(payee, 1 ether, "", deadline, s);

        s = _sigs2(alice, bob, d);
        (s[0], s[1]) = (s[1], s[0]);
        vm.expectRevert(CafecaSharedAccount.SignersNotSorted.selector);
        shared.execute(payee, 1 ether, "", deadline, s);
    }

    function test_Execute_NonOwnerRejected() public {
        address mallory = _identity(ATTACKER);
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        (address a, address b) = alice < mallory ? (alice, mallory) : (mallory, alice);
        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](2);
        s[0] = CafecaSharedAccount.Sig(a, _sig1271(a == alice ? ALICE : ATTACKER, d));
        s[1] = CafecaSharedAccount.Sig(b, _sig1271(b == alice ? ALICE : ATTACKER, d));
        vm.expectRevert(abi.encodeWithSelector(CafecaSharedAccount.SignerNotOwner.selector, mallory));
        shared.execute(payee, 1 ether, "", deadline, s);
    }

    function test_Execute_WrongKeyRejected() public {
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        // Info: (20261215 - Luphia) 把 bob 的簽章換成攻擊者的 passkey（同一個身分錢包、不是它的金鑰）
        uint256 i = s[0].signer == bob ? 0 : 1;
        s[i].signature = _sig1271(ATTACKER, d);
        vm.expectRevert(abi.encodeWithSelector(CafecaSharedAccount.BadSignature.selector, bob));
        shared.execute(payee, 1 ether, "", deadline, s);
    }

    function test_Execute_TamperedParamsRejected() public {
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        vm.expectRevert(); // Info: (20261215 - Luphia) 金額被改：簽章對不上
        shared.execute(payee, 2 ether, "", deadline, s);
    }

    function test_Execute_ReplayAndExpiryRejected() public {
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        shared.execute(payee, 1 ether, "", deadline, s);
        vm.expectRevert(); // Info: (20261215 - Luphia) nonce 已前進
        shared.execute(payee, 1 ether, "", deadline, s);

        uint256 dl = block.timestamp + 1 hours;
        d = shared.txHash(payee, 1 ether, "", 1, dl);
        s = _sigs2(alice, bob, d);
        vm.warp(dl + 1);
        vm.expectRevert(CafecaSharedAccount.Expired.selector);
        shared.execute(payee, 1 ether, "", dl, s);
    }

    function test_Execute_SignatureBoundToAccount() public {
        // Info: (20261215 - Luphia) 同樣成員、不同 salt 的另一個共同帳戶：簽章不能互用（EIP-712 domain 綁定帳戶地址）
        CafecaSharedAccount other = CafecaSharedAccount(payable(sf.create(_sorted(alice, bob, carol), 2, keccak256("other"))));
        vm.deal(address(other), 10 ether);
        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        vm.expectRevert();
        other.execute(payee, 1 ether, "", deadline, s);
    }

    function test_Execute_FailedCallReverts() public {
        bytes32 d = shared.txHash(address(dep), 0, abi.encodeCall(MockDeposit.acceptAdmin, ()), 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        vm.expectRevert();
        shared.execute(address(dep), 0, abi.encodeCall(MockDeposit.acceptAdmin, ()), deadline, s);
        assertEq(shared.nonce(), 0); // Info: (20261215 - Luphia) 失敗不消耗 nonce
    }

    // Info: (20261215 - Luphia) ───────────────────────── 成員與門檻（T-4） ─────────────────────────

    function test_Owners_OnlyViaThreshold() public {
        address dave = _identity(NEW_PHONE);
        vm.expectRevert(CafecaSharedAccount.OnlySelf.selector);
        shared.addOwner(dave, 2);

        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.addOwner, (dave, 3)));
        assertTrue(shared.isOwner(dave));
        assertEq(shared.threshold(), 3);
        assertEq(shared.owners().length, 4);
    }

    function test_Owners_RemoveAndReplace() public {
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.removeOwner, (carol, 2)));
        assertFalse(shared.isOwner(carol));
        assertEq(shared.owners().length, 2);

        address dave = _identity(NEW_PHONE);
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.replaceOwner, (bob, dave)));
        assertFalse(shared.isOwner(bob));
        assertTrue(shared.isOwner(dave));
        assertEq(shared.threshold(), 2);
    }

    function test_Owners_ThresholdCannotExceedOwners() public {
        bytes memory cd = abi.encodeCall(CafecaSharedAccount.changeThreshold, (4));
        bytes32 d = shared.txHash(address(shared), 0, cd, 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        vm.expectRevert();
        shared.execute(address(shared), 0, cd, deadline, s);
    }

    // Info: (20261215 - Luphia) ───────────────────────── 快速通道（A-5） ─────────────────────────

    function _fastSig(address who, bytes memory data, uint256 dl) internal view returns (CafecaSharedAccount.Sig memory) {
        return CafecaSharedAccount.Sig(who, _sig1271(_pkOf(who), shared.fastHash(address(dep), data, shared.fastNonce(), dl)));
    }

    function test_FastPath_OneMemberCanPause() public {
        bytes memory pause = abi.encodeCall(MockDeposit.setPaused, (true));
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.setFastPath, (address(dep), pause, true)));
        assertTrue(shared.isFastPath(shared.fastPathId(address(dep), pause)));

        shared.executeFast(address(dep), pause, deadline, _fastSig(carol, pause, deadline));
        assertTrue(dep.paused());
        assertEq(shared.fastNonce(), 1);
        assertEq(shared.nonce(), 1); // Info: (20261215 - Luphia) 一般交易的 nonce 不受影響
    }

    function test_FastPath_UnpauseStillNeedsThreshold() public {
        bytes memory pause = abi.encodeCall(MockDeposit.setPaused, (true));
        bytes memory unpause = abi.encodeCall(MockDeposit.setPaused, (false));
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.setFastPath, (address(dep), pause, true)));
        CafecaSharedAccount.Sig memory sg = _fastSig(carol, unpause, deadline);
        vm.expectRevert(CafecaSharedAccount.NotFastPath.selector);
        shared.executeFast(address(dep), unpause, deadline, sg);
    }

    function test_FastPath_ReplayExpiryAndNonOwner() public {
        bytes memory pause = abi.encodeCall(MockDeposit.setPaused, (true));
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.setFastPath, (address(dep), pause, true)));
        CafecaSharedAccount.Sig memory s = _fastSig(alice, pause, deadline);
        shared.executeFast(address(dep), pause, deadline, s);
        vm.expectRevert(); // Info: (20261215 - Luphia) fastNonce 已前進
        shared.executeFast(address(dep), pause, deadline, s);

        address mallory = _identity(ATTACKER);
        CafecaSharedAccount.Sig memory m = CafecaSharedAccount.Sig(
            mallory, _sig1271(ATTACKER, shared.fastHash(address(dep), pause, shared.fastNonce(), deadline))
        );
        vm.expectRevert(abi.encodeWithSelector(CafecaSharedAccount.SignerNotOwner.selector, mallory));
        shared.executeFast(address(dep), pause, deadline, m);

        vm.warp(deadline + 1);
        CafecaSharedAccount.Sig memory late = _fastSig(alice, pause, deadline);
        vm.expectRevert(CafecaSharedAccount.Expired.selector);
        shared.executeFast(address(dep), pause, deadline, late);
    }

    function test_FastPath_CannotTargetSelfOrBeSetDirectly() public {
        bytes memory cd = abi.encodeCall(CafecaSharedAccount.setFastPath, (address(shared), abi.encodeCall(CafecaSharedAccount.changeThreshold, (1)), true));
        bytes32 d = shared.txHash(address(shared), 0, cd, 0, deadline);
        CafecaSharedAccount.Sig[] memory s = _sigs2(alice, bob, d);
        vm.expectRevert();
        shared.execute(address(shared), 0, cd, deadline, s);

        vm.expectRevert(CafecaSharedAccount.OnlySelf.selector);
        shared.setFastPath(address(dep), abi.encodeCall(MockDeposit.setPaused, (true)), true);
    }

    function test_FastPath_CanBeDisabled() public {
        bytes memory pause = abi.encodeCall(MockDeposit.setPaused, (true));
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.setFastPath, (address(dep), pause, true)));
        _exec2(address(shared), 0, abi.encodeCall(CafecaSharedAccount.setFastPath, (address(dep), pause, false)));
        CafecaSharedAccount.Sig memory sg = _fastSig(alice, pause, deadline);
        vm.expectRevert(CafecaSharedAccount.NotFastPath.selector);
        shared.executeFast(address(dep), pause, deadline, sg);
    }

    // Info: (20261215 - Luphia) ───────────────────────── 成員換裝置（T-1、T-5） ─────────────────────────

    function test_MemberNewDevice_StillSameMember() public {
        // Info: (20261215 - Luphia) alice 新增一台裝置（新 passkey）：身分錢包地址不變，新裝置的簽章照樣有效
        (bytes32 qx, bytes32 qy) = _pub(NEW_PHONE);
        PackedUserOperation memory op =
            _op(alice, address(keyring), _exec(address(keyring), 0, abi.encodeCall(keyring.addDailyKey, (qx, qy, RP))));
        _signDaily(op, ALICE);
        _handle(op);

        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        (address a, address b) = alice < bob ? (alice, bob) : (bob, alice);
        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](2);
        s[0] = CafecaSharedAccount.Sig(a, _sig1271(a == alice ? NEW_PHONE : BOB, d));
        s[1] = CafecaSharedAccount.Sig(b, _sig1271(b == alice ? NEW_PHONE : BOB, d));
        shared.execute(payee, 1 ether, "", deadline, s);
        assertEq(payee.balance, 1 ether);
    }

    function test_MemberRemovedKey_NoLongerSigns() public {
        // Info: (20261215 - Luphia) alice 加入新裝置後移除舊裝置：舊 passkey 的簽章失效
        (bytes32 qx, bytes32 qy) = _pub(NEW_PHONE);
        PackedUserOperation memory op =
            _op(alice, address(keyring), _exec(address(keyring), 0, abi.encodeCall(keyring.addDailyKey, (qx, qy, RP))));
        _signDaily(op, ALICE);
        _handle(op);
        op = _op(alice, address(keyring), _exec(address(keyring), 0, abi.encodeCall(keyring.removeKey, (_keyId(ALICE)))));
        _signDaily(op, NEW_PHONE);
        _handle(op);

        bytes32 d = shared.txHash(payee, 1 ether, "", 0, deadline);
        CafecaSharedAccount.Sig[] memory sg = _sigs2(alice, bob, d);
        vm.expectRevert(abi.encodeWithSelector(CafecaSharedAccount.BadSignature.selector, alice));
        shared.execute(payee, 1 ether, "", deadline, sg);
    }

    // Info: (20261215 - Luphia) ───────────────────────── 其他種類的成員 ─────────────────────────

    function test_Erc7739IdentityMember() public {
        // Info: (20261215 - Luphia) 第三版身分（KeyringValidator2，ERC-7739 TypedDataSign）也能當成員
        Erc7739Hasher hasher = new Erc7739Hasher();
        uint64 n = vm.getNonce(address(this));
        address recovery2Addr = vm.computeCreateAddress(address(this), n + 1);
        KeyringValidator2 keyring2 = new KeyringValidator2(
            recovery2Addr, address(cm), address(cv), address(dd), address(att), gov, address(keyring), address(hasher)
        );
        RecoveryValidator recovery2 = new RecoveryValidator(address(keyring2), address(att));
        IdentityAccountFactory factory3 = new IdentityAccountFactory(
            address(impl), address(keyring2), address(recovery2), address(0), uint128(NATIVE_PER_TX), uint128(NATIVE_DAILY), 0, 0
        );
        (bytes32 qx, bytes32 qy) = _pub(NEW_PHONE);
        address dave = factory3.createAccount(qx, qy, RP);

        CafecaSharedAccount s2 = CafecaSharedAccount(payable(sf.create(_sorted(alice, dave, carol), 2, keccak256("v3"))));
        vm.deal(address(s2), 5 ether);

        bytes32 contents = keccak256(abi.encode(s2.SHARED_TX_TYPEHASH(), payee, uint256(1 ether), keccak256(""), uint256(0), deadline));
        bytes32 digest = s2.txHash(payee, 1 ether, "", 0, deadline);
        assertEq(digest, keccak256(abi.encodePacked("\x19\x01", s2.domainSeparator(), contents)));
        (bytes32 signed,) = Erc7739Lib.typedHash(dave, digest, s2.domainSeparator(), contents, SHARED_TX_DESC);
        bytes memory daveSig = abi.encodePacked(
            address(keyring2),
            abi.encode(
                KeyringValidator2.Sig7739(
                    _keyId(NEW_PHONE), _webauthn(signed, NEW_PHONE, _dailyAuthData()), s2.domainSeparator(), contents, SHARED_TX_DESC
                )
            )
        );

        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](2);
        (address a, address b) = alice < dave ? (alice, dave) : (dave, alice);
        s[0] = CafecaSharedAccount.Sig(a, a == alice ? _sig1271(ALICE, digest) : daveSig);
        s[1] = CafecaSharedAccount.Sig(b, b == alice ? _sig1271(ALICE, digest) : daveSig);
        s2.execute(payee, 1 ether, "", deadline, s);
        assertEq(payee.balance, 1 ether);
    }

    function test_EntityAccountMember() public {
        // Info: (20261215 - Luphia) 法人帳戶（MemberValidator）當成員：由法人的成員代簽
        MemberValidator mv = new MemberValidator(address(att), gov);
        EntityAccountFactory ef =
            new EntityAccountFactory(address(impl), address(mv), address(0), uint128(NATIVE_PER_TX), uint128(NATIVE_DAILY), 0, 0);
        _kyc(alice);
        vm.prank(alice);
        address company = ef.createEntity(keccak256("acme"));

        CafecaSharedAccount s2 = CafecaSharedAccount(payable(sf.create(_sorted(company, bob, carol), 2, keccak256("co"))));
        vm.deal(address(s2), 5 ether);
        bytes32 digest = s2.txHash(payee, 1 ether, "", 0, deadline);
        bytes memory coSig =
            abi.encodePacked(address(mv), abi.encode(MemberValidator.MemberSig(alice, _sig1271(ALICE, mv.entityHash(company, digest)))));

        CafecaSharedAccount.Sig[] memory s = new CafecaSharedAccount.Sig[](2);
        (address a, address b) = company < bob ? (company, bob) : (bob, company);
        s[0] = CafecaSharedAccount.Sig(a, a == company ? coSig : _sig1271(BOB, digest));
        s[1] = CafecaSharedAccount.Sig(b, b == company ? coSig : _sig1271(BOB, digest));
        s2.execute(payee, 1 ether, "", deadline, s);
        assertEq(payee.balance, 1 ether);
    }
}

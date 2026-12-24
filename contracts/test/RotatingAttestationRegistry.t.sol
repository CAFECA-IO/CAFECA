// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {CafecaMultisig} from "../src/governance/CafecaMultisig.sol";
import {IdentityRegistry} from "../src/registry/IdentityRegistry.sol";
import {RotatingAttestationRegistry as Registry} from "../src/registry/RotatingAttestationRegistry.sol";

contract RotatingAttestationRegistryTest is Test {
    Registry private reg;
    IdentityRegistry private identities;
    address private gov = makeAddr("before");
    address private receiver = makeAddr("after");
    address private user = makeAddr("holder");
    address[3] private old;
    address[3] private fresh;
    uint48 private expiry;
    bytes32 private constant ROOT = keccak256("original claims");

    function setUp() public {
        vm.warp(1_800_000_000);
        expiry = uint48(block.timestamp + 365 days);
        old = [vm.addr(100), vm.addr(101), vm.addr(102)];
        fresh = [vm.addr(200), vm.addr(201), vm.addr(202)];
        reg = new Registry(gov, old, IdentityRegistry.SignerClass.PRODUCTION);
        identities = reg.identityRegistry();
    }

    function _sign(uint256 pk, bytes32 hash) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, hash);
        return abi.encodePacked(r, s, v);
    }

    function _sig(uint256 pk, uint64 nonce) private view returns (bytes memory) {
        return _sign(pk, identities.attestDigest(user, 0, 2, expiry, ROOT, "TW", nonce));
    }

    function _issue(uint64 nonce, bytes memory sig) private {
        identities.attest(user, 0, 2, expiry, ROOT, "TW", nonce, sig);
    }

    function _propose() private {
        vm.prank(gov);
        reg.nominate(receiver, fresh, uint48(block.timestamp + 1 days));
    }

    function _accept() private {
        uint64 id = reg.proposalId();
        vm.prank(receiver);
        reg.accept(id, fresh);
    }

    function test_acceptRotatesAllAuthoritiesKeepsOriginalProofAndExpiry() public {
        _issue(1, _sig(100, 1));
        bytes memory late = _sig(100, 2);
        _propose();
        assertEq(reg.governance(), gov);
        assertFalse(reg.isKycSigner(fresh[0]));
        _accept();
        assertEq(reg.governance(), receiver);
        assertEq(reg.epoch(), 2);
        assertFalse(reg.isKycSigner(old[0]));
        assertFalse(reg.isCardIssuer(old[1]));
        assertFalse(reg.isGuardianAuthority(old[2]));
        assertTrue(reg.isKycSigner(fresh[0]));
        assertTrue(reg.isCardIssuer(fresh[1]));
        assertTrue(reg.isGuardianAuthority(fresh[2]));
        vm.expectRevert(IdentityRegistry.InvalidSigner.selector);
        _issue(2, late);
        assertEq(identities.productionLevelOf(user), 2);
        assertEq(identities.nonceOf(user), 1);
        assertFalse(identities.isKycSigner(old[0]));
        assertTrue(identities.isKycSigner(fresh[0]));
        assertEq(reg.levelOf(user), 2);
        (, uint48 until, bytes32 root, address signer) = reg.attestations(user);
        assertEq(until, expiry);
        assertEq(root, ROOT);
        assertEq(signer, old[0]);
        vm.warp(expiry);
        assertEq(reg.levelOf(user), 0);
    }

    function test_retiredAddressesCannotRegainAccessEvenAsDifferentRoles() public {
        _propose();
        _accept();
        vm.prank(gov);
        vm.expectRevert(Registry.Unauthorized.selector);
        reg.rotate(Registry.Role.Kyc, fresh[0], vm.addr(333));
        vm.startPrank(receiver);
        vm.expectRevert(Registry.InvalidAddress.selector);
        reg.rotate(Registry.Role.Card, fresh[1], gov);
        for (uint256 i; i < 3; ++i) {
            vm.expectRevert(Registry.InvalidAddress.selector);
            reg.rotate(Registry.Role.Guardian, fresh[2], old[i]);
        }
        vm.expectRevert(Registry.InvalidAddress.selector);
        reg.nominate(gov, old, uint48(block.timestamp + 1 hours));
        vm.stopPrank();
    }

    function test_cannotSubstituteKeysOrAcceptCancelledExpiredOrStaleProposal() public {
        _propose();
        vm.expectRevert(Registry.Unauthorized.selector);
        reg.accept(1, fresh);
        vm.prank(receiver);
        vm.expectRevert(Registry.InvalidProposal.selector);
        reg.accept(1, old);
        vm.prank(gov);
        reg.cancel();
        _propose();
        vm.startPrank(receiver);
        vm.expectRevert(Registry.InvalidProposal.selector);
        reg.accept(1, fresh);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(Registry.InvalidProposal.selector);
        reg.accept(2, fresh);
        vm.stopPrank();
        vm.prank(gov);
        reg.rotate(Registry.Role.Guardian, old[2], address(0));
        assertFalse(reg.isGuardianAuthority(address(0)));
        (address recipient,,) = reg.pending();
        assertEq(recipient, address(0));
    }

    function test_validatesDistinctRolesAndBoundedNomination() public {
        vm.startPrank(gov);
        vm.expectRevert(Registry.InvalidProposal.selector);
        reg.nominate(receiver, fresh, uint48(block.timestamp + 8 days));
        vm.expectRevert(Registry.InvalidAddress.selector);
        reg.nominate(fresh[0], fresh, uint48(block.timestamp + 1 days));
        fresh[1] = fresh[0];
        vm.expectRevert(Registry.InvalidAddress.selector);
        reg.nominate(receiver, fresh, uint48(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_revocationBeatsOutstandingReissueAndDistrustInvalidatesHistory() public {
        bytes memory proof = _sig(100, 1);
        _issue(1, proof);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.BadNonce.selector, uint64(2)));
        _issue(1, proof);
        bytes memory race = _sig(100, 2);
        vm.prank(user);
        identities.revokeSelf(1);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.BadNonce.selector, uint64(3)));
        _issue(2, race);
        _propose();
        _accept();
        assertEq(reg.levelOf(user), 0);
        _issue(3, _sig(200, 3));
        assertEq(reg.levelOf(user), 2);
        vm.prank(receiver);
        reg.rotate(Registry.Role.Kyc, fresh[0], vm.addr(300));
        assertEq(reg.levelOf(user), 2);
        vm.prank(receiver);
        reg.distrust(fresh[0]);
        assertEq(reg.levelOf(user), 0);
        assertTrue(reg.isKycSigner(vm.addr(300)));
    }

    function test_authoritiesAndRevocationHaveOneSourceOfTruth() public {
        _issue(1, _sig(100, 1));
        assertEq(identities.governance(), address(reg));
        bytes memory outstanding = _sign(100, identities.statusDigest(user, IdentityRegistry.Status.SUSPENDED, 5, 2));
        _propose();
        _accept();
        vm.expectRevert(IdentityRegistry.InvalidSigner.selector);
        identities.suspend(user, 5, 2, outstanding);
        vm.prank(gov);
        vm.expectRevert(Registry.Unauthorized.selector);
        reg.suspend(user, 5, 2);
        vm.startPrank(receiver);
        vm.expectRevert(IdentityRegistry.OnlyGovernance.selector);
        identities.setSigner(old[0], IdentityRegistry.SignerClass.PRODUCTION);
        vm.expectRevert(IdentityRegistry.OnlyGovernance.selector);
        identities.transferGovernance(gov);
        reg.suspend(user, 5, 2);
        assertEq(reg.levelOf(user), 0);
        assertEq(identities.productionLevelOf(user), 0);
        reg.revoke(user, 2, 3);
        assertEq(identities.nonceOf(user), 3);
        vm.stopPrank();
    }

    function test_emergencyDistrustStopsIssuanceAndHistoryAcrossAccounts() public {
        _issue(1, _sig(100, 1));
        address company = makeAddr("company");
        bytes memory proof = _sign(100, identities.attestDigest(company, 1, 2, expiry, ROOT, "TW", 1));
        identities.attest(company, 1, 2, expiry, ROOT, "TW", 1, proof);
        vm.startPrank(gov);
        reg.distrust(old[0]);
        assertEq(identities.levelOf(user), 0);
        assertEq(identities.levelOf(company), 0);
        assertFalse(identities.isKycSigner(old[0]));
        vm.expectRevert(Registry.InvalidAuthority.selector);
        reg.rotate(Registry.Role.Kyc, old[0], fresh[0]);
        reg.rotate(Registry.Role.Kyc, address(0), fresh[0]);
        assertEq(reg.levelOf(user), 0);
        assertEq(reg.levelOf(company), 0);
        vm.stopPrank();
    }

    function test_repeatedRotationNeverElevatesPrototypeOrGrantsRetiredRights() public {
        reg = new Registry(gov, old, IdentityRegistry.SignerClass.PROTOTYPE);
        identities = reg.identityRegistry();
        _issue(1, _sig(100, 1));
        _propose();
        _accept();
        vm.prank(receiver);
        reg.rotate(Registry.Role.Kyc, fresh[0], vm.addr(303));
        assertEq(identities.productionLevelOf(user), 0);
        assertEq(uint8(identities.signerClass(vm.addr(303))), 1);
        assertEq(uint8(identities.historicalClass(old[0])), 1);
        assertEq(identities.nonceOf(user), 1);
        vm.prank(receiver);
        vm.expectRevert(Registry.InvalidAddress.selector);
        reg.rotate(Registry.Role.Kyc, vm.addr(303), address(identities));
    }

    function test_newMultisigMustSignActualHandoff() public {
        address[] memory owners = new address[](2);
        owners[0] = vm.addr(501);
        owners[1] = vm.addr(502);
        CafecaMultisig multi = new CafecaMultisig(owners, 2);
        receiver = address(multi);
        _propose();
        bytes memory data = abi.encodeCall(Registry.accept, (1, fresh));
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(multi.txHash(address(reg), 0, data, 0));
        bytes[] memory sigs = new bytes[](2);
        sigs[owners[0] < owners[1] ? 0 : 1] = _sign(501, digest);
        sigs[owners[0] < owners[1] ? 1 : 0] = _sign(502, digest);
        multi.execute(address(reg), 0, data, sigs);
        assertEq(reg.governance(), receiver);
        vm.prank(owners[0]);
        vm.expectRevert(Registry.Unauthorized.selector);
        reg.rotate(Registry.Role.Kyc, fresh[0], address(0));
    }

    function test_governanceCannotDowngradeOrReuseCouncilForAuthority() public {
        address[] memory members = new address[](2);
        members[0] = vm.addr(901);
        members[1] = vm.addr(902);
        address council = address(new CafecaMultisig(members, 2));
        reg = new Registry(council, old, IdentityRegistry.SignerClass.PRODUCTION);
        address weak = address(new CafecaMultisig(members, 1));
        address overlap = address(new CafecaMultisig(members, 2));
        vm.startPrank(council);
        vm.expectRevert(Registry.InvalidCouncil.selector);
        reg.nominate(receiver, fresh, uint48(block.timestamp + 1 days));
        vm.expectRevert(Registry.InvalidCouncil.selector);
        reg.nominate(weak, fresh, uint48(block.timestamp + 1 days));
        vm.expectRevert(Registry.InvalidCouncil.selector);
        reg.nominate(overlap, fresh, uint48(block.timestamp + 1 days));
        vm.expectRevert(Registry.InvalidCouncil.selector);
        reg.rotate(Registry.Role.Card, old[1], members[0]);
        vm.stopPrank();
        members[0] = vm.addr(903);
        members[1] = fresh[1];
        address alsoCard = address(new CafecaMultisig(members, 2));
        vm.prank(council);
        vm.expectRevert(Registry.InvalidCouncil.selector);
        reg.nominate(alsoCard, fresh, uint48(block.timestamp + 1 days));
        members[1] = vm.addr(904);
        receiver = address(new CafecaMultisig(members, 2));
        vm.prank(council);
        reg.nominate(receiver, fresh, uint48(block.timestamp + 1 days));
        _accept();
        assertEq(reg.governance(), receiver);
        assertFalse(reg.isKycSigner(old[0]));
    }
}

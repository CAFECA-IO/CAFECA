// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CafecaAnchor} from "../src/anchor/CafecaAnchor.sol";

contract CafecaAnchorTest is Test {
    CafecaAnchor a;
    address owner = address(0xA11CE);
    address op = address(0xB0B);
    bytes32 constant AUDIT = keccak256("audit");
    bytes32 constant EVIDENCE = keccak256("evidence");

    function setUp() public {
        a = new CafecaAnchor(owner, op);
    }

    function _root(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("root", i));
    }

    function test_anchorChainsHeaders() public {
        vm.startPrank(op);
        bytes32 h1 = a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        bytes32 h2 = a.anchor(AUDIT, 2, _root(2), h1, hex"01");
        vm.stopPrank();
        (uint64 seq, bytes32 head) = a.heads(AUDIT);
        assertEq(seq, 2);
        assertEq(head, h2);
        assertEq(h2, a.headerHashOf(AUDIT, 2, _root(2), h1, keccak256(hex"01")));
    }

    function test_sequencesAreIndependent() public {
        vm.startPrank(op);
        a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        a.anchor(EVIDENCE, 1, _root(9), bytes32(0), "");
        vm.stopPrank();
        (uint64 s1,) = a.heads(AUDIT);
        (uint64 s2,) = a.heads(EVIDENCE);
        assertEq(s1, 1);
        assertEq(s2, 1);
    }

    function test_rejectsGapAndReplay() public {
        vm.startPrank(op);
        vm.expectRevert(abi.encodeWithSelector(CafecaAnchor.SeqIdMismatch.selector, uint64(1)));
        a.anchor(AUDIT, 2, _root(2), bytes32(0), "");
        bytes32 h1 = a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        vm.expectRevert(abi.encodeWithSelector(CafecaAnchor.SeqIdMismatch.selector, uint64(2)));
        a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        vm.expectRevert(abi.encodeWithSelector(CafecaAnchor.PrevHeaderMismatch.selector, h1));
        a.anchor(AUDIT, 2, _root(2), bytes32(uint256(7)), "");
        vm.stopPrank();
    }

    function test_onlyOperator() public {
        vm.expectRevert(CafecaAnchor.OnlyOperator.selector);
        a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        vm.prank(owner);
        a.setOperator(address(this), true);
        a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        vm.prank(op);
        vm.expectRevert(CafecaAnchor.OnlyOwner.selector);
        a.setOperator(op, false);
    }

    function test_rejectsZeroRoot() public {
        vm.prank(op);
        vm.expectRevert(CafecaAnchor.ZeroRoot.selector);
        a.anchor(AUDIT, 1, bytes32(0), bytes32(0), "");
    }

    /// Info: (20261207 - Luphia) 換鏈：舊鏈的歷史在新鏈上 headerHash 完全相同；checkpoint 接續後可繼續上鏈並 backfill 舊歷史
    function test_reanchorOnAnotherChainKeepsHeaders() public {
        vm.startPrank(op);
        bytes32 h1 = a.anchor(AUDIT, 1, _root(1), bytes32(0), "");
        bytes32 h2 = a.anchor(AUDIT, 2, _root(2), h1, "");
        vm.stopPrank();

        vm.chainId(99999);
        CafecaAnchor b = new CafecaAnchor(owner, op);
        vm.startPrank(op);
        // Info: (20261207 - Luphia) 逐筆重新上傳：headerHash 相同
        assertEq(b.anchor(AUDIT, 1, _root(1), bytes32(0), ""), h1);
        assertEq(b.anchor(AUDIT, 2, _root(2), h1, ""), h2);
        vm.stopPrank();

        // Info: (20261207 - Luphia) 或以 checkpoint 接續、背景 backfill
        CafecaAnchor c = new CafecaAnchor(owner, op);
        vm.startPrank(op);
        c.checkpoint(AUDIT, 2, h2, keccak256(abi.encode(h1, h2)), "");
        bytes32 h3 = c.anchor(AUDIT, 3, _root(3), h2, "");
        assertEq(h3, a.headerHashOf(AUDIT, 3, _root(3), h2, keccak256("")));
        assertEq(c.backfill(AUDIT, 1, _root(1), bytes32(0), ""), h1);
        vm.expectRevert(abi.encodeWithSelector(CafecaAnchor.NotBeforeCheckpoint.selector, uint64(2)));
        c.backfill(AUDIT, 3, _root(3), h2, "");
        vm.expectRevert(CafecaAnchor.AlreadyStarted.selector);
        c.checkpoint(AUDIT, 5, h3, h3, "");
        vm.stopPrank();
    }

    function test_ownershipIsTwoStep() public {
        vm.prank(owner);
        a.transferOwnership(address(0xCAFE));
        assertEq(a.owner(), owner);
        vm.prank(address(0xCAFE));
        a.acceptOwnership();
        assertEq(a.owner(), address(0xCAFE));
    }
}

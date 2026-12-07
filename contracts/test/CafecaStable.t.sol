// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {CafecaStable} from "../src/token/CafecaStable.sol";

contract CafecaStableTest is Test {
    CafecaStable usd;
    address owner = address(0xA11CE);
    address alice = address(0xB0B);
    address multisig = address(0xCAFE);

    function setUp() public {
        usd = new CafecaStable("CAFECA USD", "CUSD", owner);
    }

    function test_metadata() public view {
        assertEq(usd.name(), "CAFECA USD");
        assertEq(usd.symbol(), "CUSD");
        assertEq(usd.decimals(), 6);
        assertEq(usd.owner(), owner);
        assertEq(usd.totalSupply(), 0);
    }

    function test_ownerMints() public {
        vm.prank(owner);
        usd.mint(alice, 100e6, keccak256("deposit-1"));
        assertEq(usd.balanceOf(alice), 100e6);
        assertEq(usd.totalSupply(), 100e6);
    }

    function test_othersCannotMint() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        usd.mint(alice, 1, bytes32(0));
    }

    function test_holderBurnsOwnBalance() public {
        vm.prank(owner);
        usd.mint(alice, 50e6, bytes32(0));
        vm.prank(alice);
        usd.burn(20e6);
        assertEq(usd.balanceOf(alice), 30e6);
        assertEq(usd.totalSupply(), 30e6);
    }

    function test_twoStepOwnership() public {
        vm.prank(owner);
        usd.transferOwnership(multisig);
        assertEq(usd.owner(), owner);
        vm.prank(multisig);
        usd.acceptOwnership();
        assertEq(usd.owner(), multisig);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        usd.mint(alice, 1, bytes32(0));
    }
}

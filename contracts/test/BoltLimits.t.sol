// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "./Base.t.sol";
import {IdentityAccountFactory} from "../src/factory/IdentityAccountFactory.sol";
import {EntityAccountFactory} from "../src/factory/EntityAccountFactory.sol";
import {MemberValidator} from "../src/modules/MemberValidator.sol";

/// @notice 部署腳本的 boltLimits：工廠 defaultToken＝address(0)（BOLT）、nativeDaily＝0，
///         開戶只安裝一筆 BOLT 額度，ERC20 沒有額度。
contract BoltLimitsTest is Base {
    address internal bob = makeAddr("bob");


    function setUp() public override {
        super.setUp();
        factory = new IdentityAccountFactory(
            address(impl), address(keyring), address(recovery), address(0), uint128(NATIVE_PER_TX), uint128(NATIVE_DAILY), 0, 0
        );
        account = _deployAccount();
    }

    function test_Identity_OnlyBoltLimit() public view {
        (uint128 perTx, uint128 daily) = keyring.limits(address(0), account);
        assertEq(perTx, NATIVE_PER_TX);
        assertEq(daily, NATIVE_DAILY);
        (perTx, daily) = keyring.limits(address(twdc), account);
        assertEq(perTx, 0);
        assertEq(daily, 0);
    }

    function test_Identity_BoltTransferWithinAndOverLimit() public {
        PackedUserOperation memory op = _op(account, address(keyring), _exec(bob, 0.5 ether, ""));
        _signDaily(op, PHONE);
        _handle(op);
        assertEq(bob.balance, 0.5 ether);

        op = _op(account, address(keyring), _exec(bob, NATIVE_PER_TX + 1, ""));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
    }

    function test_Identity_Erc20TransferRejected() public {
        PackedUserOperation memory op = _op(account, address(keyring), _exec(address(twdc), 0, abi.encodeCall(IERC20.transfer, (bob, 1e6))));
        _signDaily(op, PHONE);
        _handleExpectFail(op);
        assertEq(twdc.balanceOf(bob), 0);
    }

    function test_Entity_OnlyBoltLimit() public {
        MemberValidator mv = new MemberValidator(address(att), gov);
        EntityAccountFactory ef =
            new EntityAccountFactory(address(impl), address(mv), address(0), uint128(NATIVE_PER_TX), uint128(NATIVE_DAILY), 0, 0);
        _kyc(account);
        vm.prank(account);
        address entity = ef.createEntity(keccak256("acme"));
        (uint128 perTx, uint128 daily) = mv.limits(address(0), entity);
        assertEq(perTx, NATIVE_PER_TX);
        assertEq(daily, NATIVE_DAILY);
        (perTx, daily) = mv.limits(address(twdc), entity);
        assertEq(perTx, 0);
        assertEq(daily, 0);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CafecaCreate3Factory} from "../src/deploy/CafecaCreate3Factory.sol";

contract Box {
    uint256 public v;
    address public peer;

    constructor(uint256 v_, address peer_) payable {
        v = v_;
        peer = peer_;
    }
}

contract CafecaCreate3FactoryTest is Test {
    address deployer = address(0xD3);
    address factoryKey = address(0xFAC);

    function _factory() internal returns (CafecaCreate3Factory f) {
        vm.prank(factoryKey);
        f = new CafecaCreate3Factory();
    }

    function test_addressIndependentOfInitcode() public {
        CafecaCreate3Factory f = _factory();
        bytes32 salt = keccak256("CAFECA_V2/Box");
        address predicted = f.getDeployed(deployer, salt);
        vm.prank(deployer);
        address got = f.deploy(salt, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(7), address(0xBEEF))));
        assertEq(got, predicted);
        assertEq(Box(got).v(), 7);
        assertEq(Box(got).peer(), address(0xBEEF));
    }

    /// Info: (20261207 - Luphia) 循環依賴：A 的建構子需要 B 的地址、B 需要 A；以預測地址先部署 A 再部署 B
    function test_circularReferences() public {
        CafecaCreate3Factory f = _factory();
        bytes32 sa = keccak256("A");
        bytes32 sb = keccak256("B");
        address pa = f.getDeployed(deployer, sa);
        address pb = f.getDeployed(deployer, sb);
        vm.startPrank(deployer);
        address a = f.deploy(sa, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(1), pb)));
        address b = f.deploy(sb, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(2), pa)));
        vm.stopPrank();
        assertEq(Box(a).peer(), b);
        assertEq(Box(b).peer(), a);
    }

    /// Info: (20261207 - Luphia) 換鏈：工廠由專用金鑰在 nonce 0 部署 → 每條鏈地址相同；部署地址只取決於（工廠、部署者、salt），
    /// 與建構子參數無關 → 每條鏈上 CAFECA 合約地址相同
    function test_sameAddressAcrossChains() public {
        bytes32 salt = keccak256("CAFECA_V2/IdentityAccountFactory");
        CafecaCreate3Factory f1 = _factory();
        assertEq(address(f1), vm.computeCreateAddress(factoryKey, 0));
        address predicted = f1.getDeployed(deployer, salt);

        uint256 snap = vm.snapshotState();
        vm.prank(deployer);
        address onChainA = f1.deploy(salt, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(1), address(1))));
        vm.revertToState(snap);

        // Info: (20261207 - Luphia) 另一條鏈：同一個工廠地址、不同的建構子參數
        vm.chainId(28222);
        vm.prank(deployer);
        address onChainB = f1.deploy(salt, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(99), address(2))));
        assertEq(onChainA, predicted);
        assertEq(onChainB, predicted);
        assertEq(Box(onChainB).v(), 99);
    }

    function test_namespacedBySender() public {
        CafecaCreate3Factory f = _factory();
        bytes32 salt = keccak256("same");
        assertTrue(f.getDeployed(deployer, salt) != f.getDeployed(address(0xBAD), salt));
        vm.prank(address(0xBAD));
        address bad = f.deploy(salt, abi.encodePacked(type(Box).creationCode, abi.encode(uint256(0), address(0))));
        assertTrue(bad != f.getDeployed(deployer, salt));
    }

    function test_cannotRedeploySameSalt() public {
        CafecaCreate3Factory f = _factory();
        bytes32 salt = keccak256("once");
        bytes memory code = abi.encodePacked(type(Box).creationCode, abi.encode(uint256(1), address(0)));
        vm.startPrank(deployer);
        address a = f.deploy(salt, code);
        vm.expectRevert(abi.encodeWithSelector(CafecaCreate3Factory.AlreadyDeployed.selector, a));
        f.deploy(salt, code);
        vm.stopPrank();
    }
}

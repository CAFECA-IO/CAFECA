// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {CafecaSharedAccount} from "./CafecaSharedAccount.sol";

/// @title CafecaSharedAccountFactory
/// @notice 建立共同帳戶（不可升級的 clone）。地址＝CREATE2(工廠, keccak256(成員, 門檻, salt), 實作)：
///         - 初始化參數綁在 salt 裡，別人搶先部署也只會得到同樣成員與門檻的帳戶；
///         - 工廠與實作以 CREATE3 部署時，換鏈或測試網換創世後以相同參數重建，得到相同地址。
///         任何人都可以呼叫 create（CAFECA 代送）；成員是否為實名 L2 由 CAFECA 在鏈下檢查。
contract CafecaSharedAccountFactory {
    address public immutable implementation;

    event SharedAccountCreated(address indexed account, address[] owners, uint256 threshold, bytes32 salt);

    constructor(address implementation_) {
        implementation = implementation_;
    }

    function saltOf(address[] calldata owners, uint256 threshold, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(owners, threshold, salt));
    }

    function getAddress(address[] calldata owners, uint256 threshold, bytes32 salt) external view returns (address) {
        return Clones.predictDeterministicAddress(implementation, saltOf(owners, threshold, salt));
    }

    /// @notice 已存在時直接回傳地址（冪等，方便換創世後重建）
    function create(address[] calldata owners, uint256 threshold, bytes32 salt) external returns (address account) {
        bytes32 s = saltOf(owners, threshold, salt);
        account = Clones.predictDeterministicAddress(implementation, s);
        if (account.code.length > 0) return account;
        Clones.cloneDeterministic(implementation, s);
        CafecaSharedAccount(payable(account)).initialize(owners, threshold);
        emit SharedAccountCreated(account, owners, threshold, salt);
    }
}

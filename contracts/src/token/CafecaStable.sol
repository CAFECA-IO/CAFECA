// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title CafecaStable（CTWD、CUSD）
/// @notice 由管理者鑄造的法幣計價代幣：6 位小數，沒有公開領取。
///         只有擁有者（部署者，之後以兩步驟轉給多簽）能鑄造；持有人可銷毀自己的餘額（贖回時先轉給發行方再由發行方銷毀）。
contract CafecaStable is ERC20, ERC20Burnable, Ownable2Step {
    event Minted(address indexed to, uint256 amount, bytes32 indexed ref);

    constructor(string memory name_, string memory symbol_, address owner_) ERC20(name_, symbol_) Ownable(owner_) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @param ref 對帳用的外部參考（例如入金單號的雜湊）；不需要時傳 0
    function mint(address to, uint256 amount, bytes32 ref) external onlyOwner {
        _mint(to, amount);
        emit Minted(to, amount, ref);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title CafecaCreate3Factory
/// @notice 確定性部署（CREATE3）：部署出的地址只由「部署者地址＋salt」決定，與合約內容、建構子參數、鏈無關。
///         CAFECA 每條鏈都以同一把專用金鑰在 nonce 0 部署本合約（地址各鏈相同），再以同一把部署金鑰與相同 salt
///         部署錢包合約，所以 IdentityAccountFactory、CafecaAccount 實作在每條鏈的地址都一樣，
///         同一把 FIDO2 金鑰在每條鏈得到同一個錢包地址（docs/identity-continuity-plan.md 第 6 節）。
/// @dev    salt 以 msg.sender 區隔，別人無法搶先佔用 CAFECA 部署者的地址。
///         作法同 0xsequence／Solady CREATE3：先以 CREATE2 部署固定的小代理，再由代理以 CREATE（nonce 1）部署目標合約。
contract CafecaCreate3Factory {
    /// Info: (20261207 - Luphia) 代理的 initcode：runtime 為 `CALLDATACOPY + CREATE(callvalue, 0, calldatasize)`
    bytes internal constant PROXY_INITCODE = hex"67363d3d37363d34f03d5260086018f3";
    bytes32 internal constant PROXY_INITCODE_HASH = keccak256(PROXY_INITCODE);

    event Deployed(address indexed deployer, bytes32 indexed salt, address deployed);

    error AlreadyDeployed(address deployed);
    error DeployFailed();
    error InitFailed();

    function deploy(bytes32 salt, bytes calldata creationCode) external payable returns (address deployed) {
        bytes32 s = _namespaced(msg.sender, salt);
        deployed = _deployedOf(_proxyOf(s));
        if (deployed.code.length != 0) revert AlreadyDeployed(deployed);
        bytes memory proxyCode = PROXY_INITCODE;
        address proxy;
        assembly {
            proxy := create2(0, add(proxyCode, 32), mload(proxyCode), s)
        }
        if (proxy == address(0)) revert DeployFailed();
        (bool ok,) = proxy.call{value: msg.value}(creationCode);
        if (!ok || deployed.code.length == 0) revert InitFailed();
        emit Deployed(msg.sender, salt, deployed);
    }

    /// @notice 預測 deployer 以 salt 部署的合約地址
    function getDeployed(address deployer, bytes32 salt) external view returns (address) {
        return _deployedOf(_proxyOf(_namespaced(deployer, salt)));
    }

    function _namespaced(address deployer, bytes32 salt) internal pure returns (bytes32) {
        return keccak256(abi.encode(deployer, salt));
    }

    function _proxyOf(bytes32 s) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), s, PROXY_INITCODE_HASH)))));
    }

    /// Info: (20261207 - Luphia) 代理以 nonce 1 的 CREATE 部署：address = keccak256(rlp([proxy, 1]))[12:]
    function _deployedOf(address proxy) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", proxy, hex"01")))));
    }
}

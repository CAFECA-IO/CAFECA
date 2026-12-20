// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {WebAuthnLib} from "./WebAuthnLib.sol";

/// @title Erc7739Lib
/// @notice ERC-7739「防禦性重雜湊」：帳戶不直接對應用程式給的 hash 簽章，而是對一個綁定帳戶本身的 EIP-712 結構簽章，
///         讓同一把金鑰控制的不同帳戶之間無法互相挪用簽章，也讓錢包看得到簽的是什麼。
///
///         帳戶的 EIP-712 domain：EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)，
///         name = "CafecaAccount"、version = "1"、verifyingContract = 帳戶地址、salt = 0。
///
///         1. PersonalSign（signMessage，以及伺服器給的挑戰 hash）：
///            final = keccak256("\x19\x01" ‖ 帳戶 domainSeparator ‖ keccak256(abi.encode(PERSONAL_SIGN_TYPEHASH, hash)))
///         2. TypedDataSign（signTypedData；巢狀 EIP-712）：
///            應用程式的 hash = keccak256("\x19\x01" ‖ appDomainSeparator ‖ contents)，
///            final = keccak256("\x19\x01" ‖ appDomainSeparator ‖ keccak256(abi.encode(
///                      keccak256("TypedDataSign(" ‖ contentsName ‖ " contents,string name,string version,uint256 chainId,
///                                 address verifyingContract,bytes32 salt)" ‖ contentsType),
///                      contents, keccak256(name), keccak256(version), chainId, 帳戶地址, salt)))
///            contentsDescription：隱含模式＝contentsType（contentsName 為第一個「(」之前的字串）；
///            明確模式＝contentsType ‖ contentsName（結尾不是「)」）。
library Erc7739Lib {
    string internal constant NAME = "CafecaAccount";
    string internal constant VERSION = "1";

    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant PERSONAL_SIGN_TYPEHASH = keccak256("PersonalSign(bytes prefixed)");

    function domainSeparator(address account) internal view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes(NAME)), keccak256(bytes(VERSION)), block.chainid, account)
        );
    }

    /// @notice PersonalSign：錢包實際簽的 hash
    function personalHash(address account, bytes32 hash) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                "\x19\x01", domainSeparator(account), keccak256(abi.encode(PERSONAL_SIGN_TYPEHASH, hash))
            )
        );
    }

    /// @notice TypedDataSign：錢包實際簽的 hash。
    /// @return finalHash 0 表示格式不合（contentsDescription 不合規，或與應用程式的 hash 對不上）
    /// @return contentsName 結構名稱（供權限判斷，例如 DAILY 金鑰不能簽 Permit）
    function typedHash(
        address account,
        bytes32 hash,
        bytes32 appDomainSeparator,
        bytes32 contents,
        string memory contentsDescription
    ) internal view returns (bytes32 finalHash, string memory contentsName) {
        if (keccak256(abi.encodePacked("\x19\x01", appDomainSeparator, contents)) != hash) return (bytes32(0), "");
        string memory contentsType;
        (contentsType, contentsName) = parseDescription(contentsDescription);
        if (bytes(contentsName).length == 0) return (bytes32(0), "");
        bytes32 typehash = keccak256(
            abi.encodePacked(
                "TypedDataSign(",
                contentsName,
                " contents,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)",
                contentsType
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                typehash,
                contents,
                keccak256(bytes(NAME)),
                keccak256(bytes(VERSION)),
                block.chainid,
                account,
                bytes32(0)
            )
        );
        finalHash = keccak256(abi.encodePacked("\x19\x01", appDomainSeparator, structHash));
    }

    /// @notice 拆出 contentsType 與 contentsName；不合規時 contentsName 為空字串
    function parseDescription(string memory desc)
        internal
        pure
        returns (string memory contentsType, string memory contentsName)
    {
        bytes memory d = bytes(desc);
        uint256 n = d.length;
        if (n == 0) return ("", "");
        uint256 nameStart;
        uint256 nameEnd;
        uint256 typeEnd;
        if (d[n - 1] == ")") {
            // Info: (20261211 - Luphia) 隱含模式：contentsName＝第一個「(」之前
            uint256 i;
            while (i < n && d[i] != "(") i++;
            if (i == n) return ("", "");
            nameStart = 0;
            nameEnd = i;
            typeEnd = n;
        } else {
            // Info: (20261211 - Luphia) 明確模式：contentsName＝最後一個「)」之後
            uint256 i = n;
            while (i > 0 && d[i - 1] != ")") i--;
            if (i == 0) return ("", "");
            nameStart = i;
            nameEnd = n;
            typeEnd = i;
        }
        if (nameEnd == nameStart) return ("", "");
        bytes1 first = d[nameStart];
        if (first >= "a" && first <= "z") return ("", "");
        for (uint256 j = nameStart; j < nameEnd; j++) {
            bytes1 ch = d[j];
            if (ch == "," || ch == " " || ch == "(" || ch == ")" || ch == 0x00) return ("", "");
        }
        bytes memory t = new bytes(typeEnd);
        for (uint256 j = 0; j < typeEnd; j++) t[j] = d[j];
        bytes memory nm = new bytes(nameEnd - nameStart);
        for (uint256 j = nameStart; j < nameEnd; j++) nm[j - nameStart] = d[j];
        // Info: (20261211 - Luphia) 隱含模式下 contentsType 必須以 contentsName( 開頭（上面已保證）；明確模式要求 contentsType 也以它開頭
        if (d[n - 1] != ")") {
            if (t.length <= nm.length) return ("", "");
            for (uint256 j = 0; j < nm.length; j++) if (t[j] != nm[j]) return ("", "");
            if (t[nm.length] != "(") return ("", "");
        }
        return (string(t), string(nm));
    }

    /// @notice 名稱是否以 prefix 開頭
    function startsWith(string memory s, string memory prefix) internal pure returns (bool) {
        bytes memory a = bytes(s);
        bytes memory p = bytes(prefix);
        if (a.length < p.length) return false;
        for (uint256 i = 0; i < p.length; i++) if (a[i] != p[i]) return false;
        return true;
    }
}

/// @title Erc7739Hasher
/// @notice 把 Erc7739Lib 包成獨立合約（KeyringValidator2 以 staticcall 使用，避免超過合約大小上限）。無狀態、無管理者。
contract Erc7739Hasher {
    /// @notice 金鑰要簽的 hash。appDomainSeparator = 0 為 PersonalSign。
    /// @return finalHash 0 表示格式錯誤
    /// @return isPermit 結構名稱以 Permit 開頭（ERC-2612、Permit2）
    function signedHash(
        address account,
        bytes32 hash,
        bytes32 appDomainSeparator,
        bytes32 contents,
        string calldata contentsDescription
    ) external view returns (bytes32 finalHash, bool isPermit) {
        if (appDomainSeparator == bytes32(0)) return (Erc7739Lib.personalHash(account, hash), false);
        string memory name;
        (finalHash, name) = Erc7739Lib.typedHash(account, hash, appDomainSeparator, contents, contentsDescription);
        isPermit = Erc7739Lib.startsWith(name, "Permit");
    }

    function domainSeparator(address account) external view returns (bytes32) {
        return Erc7739Lib.domainSeparator(account);
    }

    /// @dev 與 KeyringValidator2.Sig7739 相同的編碼
    struct Sig7739 {
        bytes32 keyId;
        WebAuthnLib.Sig sig;
        bytes32 appDomainSeparator;
        bytes32 contents;
        string contentsDescription;
    }

    /// @notice 驗證 ERC-1271 資料（abi.encode(Sig7739)）：以給定公鑰驗證對 ERC-7739 重雜湊後 hash 的 WebAuthn 簽章
    /// @param allowPermit false 時拒絕 Permit 類結構（裝置金鑰）
    function verify(
        address account,
        bytes32 hash,
        bytes calldata data,
        bytes32 qx,
        bytes32 qy,
        bytes32 rpIdHash,
        bool allowPermit
    ) external view returns (bool) {
        Sig7739 memory sd = abi.decode(data, (Sig7739));
        (bytes32 h, bool isPermit) = this.signedHash(account, hash, sd.appDomainSeparator, sd.contents, sd.contentsDescription);
        if (h == bytes32(0) || (isPermit && !allowPermit)) return false;
        return WebAuthnLib.verify(abi.encodePacked(h), sd.sig, rpIdHash, qx, qy);
    }
}

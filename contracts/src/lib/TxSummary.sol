// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice 卡片螢幕顯示的交易摘要。App 產生 abi.encode(TxSummary[]) 傳給卡片，
///         卡片顯示後把 sha256 寫入 WebAuthn 擴充 ctxd；鏈上由 calldata 重建並比對。
enum OpKind {
    UNKNOWN_CALL, // Info: (20260927 - Luphia) 0 無法摘要的任意合約呼叫（盲簽）
    TRANSFER, // Info: (20260927 - Luphia) 1 原生幣或 ERC-20 轉帳
    APPROVE, // Info: (20260927 - Luphia) 2 ERC-20 授權／NFT 全部授權
    KEY_ADD_DAILY, // Info: (20260927 - Luphia) 3
    KEY_ADD_MASTER, // Info: (20260927 - Luphia) 4
    KEY_REMOVE, // Info: (20260927 - Luphia) 5
    SCHEDULE, // Info: (20260927 - Luphia) 6 排程時間鎖變更
    EXECUTE_SCHEDULED, // Info: (20260927 - Luphia) 7
    CANCEL, // Info: (20260927 - Luphia) 8 取消排程
    LIMIT_LOWER, // Info: (20260927 - Luphia) 9
    LIMIT_RAISE, // Info: (20260927 - Luphia) 10
    CHANNEL_CREATE, // Info: (20260927 - Luphia) 11
    CHANNEL_RAISE, // Info: (20260927 - Luphia) 12
    CHANNEL_RESTRICT, // Info: (20260927 - Luphia) 13
    APPROVE_INTENT, // Info: (20260927 - Luphia) 14 核准 AI 超額請求
    MODULE, // Info: (20260927 - Luphia) 15 安裝／移除模組
    DEVICE, // Info: (20260927 - Luphia) 16 聊天裝置金鑰
    RECOVERY_CANCEL, // Info: (20260927 - Luphia) 17
    RECOVERY, // Info: (20260927 - Luphia) 18 恢復（卡片確認新增裝置）
    GUARDIAN_SET // Info: (20260927 - Luphia) 19 安裝平台備援金鑰（KYC 通過後）
}

struct TxSummary {
    uint8 kind;
    uint256 chainId;
    address token;
    uint256 amount;
    address counterparty;
    bytes32 extra;
}

library TxSummaryLib {
    function digest(TxSummary[] memory s) internal pure returns (bytes32) {
        return sha256(abi.encode(s));
    }

    function single(TxSummary memory s) internal pure returns (bytes32) {
        TxSummary[] memory arr = new TxSummary[](1);
        arr[0] = s;
        return digest(arr);
    }
}

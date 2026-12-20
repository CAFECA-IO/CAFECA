import { hashMessage, type Address, type Hex } from "viem";

/**
 * Info: (20261207 - Luphia)
 * 裝置金鑰變更的同意訊息（docs/identity-continuity-plan.md 第 3 階段）。
 * 由身分現有的裝置金鑰簽署（EIP-191，與條款同意相同的簽法），伺服器鏈下驗證後更新資料庫，不需要區塊鏈；
 * 錢包合約（鏈上 Keyring）之後再同步。
 */
export type KeyChange = { identity: Address; action: "add" | "remove"; keyId: Hex; expires: number };

export function keyChangeMessage(c: KeyChange): string {
  return [
    "CAFECA 裝置金鑰變更",
    `動作：${c.action === "add" ? "新增裝置" : "移除裝置"}`,
    `身分：${c.identity}`,
    `裝置金鑰：${c.keyId}`,
    `有效期限：${new Date(c.expires * 1000).toISOString()}`,
  ].join("\n");
}

export const keyChangeHash = (c: KeyChange): Hex => hashMessage(keyChangeMessage(c));

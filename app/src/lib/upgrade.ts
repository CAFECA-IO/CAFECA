import { encodeAbiParameters, encodeFunctionData, keccak256, zeroAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "./config";
import { cafecaAccountAbi, keyringValidatorAbi } from "./contracts/abis";
import { execBatch } from "./userop";

/**
 * Info: (20261211 - Luphia)
 * ERC-7739 安全性升級（第一代身分 → keyring2；docs/erc7739-deploy.md）
 * 1. 以第一代金鑰排程安裝 recovery2 與 keyring2（72 小時時間鎖）
 * 2. 時間到後安裝（keyring2 從第一代複製金鑰、額度與當日用量）
 * 3. 以 keyring2 封存第一代：加入封存金鑰、移除其餘裝置金鑰（卡片需由卡片自己移除）
 * 4. 平臺備援金鑰改裝在 recovery2（伺服器撤銷第一代的備援金鑰）
 */

export const MODULE_TYPE_VALIDATOR = 1n;
export const ACTION_MODULE = 3;

/** Info: (20261211 - Luphia) 封存金鑰（與 KeyringValidator2.BURN_QX／BURN_QY 相同；沒有人持有私鑰） */
export const BURN_KEY = {
  qx: "0xdd7ce6657b41ea3321dc84dbf18ec492181614320f4e5bd236cd4224067198d7",
  qy: "0xc9fb1c72b14b820b8ea8e31710c8c32d8b0d6ce167ae83bd178144c269858eb0",
  keyId: "0x58dbb524a620b9da5f0d756c17fe86c4f34b9fd0385030fa1319d1029fcd8fbf",
} as const;

/**
 * Info: (20261214 - Luphia)
 * 要從第一代複製額度的代幣（額度、當日用量）：額度只以 BOLT（原生幣，address(0)）計價。
 * 瀏覽器仍一律用 /api/identity/upgrade 回傳的 tokens，排程的 hash 才會和伺服器一致。
 */
export function migrateTokens(): Address[] {
  return [zeroAddress];
}

export function installCalls(tokens: Address[]) {
  if (!DEPLOYMENT.keyring2 || !DEPLOYMENT.recovery2) throw new Error("尚未部署 ERC-7739 世代的合約");
  const instR = encodeFunctionData({ abi: cafecaAccountAbi, functionName: "installModule", args: [MODULE_TYPE_VALIDATOR, DEPLOYMENT.recovery2, "0x"] });
  const instK = encodeFunctionData({
    abi: cafecaAccountAbi,
    functionName: "installModule",
    args: [MODULE_TYPE_VALIDATOR, DEPLOYMENT.keyring2, encodeAbiParameters([{ type: "address[]" }], [tokens])],
  });
  const hash = (cd: Hex) => keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [ACTION_MODULE, cd]));
  return { instR, instK, hashR: hash(instR), hashK: hash(instK) };
}

/** Info: (20261211 - Luphia) 步驟 1：以第一代金鑰排程兩個安裝（同一筆 UserOp） */
export function scheduleCall(tokens: Address[]): Hex {
  const { instR, instK } = installCalls(tokens);
  const sched = (cd: Hex) => ({
    target: DEPLOYMENT.keyring,
    value: 0n,
    data: encodeFunctionData({ abi: keyringValidatorAbi, functionName: "schedule", args: [ACTION_MODULE, cd] }),
  });
  return execBatch([sched(instR), sched(instK)]);
}

/** Info: (20261211 - Luphia) 取消升級排程（72 小時內，任何一台裝置都可以；以第一代金鑰送出） */
export function cancelScheduleCall(tokens: Address[]): Hex {
  const { hashR, hashK } = installCalls(tokens);
  return execBatch(
    [hashR, hashK].map((h) => ({
      target: DEPLOYMENT.keyring,
      value: 0n,
      data: encodeFunctionData({ abi: keyringValidatorAbi, functionName: "cancel", args: [h] }),
    })),
  );
}

/** Info: (20261211 - Luphia) 步驟 3：封存第一代（以 keyring2 驗證）：加入封存金鑰、移除其餘裝置金鑰 */
export function sealCall(deviceKeyIds: Hex[]): Hex {
  return execBatch([
    {
      target: DEPLOYMENT.keyring,
      value: 0n,
      data: encodeFunctionData({ abi: keyringValidatorAbi, functionName: "addDailyKey", args: [BURN_KEY.qx, BURN_KEY.qy, "0x" + "00".repeat(32) as Hex] }),
    },
    ...deviceKeyIds.map((id) => ({
      target: DEPLOYMENT.keyring,
      value: 0n,
      data: encodeFunctionData({ abi: keyringValidatorAbi, functionName: "removeKey", args: [id] }),
    })),
  ]);
}

export type UpgradeStatus = {
  available: boolean;
  /** Info: (20261211 - Luphia) none：未開始；scheduled：等待 72 小時；ready：可以安裝；installed：已安裝、待封存；sealed：完成（可能還有卡片或備援金鑰要處理）；native：v3 身分，不需要升級 */
  stage: "unavailable" | "native" | "none" | "scheduled" | "ready" | "installed" | "sealed";
  readyAt: number | null;
  recoveryInstalled: boolean;
  /** Info: (20261211 - Luphia) 第一代還留著的裝置金鑰（封存時要移除）與卡片 */
  legacyDevices: Hex[];
  legacyCards: Hex[];
  /** Info: (20261211 - Luphia) 平臺備援金鑰：legacy＝還在第一代；moved＝已在第二代；none＝沒有 */
  guardian: "legacy" | "moved" | "none";
  /** Info: (20261211 - Luphia) 錢包合約還沒上鏈（第一次鏈上操作時才部署）：開始升級時一併部署 */
  undeployed?: boolean;
  /** Info: (20261211 - Luphia) 安裝 keyring2 時複製額度的代幣（由伺服器決定；排程與安裝都要用同一份） */
  tokens: Address[];
};

/** Info: (20261211 - Luphia) 設定頁的提示：需要使用者處理的升級狀態（沒有時為 null） */
export function upgradeBadge(st: UpgradeStatus | null): { label: string; tone: "brand" | "warn" | "neutral" } | null {
  if (!st || !st.available) return null;
  switch (st.stage) {
    case "none":
      return { label: "建議升級", tone: "brand" };
    case "scheduled":
      return { label: "等待中", tone: "neutral" };
    case "ready":
      return { label: "可完成安裝", tone: "warn" };
    case "installed":
      return { label: "待停用舊模組", tone: "warn" };
    case "sealed":
      return st.legacyCards.length || st.guardian === "legacy" ? { label: "還有步驟", tone: "warn" } : null;
    default:
      return null;
  }
}

import { getAddress, getContractAddress, isAddress, zeroAddress } from "viem";
import type { Deployment } from "./config";

// Info: (20261224 - Luphia) 治理合約的第一個 CREATE 固定建立唯一資格登錄。地址核對另搭配同一高度的雙向鏈上查詢。
export function managedRegistry(d: Pick<Deployment, "attestation" | "identityRegistry">) {
  return !!d.attestation && !!d.identityRegistry &&
    getContractAddress({ from: d.attestation, nonce: 1n }).toLowerCase() === d.identityRegistry.toLowerCase();
}

export const contractGroups = [
  { title: "錢包核心", keys: ["entryPoint", "accountImpl", "factory", "keyring", "recovery", "channelValidator", "channelManager", "attestation", "deviceDirectory", "paymaster"] },
  { title: "實名與法人", keys: ["identityRegistry", "memberValidator", "entityFactory"] },
  { title: "存證與多簽", keys: ["cafecaAnchor", "auditAnchor", "multisig"] },
  { title: "共同帳戶", keys: ["sharedAccountImpl", "sharedAccountFactory"] },
  { title: "ERC-7739", keys: ["keyring2", "recovery2", "factory3", "erc7739Hasher"] },
  { title: "舊版身分", keys: ["legacyFactory", "legacyAccountImpl"] },
] as const;

export const contractKeys = contractGroups.flatMap((group) => [...group.keys]);
export type ContractKey = (typeof contractKeys)[number];
export const deploymentKeys = ["chainId", "deployed", "startBlock", "genesisHash", ...contractKeys] as const;
const retired = new Set(["twdc", "ctwd", "cusd", "paymasterV1"]);
const hashPattern = /^0x[0-9a-fA-F]{64}$/;

/** Info: (20261220 - Luphia) 舊環境變數也只公布指定欄位，不能把額外的設定或金鑰帶到 HTML、後台或歷史。 */
export function publicDeployment(d: Deployment): Deployment {
  const safe = { chainId: d.chainId, deployed: d.deployed === true } as Deployment;
  if (Number.isSafeInteger(d.startBlock) && d.startBlock >= 0) safe.startBlock = d.startBlock;
  if (typeof d.genesisHash === "string" && hashPattern.test(d.genesisHash)) safe.genesisHash = d.genesisHash;
  for (const key of contractKeys) {
    const a = d[key];
    if (typeof a === "string" && isAddress(a, { strict: false })) safe[key] = a;
  }
  return safe;
}

/** Info: (20261220 - Luphia) 匯入整份公開部署檔，空白的選填欄位代表移除。前後端使用相同的規則。 */
export function parseDeployment(input: unknown, chainId: number): Deployment {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("請提供一份部署 JSON 物件");
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((k) => !deploymentKeys.some((x) => x === k) && !retired.has(k)))
    throw new Error("含有不支援的欄位。只可匯入公開部署檔，請勿貼上金鑰、RPC 或環境變數清單");
  if (raw.chainId !== chainId) throw new Error(`chainId 必須為 ${chainId}，請核對網路`);
  if (typeof raw.deployed !== "boolean") throw new Error("缺少部署狀態 deployed（true 或 false）");
  const d = { chainId, deployed: raw.deployed } as Deployment;
  if (d.deployed || raw.startBlock !== undefined) {
    if (typeof raw.startBlock !== "number" || !Number.isSafeInteger(raw.startBlock) || raw.startBlock < 0)
      throw new Error("startBlock 必須是非負整數，請填入部署起始區塊");
    d.startBlock = raw.startBlock;
  }
  if (raw.genesisHash !== undefined && raw.genesisHash !== "") {
    if (typeof raw.genesisHash !== "string" || !hashPattern.test(raw.genesisHash)) throw new Error("genesisHash 必須是 0x 開頭的 32 位元組雜湊");
    d.genesisHash = raw.genesisHash.toLowerCase() as `0x${string}`;
  }
  const seen = new Map<string, string>();
  const errors: string[] = [];
  for (const key of contractKeys) {
    const value = raw[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || !isAddress(value) || value === zeroAddress) {
      errors.push(key + " 地址無效，請檢查長度、大小寫校驗與零地址");
      continue;
    }
    const address = getAddress(value);
    if (seen.has(address)) errors.push(`${key} 與 ${seen.get(address)} 地址重複`);
    seen.set(address, key);
    d[key] = address;
  }
  const required = contractGroups[0].keys.filter((k) => !d[k]);
  if (d.deployed && required.length) errors.push("缺少錢包核心合約 " + required.join("、"));
  if (!d.deployed) {
    const independent = new Set(["cafecaAnchor", "multisig", ...contractGroups[3].keys]);
    if (!seen.size || contractKeys.some((k) => d[k] && !independent.has(k)))
      errors.push("獨立部署僅支援通用存證、多簽與共同帳戶。設定錢包時請匯入 deployed 為 true 的完整部署檔");
  }
  for (const group of [["memberValidator", "entityFactory"], contractGroups[3].keys, ["keyring2", "recovery2", "erc7739Hasher"], contractGroups[5].keys] as const) {
    if (group.some((k) => d[k]) && !group.every((k) => d[k])) errors.push(group.join("、") + " 必須一起設定");
  }
  if (d.memberValidator && !d.identityRegistry) errors.push("法人帳戶需要 identityRegistry");
  if (d.factory3 && !d.keyring2) errors.push("factory3 需要第二代驗證合約");
  if (errors.length) throw new Error(errors.join("。"));
  return d;
}

export function importDeployment(text: string, chainId: number) {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim().replace(/^CAFECA_DEPLOYMENT\s*=\s*/, ""));
  } catch {
    throw new Error("無法解析 JSON。請選擇部署檔，或只貼上完整的 CAFECA_DEPLOYMENT 一行");
  }
  return parseDeployment(raw, chainId);
}

export function changedFields(before: Deployment, after: Deployment) {
  return deploymentKeys.filter((key) => String(before[key]).toLowerCase() !== String(after[key]).toLowerCase());
}

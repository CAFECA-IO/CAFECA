import "server-only";
import { BORG_NODE, projectNodeEnabled } from "./borg-node";
import type { Hex } from "viem";
import { NETWORK } from "@/lib/config";

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`缺少環境變數 ${name}：請先執行 npm run deploy 產生 .env.local`);
  return v;
}

/**
 * Info: (20260927 - Luphia)
 * 伺服器端角色與金鑰（測試網）
 * - OPERATOR：部署者＝bundler＝治理（KYC／發卡方名單）
 * - 其餘各自獨立，對應規格中的不同信任方
 */
export const env = {
  rpcUrl: projectNodeEnabled() ? BORG_NODE.rpc : process.env.RPC_URL?.trim() || NETWORK.rpc,
  /** Info: (20261207 - Luphia) 上鏈（存證）專用金鑰；未設定時退回營運金鑰 */
  anchorKey: () => (process.env.ANCHOR_PRIVATE_KEY ?? req("DEPLOYER_PRIVATE_KEY")) as Hex,
  operatorKey: () => req("DEPLOYER_PRIVATE_KEY") as Hex,
  paymasterSignerKey: () => req("PAYMASTER_SIGNER_KEY") as Hex,
  cardIssuerKey: () => req("CARD_ISSUER_KEY") as Hex,
  kycSignerKey: () => req("KYC_SIGNER_KEY") as Hex,
  visaOperatorKey: () => req("VISA_OPERATOR_KEY") as Hex,
  merchantKey: () => req("MERCHANT_KEY") as Hex,
  guardianRootKey: () => req("GUARDIAN_ROOT_KEY") as Hex,
  guardianSeed: () => req("GUARDIAN_SEED") as Hex,
  sessionSecret: () => req("SESSION_SECRET"),
  // Info: (20261221 - Luphia) 遷移時延續原站長期資料的用途密鑰，目標使用獨立的 session 簽章密鑰。未遷移站台維持相容。
  recordSecret: () => process.env.CAFECA_RECORD_SECRET || req("SESSION_SECRET"),
  kycRecordSecret: () => (process.env.CAFECA_RECORD_SECRET || req("SESSION_SECRET")) + ":kyc-record",
  /** Info: (20260929 - Luphia) K_pairwise：pairwise_id 的 HMAC 金鑰（§16.3），與 kycRecordSecret 分開；未設定時不提供 pairwise_id */
  pairwiseKey: () => process.env.KYC_PAIRWISE_KEY ?? "",
};

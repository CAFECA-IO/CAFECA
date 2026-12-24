import "server-only";
import { BORG_NODE, projectNodeEnabled } from "./borg-node";
import type { Hex } from "viem";
import { NETWORK } from "@/lib/config";

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`缺少環境變數 ${name}：請核對此環境的執行期設定`);
  return v;
}

/**
 * Info: (20261224 - Luphia)
 * 營運者可代送交易。正式實名治理由獨立多簽持有，各服務使用專用金鑰。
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
  // Info: (20261224 - Luphia) 私密登入由啟動檢查要求獨立的紀錄密鑰，避免換工作階段密鑰時改變證件索引。
  recordSecret: () => process.env.CAFECA_RECORD_SECRET || req("SESSION_SECRET"),
  kycRecordSecret: () => (process.env.CAFECA_RECORD_SECRET || req("SESSION_SECRET")) + ":kyc-record",
};

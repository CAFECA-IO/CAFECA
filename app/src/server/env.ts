import "server-only";
import { directoryValue } from "@/server/activation/directory-material";
import { guarded, requireCondition } from "./activation/trust";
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
function dedicated(name: "ANCHOR_PRIVATE_KEY" | "OPERATOR_PRIVATE_KEY") {
  if (!guarded()) return (process.env[name] || req("DEPLOYER_PRIVATE_KEY")) as Hex;
  const key = req(name);
  if (!/^0x[0-9a-f]{64}$/i.test(key) || /^0x0+$/i.test(key) ||
    ["ANCHOR_PRIVATE_KEY", "OPERATOR_PRIVATE_KEY", "PAYMASTER_SIGNER_KEY", "DEPLOYER_PRIVATE_KEY", "KYC_SIGNER_KEY",
      "CARD_ISSUER_KEY", "BORG_RELAYER_KEY", "BORG_ISSUER_KEY", "VISA_OPERATOR_KEY", "MERCHANT_KEY"].some(k =>
      k !== name && process.env[k]?.toLowerCase().replace(/^0x/, "") === key.toLowerCase().slice(2)))
    throw new Error("需要用途獨立的簽署金鑰");
  return key as Hex;
}

function recordSecret() {
  const key = directoryValue("CAFECA_RECORD_SECRET");
  requireCondition(key || !process.env.CAFECA_PILOT_SUPPLY, "PILOT_SUPPLY_UNAVAILABLE", 503);
  return key || req("SESSION_SECRET");
}

export const env = {
  rpcUrl: projectNodeEnabled() ? BORG_NODE.rpc : process.env.RPC_URL?.trim() || NETWORK.rpc,
  // Info: (20261225 - Luphia) 只有本機開發環境可以沿用部署金鑰。
  anchorKey: () => dedicated("ANCHOR_PRIVATE_KEY"),
  operatorKey: () => dedicated("OPERATOR_PRIVATE_KEY"),
  paymasterSignerKey: () => req("PAYMASTER_SIGNER_KEY") as Hex,
  cardIssuerKey: () => req("CARD_ISSUER_KEY") as Hex,
  kycSignerKey: () => req("KYC_SIGNER_KEY") as Hex,
  visaOperatorKey: () => req("VISA_OPERATOR_KEY") as Hex,
  merchantKey: () => req("MERCHANT_KEY") as Hex,
  guardianRootKey: () => req("GUARDIAN_ROOT_KEY") as Hex,
  guardianSeed: () => req("GUARDIAN_SEED") as Hex,
  sessionSecret: () => req("SESSION_SECRET"),
  // Info: (20261224 - Luphia) 私密登入由啟動檢查要求獨立的紀錄密鑰，避免換工作階段密鑰時改變證件索引。
  recordSecret,
  kycRecordSecret: () => recordSecret() + ":kyc-record",
};

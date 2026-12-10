import "server-only";
import type { Address } from "viem";
import { HttpError } from "../session";

/**
 * Borg drone 的主人（ADR-15，docs/architecture.md 6.1）：設定與功能開關。
 *
 * 這是「鏈不承載身分」的唯一例外，所有鏈上操作都在 server/borg；登入、session、身分、實名模組不得引用這裡。
 * BORG_ENABLED=1 才開放（條款、隱私權告知與法務確認完成前保持關閉）。
 */
export const borgConfig = () => ({
  enabled: process.env.BORG_ENABLED === "1",
  rpcUrl: process.env.BORG_RPC_URL?.trim() || "https://borg-rpc.caloud.tw",
  chainId: Number(process.env.BORG_CHAIN_ID || 28222),
  /** Borg 協定 precompile */
  protocol: (process.env.BORG_PROTOCOL?.trim() || "0x000000000000000000000000000000000000b046") as Address,
  /** CafecaBorgOwnerFactory（npm run borg:factory） */
  ownerFactory: (process.env.BORG_OWNER_FACTORY?.trim() || undefined) as Address | undefined,
  /** 每位會員每日代送上限 */
  relayPerDay: Number(process.env.BORG_RELAY_PER_DAY || 20),
  /** 工作階段金鑰有效天數 */
  sessionDays: Number(process.env.BORG_SESSION_DAYS || 90),
  /** 每位會員每日可申請的主人身分憑證數（Borg 的 owner.new_drones_per_day） */
  credentialsPerDay: Number(process.env.BORG_CREDENTIALS_PER_DAY || 5),
});

export function requireBorg() {
  const c = borgConfig();
  if (!c.enabled) throw new HttpError(404, "Borg drone 功能尚未開放");
  if (!c.ownerFactory) throw new HttpError(503, "主人合約工廠尚未部署（BORG_OWNER_FACTORY）");
  return c as ReturnType<typeof borgConfig> & { ownerFactory: Address };
}

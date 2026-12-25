import "server-only";
import { BORG_NODE, projectNodeEnabled } from "@/server/borg-node";
import type { Address } from "viem";
import { guarded } from "../activation/trust";
import { HttpError } from "../session";
import { read, type BorgSettings } from "../store";

/**
 * Info: (20261210 - Luphia)
 * Borg drone 的主人（ADR-15，docs/architecture.md 6.1）：設定與功能開關。
 *
 * 這是「鏈不承載身分」的唯一例外，所有鏈上操作都在 server/borg；登入、session、身分、實名模組不得引用這裡。
 * 每個設定依序取：環境變數 → 管理後台的設定（store.borgSettings，只有非機密值）→ 預設值。
 * 環境變數設定的項目在後台顯示為「由環境變數設定」，無法在後台修改。
 */

export type Source = "env" | "admin" | "default";
const DEFAULTS = {
  rpcUrl: "https://borg-rpc.caloud.tw",
  chainId: 28222,
  protocol: "0x000000000000000000000000000000000000b046",
  relayPerDay: 20,
  credentialsPerDay: 5,
};

const envStr = (k: string) => process.env[k]?.trim() || undefined;
const envNum = (k: string) => (envStr(k) !== undefined && Number.isFinite(Number(envStr(k))) ? Number(envStr(k)) : undefined);

function pick<T>(env: T | undefined, admin: T | undefined, def: T): { value: T; source: Source } {
  if (env !== undefined) return { value: env, source: "env" };
  if (admin !== undefined) return { value: admin, source: "admin" };
  return { value: def, source: "default" };
}

// Info: (20261221 - Luphia) 原站盤點使用與線上建立主人合約相同的設定優先順序，直接核對這一份快照。
export function ownerConfig(a: BorgSettings) {
  return {
    chainId: pick(projectNodeEnabled() ? BORG_NODE.chainId : envNum("BORG_CHAIN_ID"), a.chainId, DEFAULTS.chainId),
    protocol: pick(envStr("BORG_PROTOCOL") as Address | undefined, a.protocol as Address | undefined, DEFAULTS.protocol as Address),
    ownerFactory: pick(envStr("BORG_OWNER_FACTORY") as Address | undefined, a.ownerFactory as Address | undefined, undefined as Address | undefined),
  };
}

/** Info: (20261210 - Luphia) 設定值與來源（後台顯示用） */
export async function borgConfigDetail(settings?: BorgSettings) {
  const a = settings ?? (await read()).borgSettings ?? {};
  const local = projectNodeEnabled();
  const enabledEnv = envStr("BORG_ENABLED");
  return {
    enabled: pick(enabledEnv === undefined ? undefined : enabledEnv === "1", a.enabled, false),
    rpcUrl: pick(local ? BORG_NODE.rpc : envStr("BORG_RPC_URL"), a.rpcUrl, DEFAULTS.rpcUrl),
    ...ownerConfig(a),
    relayPerDay: pick(envNum("BORG_RELAY_PER_DAY"), a.relayPerDay, DEFAULTS.relayPerDay),
    credentialsPerDay: pick(envNum("BORG_CREDENTIALS_PER_DAY"), a.credentialsPerDay, DEFAULTS.credentialsPerDay),
  };
}

export async function borgConfig() {
  const d = await borgConfigDetail();
  return {
    enabled: d.enabled.value,
    rpcUrl: d.rpcUrl.value,
    chainId: d.chainId.value,
    protocol: d.protocol.value,
    ownerFactory: d.ownerFactory.value,
    relayPerDay: d.relayPerDay.value,
    credentialsPerDay: d.credentialsPerDay.value,
  };
}

export type BorgConfig = Awaited<ReturnType<typeof borgConfig>>;

export async function requireBorg() {
  const c = await borgConfig();
  if (!c.enabled) throw new HttpError(404, "區塊鏈智能代理功能尚未開放");
  if (!c.ownerFactory) throw new HttpError(503, "主人合約工廠尚未部署");
  if (guarded()) await (await import("../activation/contracts")).requireOwner(await read());
  return c as BorgConfig & { ownerFactory: Address };
}

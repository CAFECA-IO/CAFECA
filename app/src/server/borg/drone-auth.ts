import "server-only";
import { createHash } from "crypto";
import { getAddress, isAddress, recoverAddress, type Address, type Hex } from "viem";
import { HttpError } from "../session";

/**
 * Info: (20261210 - Luphia)
 * drone 呼叫 CAFECA 的簽章（ADR-15；格式沿用 Borg docs/spec/rpc.md 的請求簽章，只換掉網域字串）：
 *   message = H("cafeca-drone-v1", method, H(params_json), ts(u64 LE), nonce)
 * H 為「每段前置 u64 LE 長度」的 SHA-256（borg_types::sha256_parts）；params_json 為 serde_json 的輸出
 * （物件鍵依字母排序、無空白）；sig 為 drone.key 對 message 的 secp256k1 可回復簽章（r ‖ s ‖ v，65 位元組，hex）。
 * 時間與伺服器相差不超過 300 秒，同一個 drone 的 nonce 在時間窗內只能用一次。
 */

export const DOMAIN = "cafeca-drone-v1";
export const MAX_SKEW = 300;

export type DroneAuth = { addr: string; ts: number; nonce: string; sig: string };

/** Info: (20261210 - Luphia) serde_json（未開 preserve_order）的序列化：鍵排序、緊湊 */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export function shaParts(parts: Buffer[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) {
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(p.length));
    h.update(len);
    h.update(p);
  }
  return h.digest();
}

export function droneMessage(method: string, params: unknown, ts: number, nonce: string): Hex {
  const paramsHash = shaParts([Buffer.from(canonicalJson(params ?? {}), "utf8")]);
  const tsLe = Buffer.alloc(8);
  tsLe.writeBigUInt64LE(BigInt(ts));
  return `0x${shaParts([Buffer.from(DOMAIN), Buffer.from(method), paramsHash, tsLe, Buffer.from(nonce)]).toString("hex")}` as Hex;
}

const g = globalThis as unknown as { cafecaDroneNonces?: Map<string, number> };

/** Info: (20261210 - Luphia) 驗證簽章、時間窗與 nonce；回傳 drone 地址 */
export async function verifyDrone(method: string, params: unknown, auth: DroneAuth | undefined): Promise<Address> {
  if (!auth || typeof auth !== "object") throw new HttpError(401, "缺少 auth");
  const { addr, ts, nonce, sig } = auth;
  if (typeof addr !== "string" || !isAddress(addr) || !Number.isSafeInteger(ts) || typeof nonce !== "string" ||
      !/^[0-9a-f]{16,64}$/i.test(nonce) || typeof sig !== "string" || !/^(0x)?[0-9a-f]{130}$/i.test(sig) ||
      Object.keys(auth).length !== 4) throw new HttpError(401, "auth 格式錯誤");
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > MAX_SKEW) throw new HttpError(401, "時間與伺服器相差超過 300 秒");
  const raw = (sig.startsWith("0x") ? sig : `0x${sig}`) as Hex;
  const v = parseInt(raw.slice(-2), 16);
  if (![0, 1, 27, 28].includes(v)) throw new HttpError(401, "簽章無效");
  const fixed = (v < 27 ? raw.slice(0, -2) + (v + 27).toString(16) : raw) as Hex;
  let who: Address;
  try {
    who = await recoverAddress({ hash: droneMessage(method, params, ts, nonce), signature: fixed });
  } catch {
    throw new HttpError(401, "簽章無效");
  }
  if (who.toLowerCase() !== addr.toLowerCase()) throw new HttpError(401, "簽章與地址不符");
  g.cafecaDroneNonces ??= new Map();
  const m = g.cafecaDroneNonces;
  for (const [k, t] of m) if (t < now - 2 * MAX_SKEW) m.delete(k);
  const key = `${who.toLowerCase()}:${nonce}`;
  if (m.has(key)) throw new HttpError(401, "重放的請求");
  if (m.size >= 16_384) throw new HttpError(429, "請稍後再試");
  m.set(key, now);
  return getAddress(who);
}

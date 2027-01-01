import "server-only";
import type { Address } from "viem";
import { hashOf } from "../activation/trust";
import { websiteOnly } from "../activation/website-policy";
import { HttpError } from "../session";
import { update, type Store } from "../store";
import { MAX_SKEW, type DroneAuth } from "./drone-auth";
import { requirePermit } from "./authority";

export function requestBudget(limit = 120, capacity = 2048) {
  const source = new Map<string, { count: number; until: number }>();
  return (ip: string, now = Date.now()) => {
    const window = source.get(ip);
    if (window && window.until > now) return ++window.count <= limit;
    if (source.size >= capacity) {
      for (const [key, value] of source) if (value.until <= now) source.delete(key);
      if (source.size >= capacity) return false;
    }
    source.set(ip, { count: 1, until: now + 60_000 });
    return true;
  };
}

// Info: (20270102 - Luphia) 熱更新或換版仍拒絕原請求。只保存摘要及期限，直到該簽章超出時鐘誤差範圍。
export function markDroneNonce(seen: Record<string, number>, drone: Address, auth: DroneAuth,
  now = Math.floor(Date.now() / 1000)) {
  const k = hashOf([drone.toLowerCase(), auth.nonce]);
  for (const [key, expires] of Object.entries(seen)) if (expires < now) delete seen[key];
  if (Math.abs(now - auth.ts) > MAX_SKEW || Object.hasOwn(seen, k)) throw new HttpError(401, "請重新簽署本次操作");
  if (Object.keys(seen).length >= 8192) throw new HttpError(429, "請稍後再試");
  seen[k] = now + MAX_SKEW * 2;
}

export function persistNonce(s: Store, drone: Address, auth?: DroneAuth) {
  if (!websiteOnly()) return;
  requirePermit(s, "agents");
  if (!s.borgSettings?.enabled || !auth) throw new HttpError(403, "代理通訊已停用");
  markDroneNonce(s.borgOperations!.seen ??= {}, drone, auth);
}

export async function acceptSignedRequest(method: string, drone: Address, params: Record<string, unknown>, auth?: DroneAuth) {
  if (!websiteOnly() || method === "cafeca_pair_open") return; // Info: (20270102 - Luphia) 建立配對時在同一筆寫入記錄 nonce。
  await update(s => {
    const address = drone.toLowerCase();
    const known = method.startsWith("cafeca_pair_")
      ? typeof params.pair === "string" && s.borgPairs?.[params.pair]?.drone === address
      : s.borgDrones?.[address]?.drone === address;
    if (!known) throw new HttpError(403, "找不到有效的代理或配對");
    persistNonce(s, drone, auth);
  });
}

// Info: (20270102 - Luphia) 節點錯誤可能含原始請求、簽章或內網位址。會員 API 只回傳應用程式可公開的提示。
export function memberEndpoint<A extends unknown[]>(work: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await work(...args);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 503;
      const code = e instanceof HttpError ? e.message : "";
      const messages: Record<string, string> = {
        BORG_PERMIT_REQUIRED: "代理服務暫停，請稍後再試。",
        BORG_PAYMENT_PENDING: "服務有一筆交易等待確認。若已送出操作，請先查詢原交易。",
        BORG_PAYMENT_REVIEW: "交易狀態待核對，請先查詢原交易，勿重送。",
        BORG_BUDGET_EXHAUSTED: "本站代付額度已用完，請稍後再試。",
        BORG_PRICE_CHANGED: "網路費超出本站上限，請稍後再試。",
        BORG_FEE_UNAVAILABLE: "本站暫時無法代付手續費。",
      };
      const error = Object.hasOwn(messages, code) ? messages[code] :
        status < 500 && code && !/^[A-Z_]+$/.test(code) ? code :
        "暫時無法核對代理或鏈上狀態。若已送出操作，請先查詢原交易。";
      return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
    }
  };
}

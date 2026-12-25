import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { controlledSetup } from "./activation/control";
import { guarded } from "./activation/trust";

const digest = (value: string) => createHash("sha256").update(value).digest();
const normalizeOrigin = (origin: string) => origin.replace(/\/+$/, "");

export function setupOrigin(value: string) {
  try {
    const origin = normalizeOrigin(value);
    const url = new URL(origin);
    if (url.origin !== origin || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))) return null;
    return origin;
  } catch {
    return null;
  }
}

/** Info: (20261220 - Luphia) 僅用於隨機產生的高熵註冊碼。摘要綁定網站與截止時間，其他環境不能沿用。 */
export function setupVerifier(origin: string, expiresAt: number, code: string) {
  const site = setupOrigin(origin);
  if (!site || !Number.isSafeInteger(expiresAt) || !/^[A-Za-z0-9_-]{32}$/.test(code)) throw new Error("註冊碼設定格式錯誤");
  const hash = digest(JSON.stringify(["cafeca-admin-v1", site, expiresAt, code])).toString("hex");
  return `v1:${expiresAt}:${hash}:${site}`;
}

type Setup = { state: "missing" | "invalid" | "expired" } |
  { state: "ready"; expiresAt?: number; serial?: string; accepts: (code: string) => boolean };

export function adminSetup(e: NodeJS.ProcessEnv = process.env): Setup {
  if (guarded() || e.CALOUD_ENV || e.CAFECA_MODE === "production" || e.CAFECA_STATION)
    return e === process.env && e.CALOUD_ENV !== "verify" ? controlledSetup() : { state: "missing" };
  const verifier = e.CAFECA_ADMIN_SETUP;
  if (!verifier) {
    const legacy = e.KYC_REVIEW_TOKEN;
    if (!legacy?.trim()) return { state: "missing" };
    return { state: "ready", accepts: (code) => timingSafeEqual(digest(code), digest(legacy)) };
  }
  // Info: (20261220 - Luphia) 已選用限時註冊碼時，設定錯誤、跨站或過期都不得退回舊密碼。
  const match = /^v1:(\d{13}):[a-f0-9]{64}:(\S+)$/.exec(verifier);
  const site = setupOrigin(e.PUBLIC_ORIGIN ?? "");
  if (!match || !site || match[2] !== site) return { state: "invalid" };
  const expiresAt = Number(match[1]);
  if (expiresAt <= Date.now()) return { state: "expired" };
  return {
    state: "ready",
    expiresAt,
    accepts: (code) => /^[A-Za-z0-9_-]{32}$/.test(code.trim()) &&
      timingSafeEqual(Buffer.from(setupVerifier(site, expiresAt, code.trim())), Buffer.from(verifier)),
  };
}

import "server-only";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { adminSetup } from "../admin-setup";
import { readAuditEntries, writeAudit } from "../audit";
import { env } from "../env";
import { read, update, type Staff, type Store } from "../store";
import { emptyForOpening } from "./control";
import { randomToken, registeredKey, uniqueKey, verifyStaffProof, type Assertion, type StaffKey } from "./passkey";
import { guarded, hashOf, requireCondition } from "./trust";

type Attempt = {
  kind: "first" | "invite"; operation: string; challenge: string; origin: string; expires: number;
  name: string; handle: string; grant: string; invite?: string; passkey?: StaffKey;
};

const memory = globalThis as typeof globalThis & { __enrollments?: Map<string, Attempt>; __adminRates?: Map<string, number[]> };
const attempts = memory.__enrollments ??= new Map<string, Attempt>();
const rates = memory.__adminRates ??= new Map<string, number[]>();
const invalid = "授權無效、已使用或逾時，請向管理人員確認";

// Info: (20261225 - Luphia) 每個來源及整站均有界限，不能藉由偽造轉送標頭無限累積短期挑戰。
export type AdminPhase = "preview" | "challenge" | "confirmation";
export function throttle(ip: string, category: string, phase?: AdminPhase) {
  const now = Date.now();
  const window = (key: string, max: number) => {
    const kept = (rates.get(key) ?? []).filter(at => at > now - 60_000);
    requireCondition(kept.length < max, "請稍後重試", 429);
    kept.push(now);
    rates.set(key, kept);
  };
  if (rates.size >= 512) for (const [key, times] of rates) if (times.at(-1)! <= now - 60_000) rates.delete(key);
  window(category, 120);
  // Info: (20261228 - Luphia) 由路由固定階段，兩批建置和兩批設定可連續確認，整站共用上限不變。
  window(hashOf(phase ? [category, ip, phase] : [category, ip]), 12);
}

function invitation(s: Store, id: string, origin: string) {
  const i = s.staffInvites?.[id];
  const by = i && s.staff?.[i.by];
  const target = i?.staffId && s.staff?.[i.staffId];
  requireCondition(i && !i.used && i.exp > Date.now() && i.origin === origin &&
    (i.recovery ? target && target.id === i.staffId && target.roles.includes("admin") &&
      s.activation?.recovery?.active && s.activation.recovery.serial === i.recovery && s.activation.recovery.target === target.id :
      by && by.active && by.roles.includes("admin") && by.sessionVersion === i.issuerVersion &&
      !s.activation?.recovery?.active && (!i.staffId || (target && target.active && i.staffId === by.id))), invalid, 401);
  return i;
}
const configId = () => hashOf([process.env.CAFECA_ADMIN_SETUP, process.env.KYC_REVIEW_TOKEN]);

export async function beginEnrollment(kind: Attempt["kind"], token: string, origin: string, name = "") {
  const now = Date.now();
  for (const [id, a] of attempts) if (a.expires <= now) attempts.delete(id);
  requireCondition(attempts.size < 256 && typeof token === "string" && token.length > 0 && token.length <= 1024, invalid, 401);
  const s = await read();
  const a: Attempt = {
    kind, origin, name: "", handle: randomToken(), operation: randomToken(), challenge: randomToken(),
    expires: now + 300_000, grant: "",
  };
  if (kind === "first") {
    const config = adminSetup();
    requireCondition(!Object.keys(s.staff ?? {}).length && !s.activation && config.state === "ready" &&
      config.accepts(token.trim()) && (!guarded() || emptyForOpening(s)), invalid, 401);
    requireCondition(typeof name === "string" && name.trim().length && name.trim().length <= 40 &&
      !/[\x00-\x1f\x7f]/.test(name), "請填寫 1 至 40 字的姓名");
    a.name = name.trim();
    a.grant = config.serial ?? configId();
    a.expires = Math.min(a.expires, config.expiresAt ?? Infinity);
  } else {
    a.invite = hashOf(token.trim());
    const inv = invitation(s, a.invite, origin);
    a.name = inv.name;
    a.grant = hashOf(inv);
    a.expires = Math.min(a.expires, inv.exp);
  }
  env.sessionSecret();
  const nonce = randomToken();
  attempts.set(hashOf(nonce), a);
  return { nonce, publicOptions: { name: a.name, handle: a.handle, challenge: a.challenge, expiresAt: a.expires } };
}

function take(nonce: string, origin: string) {
  const id = hashOf(nonce);
  const a = attempts.get(id);
  attempts.delete(id);
  requireCondition(a && a.origin === origin && Date.now() < a.expires, invalid, 410);
  return a;
}

export async function checkRegistration(nonce: string, origin: string, response: RegistrationResponseJSON) {
  const a = take(nonce, origin);
  requireCondition(!a.passkey, invalid, 409);
  a.passkey = await registeredKey(response, a.origin, a.challenge, a.handle);
  uniqueKey(await read(), a.passkey);
  requireCondition(Date.now() < a.expires, invalid, 410);
  a.challenge = randomToken();
  const rotated = randomToken();
  attempts.set(hashOf(rotated), a);
  return {
    nonce: rotated,
    publicOptions: { challenge: a.challenge, credentialId: a.passkey.credentialId, expiresAt: a.expires },
  };
}

// Info: (20261225 - Luphia) 登記、測試登入和最後寫入分開。首次認領與邀請只能在同一把資料鎖內各成功一次。
export function retryConfirmation(nonce: string, origin: string) {
  const a = take(nonce, origin);
  requireCondition(a.passkey, invalid, 409);
  a.challenge = randomToken();
  const rotated = randomToken();
  attempts.set(hashOf(rotated), a);
  return { nonce: rotated, publicOptions: {
    challenge: a.challenge, credentialId: a.passkey.credentialId, expiresAt: a.expires,
  } };
}

export async function finishEnrollment(nonce: string, origin: string, proof: Assertion) {
  const a = take(nonce, origin);
  const pk = a.passkey;
  requireCondition(pk, invalid, 409);
  await verifyStaffProof(pk, proof, a.origin, a.challenge);
  const st = await update(s => {
    const now = Date.now();
    requireCondition(now < a.expires, invalid, 410);
    uniqueKey(s, pk);
    pk.verifiedAt = now;
    let created: Staff;
    const fresh = (): Staff => ({
      id: "st" + randomToken().slice(0, 16), name: a.name, active: true, createdBy: "bootstrap",
      passkeys: [pk], roles: ["admin"], createdAt: now, sessionVersion: 1,
    });
    if (a.kind === "first") {
      const config = adminSetup();
      requireCondition(config.state === "ready" && (config.serial ?? configId()) === a.grant &&
        !s.activation && !Object.keys(s.staff ?? {}).length && (!guarded() || emptyForOpening(s)), invalid, 409);
      created = fresh();
      if (guarded()) s.activation = { claimed: { serial: a.grant, operation: a.operation, staff: created.id, at: now } };
    } else {
      const inv = invitation(s, a.invite!, origin);
      requireCondition(hashOf(inv) === a.grant, invalid, 409);
      if (inv.staffId) {
        created = s.staff![inv.staffId];
        if (inv.recovery) {
          created.passkeys = [pk];
          created.active = true;
          s.activation!.recovery!.active = false;
        }
        else created.passkeys.push(pk);
        created.sessionVersion = (created.sessionVersion ?? 0) + 1;
      } else {
        created = { ...fresh(), roles: [...inv.roles], createdBy: inv.by };
      }
      inv.used = true;
    }
    created.lastLoginAt = now;
    (s.staff ??= {})[created.id] = created;
    if (s.activation) (s.activation.audit ??= []).push({
      operation: a.operation, staff: created.id, action: a.kind === "first" ? "staff.bootstrap" : s.staffInvites?.[a.invite!]?.recovery ? "staff.recover" : "staff.join", at: now,
    });
    return created;
  });
  if (guarded()) await flushEnrollmentAudit();
  else await writeAudit({ who: "staff:" + st.id, action: a.kind === "first" ? "staff.bootstrap" : "staff.join", staff: st.id });
  return st;
}

export async function flushEnrollmentAudit() {
  if (!(await read()).activation?.audit?.length) return;
  await update(async s => {
    if (!s.activation?.audit?.length) return;
    const previous = await readAuditEntries();
    for (const item of s.activation.audit) {
      if (!previous.some(e => e.operation === item.operation))
        await writeAudit({ who: "staff:" + item.staff, ...item });
    }
    s.activation.audit = [];
  });
}

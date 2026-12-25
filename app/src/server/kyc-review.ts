import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { randomToken, verifyStaffProof, type Assertion } from "./activation/passkey";
import { guarded, hashOf, requireCondition, station } from "./activation/trust";
import { currentApprover, type StaffIntent } from "./activation/intent";
import { frozen } from "./data-root";
import { writeAudit } from "./audit";
import { adminSetup } from "./admin-setup";
import { env } from "./env";
import { HttpError } from "./session";
import { read, update, type Staff, type StaffRole } from "./store";

/**
 * Info: (20260929 - Luphia)
 * 管理後台人員（規格 §16.6 P3-A3）：每人一個帳號、以 Passkey 登入，稽核紀錄的「誰」是已驗證的人員帳號。
 *
 * - 角色：admin（人員與依賴方管理）、kyc（KYC 與法人複核）、disclosure（資料調閱核准）、limits（交易額度）、audit（稽核紀錄唯讀）
 * - 第一位管理者：後台尚無人員時，以限時註冊碼建立並實測登入。人員停用不會重新開放註冊。
 * - 其他人員：admin 發邀請碼（15 分鐘、一次性），受邀者在自己的裝置建立 Passkey
 * - 每次請求都重新讀取人員狀態，停用或調整角色立即生效
 */

export const ROLES: StaffRole[] = ["admin", "kyc", "disclosure", "limits", "audit"];
export const ROLE_LABEL: Record<StaffRole, string> = {
  admin: "人員與依賴方管理",
  kyc: "KYC 與法人複核",
  disclosure: "資料調閱核准",
  limits: "交易額度",
  audit: "稽核紀錄（唯讀）",
};

const COOKIE = "cafeca_staff";
const INVITE_TTL = 900_000;
const key = () => new TextEncoder().encode(env.sessionSecret() + ":staff");

/** Info: (20260929 - Luphia) 稽核與畫面上顯示的人員身分：姓名＋帳號 id（同名也分得開） */
export const whoOf = (s: Pick<Staff, "id" | "name">) => `${s.name}（${s.id}）`;

function cleanRoles(roles: unknown): StaffRole[] {
  const r = [...new Set(Array.isArray(roles) ? roles : [])].filter((x): x is StaffRole => ROLES.includes(x as StaffRole));
  if (!r.length || !Array.isArray(roles) || r.length !== roles.length) throw new HttpError(400, "請指定有效且不重複的角色");
  return r;
}

export const usableAdmins = (s: Record<string, Staff>) => Object.values(s)
  .filter(x => x.active && x.roles.includes("admin") && x.passkeys.some(k => !guarded() || !!k.verifiedAt));
const initialized = (staff?: Record<string, Staff>) => !!staff && Object.keys(staff).length > 0;

export async function startStaffSession(st: Staff, origin: string, credentialId: string) {
  const jwt = await new SignJWT({ sid: st.id, version: st.sessionVersion ?? 0, origin, kid: hashOf(credentialId) })
    .setProtectedHeader({ alg: "HS256" }).setAudience("cafeca-staff").setJti(randomToken())
    .setIssuedAt().setExpirationTime("8h").sign(key());
  (await cookies()).set(COOKIE, jwt, { httpOnly: true, sameSite: "strict", secure: origin.startsWith("https:"), path: "/", maxAge: 8 * 3600 });
  return publicStaff(st);
}

export async function staffStatus() {
  if (frozen()) return { bootstrap: false, setup: "recovery" as const };
  const s = await read();
  if (initialized(s.staff) || s.activation) {
    const ok = !s.activation?.recovery?.active && (!guarded() || !!s.activation?.claimed) && usableAdmins(s.staff ?? {}).length > 0;
    return { bootstrap: false, setup: ok ? "complete" as const : "recovery" as const };
  }
  const config = adminSetup();
  if (config.state !== "ready") return { bootstrap: false, setup: config.state };
  return { bootstrap: true, setup: config.state, expiresAt: config.expiresAt };
}

export type AdminSetupStatus = Awaited<ReturnType<typeof staffStatus>>;

/** Info: (20261220 - Luphia) 預檢不建立帳號。正式寫入時在同一把資料鎖內再驗證人員、註冊碼與效期。 */
async function verifyBootstrap(staff: Record<string, Staff> | undefined, token: string) {
  if (initialized(staff)) throw new HttpError(409, "後台已完成設定，請使用 Passkey 登入或向管理員索取邀請");
  const config = adminSetup();
  if (config.state === "expired") throw new HttpError(410, "註冊碼已過期，請洽網站部署者重新產生");
  if (config.state !== "ready") throw new HttpError(503, "網站尚未開放管理員註冊，請洽網站部署者");
  if (!config.accepts(token)) {
    await writeAudit({ who: "anonymous", action: "staff.bootstrap.fail" });
    throw new HttpError(401, "註冊碼不正確，請確認網站與註冊碼");
  }
  env.sessionSecret();
}

export async function checkBootstrap(token: string) {
  await verifyBootstrap((await read()).staff, token);
  return { ok: true };
}

export type StaffChange = {
  action?: string; name?: string; roles?: unknown; staffId?: string; active?: boolean; credentialId?: string;
};

export async function inviteStaff(intent: StaffIntent, p: StaffChange) {
  const code = randomToken();
  const target = await update(async s => {
    const by = await currentApprover(s, intent, "staff", p);
    const staffId = p.staffId;
    requireCondition(staffId === undefined || staffId === by.id, "僅可為自己新增備援裝置，遺失請走復原流程", 403);
    const name = staffId ? by.name : typeof p.name === "string" ? p.name.trim() : "";
    requireCondition(name && name.length <= 40 && !/[\x00-\x1f\x7f]/.test(name), "請填寫 1 至 40 字的姓名");
    const roles = staffId ? by.roles : cleanRoles(p.roles);
    if (guarded() && !staffId && roles.some(r => r !== "admin"))
      (await import("./activation/approval")).approvedOperator(s, by);
    const exp = Date.now() + INVITE_TTL;
    s.staffInvites ??= {};
    for (const [k, v] of Object.entries(s.staffInvites))
      if (v.exp <= Date.now() || v.used || (staffId && staffId === v.staffId && !v.recovery)) delete s.staffInvites[k];
    s.staffInvites[hashOf(code)] = {
      name, roles, staffId, by: by.id, exp, used: false, origin: intent.origin, issuerVersion: by.sessionVersion,
    };
    return { by, staffId, roles, exp };
  });
  await writeAudit({ who: whoOf(target.by), action: target.staffId ? "staff.invite.key" : "staff.invite", roles: target.roles, staff: target.staffId });
  return { code, expiresAt: target.exp };
}

export async function staffLogin(origin: string, challenge: string, a: Assertion) {
  const st = await update(async s => {
    const user = Object.values(s.staff ?? {}).find(x => x.passkeys.some(k => k.credentialId === a.credentialId));
    const pk = user?.passkeys.find(k => k.credentialId === a.credentialId);
    requireCondition(!s.activation?.recovery?.active && user?.active && pk && (!guarded() || (s.activation?.claimed && pk.verifiedAt)), "Passkey 驗證未通過", 401);
    await verifyStaffProof(pk, a, origin, challenge);
    user.lastLoginAt = Date.now();
    return user;
  });
  await writeAudit({ who: whoOf(st), action: "login", staff: st.id });
  return startStaffSession(st, origin, a.credentialId);
}

export async function staffLogout() {
  (await cookies()).delete(COOKIE);
}

export async function staffSession() {
  const t = (await cookies()).get(COOKIE)?.value;
  if (!t || frozen()) return null;
  try {
    const { payload } = await jwtVerify(t, key(), { audience: "cafeca-staff", algorithms: ["HS256"] });
    const s = await read();
    const st = s.staff?.[String(payload.sid)];
    const expected = guarded() ? station().origin : process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
    if (s.activation?.recovery?.active || !st?.active || !payload.jti || typeof payload.origin !== "string" || (expected && payload.origin !== expected) ||
      (guarded() && !s.activation?.claimed) || payload.version !== (st.sessionVersion ?? 0) ||
      !st.passkeys.some(k => hashOf(k.credentialId) === payload.kid && (!guarded() || k.verifiedAt))) return null;
    return { staff: st, session: payload.jti, origin: payload.origin };
  } catch { return null; }
}

export async function currentStaff(): Promise<Staff | null> {
  return (await staffSession())?.staff ?? null;
}

/** Info: (20260929 - Luphia) 需要指定角色之一（admin 不自動擁有其他角色，雙人覆核與職能分離才有意義） */
export async function requireStaff(...roles: StaffRole[]): Promise<Staff> {
  const st = await currentStaff();
  if (!st) throw new HttpError(401, "請先以 Passkey 登入管理後台");
  if (roles.length && !roles.some((r) => st.roles.includes(r))) throw new HttpError(403, `需要以下角色之一：${roles.map((r) => ROLE_LABEL[r]).join("、")}`);
  return st;
}

/** Info: (20260929 - Luphia) 相容舊呼叫：回傳稽核用的人員身分字串 */
export async function requireReviewer(...roles: StaffRole[]): Promise<string> {
  return whoOf(await requireStaff(...roles));
}

export function publicStaff(s: Staff) {
  return {
    id: s.id,
    name: s.name,
    who: whoOf(s),
    roles: s.roles,
    active: s.active,
    createdAt: s.createdAt,
    createdBy: s.createdBy,
    lastLoginAt: s.lastLoginAt ?? null,
    passkeys: s.passkeys.map((k) => ({ credentialId: k.credentialId, label: k.label, addedAt: k.addedAt, lastUsedAt: k.lastUsedAt ?? null })),
  };
}

// Info: (20260929 - Luphia) ───────────────────────── 人員管理 ─────────────────────────

export async function listStaff() {
  return Object.values((await read()).staff ?? {})
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicStaff);
}

export async function manageStaff(intent: StaffIntent, b: StaffChange) {
  if (!b.staffId) throw new HttpError(400, "缺少 staffId");
  const id = b.staffId;
  let detail: Record<string, unknown> = {};
  const by = await update(async s => {
    const actor = await currentApprover(s, intent, "staff", b);
    const st = s.staff?.[id];
    if (!st || st.id !== id) throw new HttpError(404, "找不到人員");
    if (b.action === "roles") {
      const roles = cleanRoles(b.roles);
      requireCondition(st.id !== actor.id, "不可自行調整角色", 403);
      if (guarded() && roles.some(r => !st.roles.includes(r))) (await import("./activation/approval")).approvedOperator(s, actor);
      if (st.roles.includes("admin") && !roles.includes("admin") && usableAdmins(s.staff!).length <= 1 && st.active) throw new HttpError(409, "不能移除最後一位管理者");
      detail = { from: st.roles, to: roles };
      st.roles = roles;
    } else if (b.action === "active") {
      if (typeof b.active !== "boolean") throw new HttpError(400, "active 必須是 true 或 false");
      if (!b.active && st.roles.includes("admin") && usableAdmins(s.staff!).length <= 1 && st.active) throw new HttpError(409, "不能停用最後一位管理者");
      st.active = b.active;
      detail = { active: b.active };
    } else if (b.action === "removeKey") {
      if (st.passkeys.length <= 1) throw new HttpError(409, "至少保留一把 Passkey；要停止使用請停用帳號");
      const before = st.passkeys.length;
      st.passkeys = st.passkeys.filter((k) => k.credentialId !== b.credentialId);
      if (st.passkeys.length === before) throw new HttpError(404, "找不到這把 Passkey");
      detail = { remaining: st.passkeys.length };
    } else throw new HttpError(400, "action 必須是 roles、active 或 removeKey");
    requireCondition(usableAdmins(s.staff!).length > 0, "須保留至少一位可登入的管理員", 409);
    st.sessionVersion = (st.sessionVersion ?? 0) + 1;
    for (const i of Object.values(s.staffInvites ?? {})) if (i.by === id || i.staffId === id) i.used = true;
    return actor;
  });
  await writeAudit({ who: whoOf(by), action: `staff.${b.action}`, staff: id, ...detail });
}

/** Info: (20260929 - Luphia) 稽核紀錄：寫入 hash-chained 的 data/audit/audit.jsonl（見 server/audit.ts） */
export async function audit(e: Record<string, unknown>) {
  const { who, action, ...rest } = e as { who?: string; action?: string };
  await writeAudit({ who: String(who ?? "system"), action: String(action ?? "unknown"), ...rest });
}

import "server-only";
import { actionBody } from "../authorization";
import { staffSession } from "../kyc-review";
import { clientIp } from "../ratelimit";
import { read, update, type Staff, type Store } from "@/server/store";
import { type AdminPhase, throttle } from "./enrollment";
import { newProof, siteOrigin, takeProof, verifyStaffProof, type Assertion } from "./passkey";
import { guarded, hashOf, requireCondition, webDeployment } from "./trust";

const scopes = ["staff", "activation", "relying-party", "client", "borg", "borg-operations", "accounts", "agents", "audit", "chain", "handles", "maintenance", "site"];
type Actor = { staff: Staff; session: string; origin: string };
export type StaffIntent = Actor & { nonce: string; proof: Assertion };
export const webAction = (sessionPin: string, origin: string, payload: unknown) =>
  hashOf(["web-v1", sessionPin, origin, "activation", payload]);

export const staffAction = (actor: Actor, scope: string, payload: unknown) =>
  scope === "activation" && (payload as { topic?: string })?.topic === "deploy" && webDeployment() ?
    webAction(hashOf(actor.session), actor.origin, payload) : hashOf(["admin", actor.session, actor.origin, scope, payload]);

export async function adminRequest(req: Request, phase: AdminPhase = "preview") {
  const origin = siteOrigin(req);
  const actor = await staffSession();
  requireCondition(actor && actor.staff.roles.includes("admin") && actor.origin === origin, "請由本站管理員登入", 403);
  throttle(clientIp(req), "authorize", phase);
  const b = await actionBody(req, 524_288);
  requireCondition(typeof b.scope === "string" && scopes.includes(b.scope) &&
    b.payload && typeof b.payload === "object" && !Array.isArray(b.payload), "操作格式不符");
  const input = b.payload as Record<string, unknown>;
  const payload = b.scope === "activation" ? (await import("./delivery")).resolveDelivery(input) : input;
  return { actor, scope: b.scope, payload, body: b };
}

export async function issueStaffIntent(req: Request) {
  const { actor, scope, payload } = await adminRequest(req, "challenge");
  const used = scope === "borg-operations" && payload.action === "confirm" ?
    (await read()).borgOperations?.pending?.key :
    scope === "activation" && payload.action === "check-keys" ?
    (await import("./web-rehearsal")).rehearsalExclusion(payload, actor.staff) :
    scope === "activation" && typeof payload.proposal === "string" ?
    Object.values((await read()).activation?.pending ?? {})
      .find(p => p.id === payload.proposal && p.author === actor.staff.id)?.key :
    scope === "client" && payload.action === "confirm" && typeof payload.proof === "string" ?
      (await import("@/server/federation/clients")).challengeCredential(payload.proof, actor.staff.id) : undefined;
  return { ...newProof(actor.origin, staffAction(actor, scope, payload), actor.staff),
    credentials: actor.staff.passkeys.filter(k => (!guarded() || k.verifiedAt) && hashOf(k.credentialId) !== used).map(k => k.credentialId) };
}

export async function readIntent(req: Request, expected: string) {
  const { actor, scope, payload, body } = await adminRequest(req, "confirmation");
  requireCondition(scope === expected && typeof body.nonce === "string" && body.proof, "請重新確認操作", 403);
  return { intent: { ...actor, nonce: body.nonce, proof: body.proof as Assertion }, payload };
}

// Info: (20261225 - Luphia) 在同一把資料鎖內核對人員、角色、憑證、版本、登入工作階段與整份操作內容。
export async function currentApprover(s: Store, intent: StaffIntent, scope: string, payload: unknown) {
  const actor = s.staff?.[intent.staff.id];
  requireCondition(actor?.active && actor.roles.includes("admin") && actor.sessionVersion === intent.staff.sessionVersion &&
    (!guarded() || s.activation?.claimed), "人員權限已變更", 403);
  if (scope === "borg-operations") {
    requireCondition(s.activation?.claimed.staff === actor.id && guarded(), "BORG_ADMIN_REQUIRED", 403);
    const { borgBinding } = await import("../borg/authority");
    borgBinding(s);
  } else if (guarded() && scope !== "staff" && scope !== "activation") {
    const stop = (payload as { action?: unknown }).action === "disable" && (scope === "client" || scope === "borg");
    if (!stop) (await import("./approval")).approvedOperator(s, actor, scope === "client" ? payload as { action?: unknown } : undefined);
  }
  const challenge = takeProof(intent.nonce, intent.origin, staffAction(intent, scope, payload), actor);
  const key = actor.passkeys.find(k => k.credentialId === intent.proof?.credentialId);
  requireCondition(key && (!guarded() || key.verifiedAt), "請使用本人的管理憑證", 403);
  await verifyStaffProof(key, intent.proof, intent.origin, challenge);
  return actor;
}

// Info: (20261225 - Luphia) 既有管理操作共用相同的工作階段及限次挑戰。業務操作另依原規則檢查狀態及記錄稽核。
export async function confirmAdminAction(req: Request, scope: string) {
  const { intent, payload } = await readIntent(req, scope);
  const actor = await update(s => currentApprover(s, intent, scope, payload));
  return { actor, payload };
}

import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getAddress, type Address, type Hex } from "viem";
import type { Purpose } from "@/lib/authorization";
import { HttpError } from "./http-error";
import { directoryOf } from "./passkey-auth/key-directory";
import type { Store } from "./store";

export type Actor = { address: Address; sid: string; keyId: Hex };
export type WebSession = Actor & { createdAt: number; expiresAt: number };
export type SecurityEvent = { at: number; kind: Purpose; ref: string; keyId: Hex };

export const opaqueId = () => randomBytes(24).toString("base64url");
export const sessionSeconds = 7 * 86400;

export function closing(s: Store, account: string, now = Date.now()) {
  const d = s.accountDeletions?.[account.toLowerCase()];
  return d?.status === "scheduled" && !!d.closingAt && d.closingAt + 300_000 > now;
}

export function usableKey(s: Store, account: string, kid: string) {
  const id = account.toLowerCase(), k = kid.toLowerCase();
  if (s.identities?.[id]?.closedAt || closing(s, id) || s.lostCredentials?.[id]?.[k]) return null;
  const local = s.identityKeys?.[id]?.[k];
  if (local) return local.revokedAt ? null : local;
  return directoryOf(s)[id]?.[k] ?? null;
}

export function accessVersion(s: Store, address: string) {
  return s.accessVersions?.[address.toLowerCase()] ?? 0;
}

export function checkSession(s: Store, a: Actor, now = Date.now()) {
  const live = s.webSessions?.[a.sid];
  if (!live || live.address !== a.address || live.keyId !== a.keyId || live.expiresAt <= now ||
      !usableKey(s, a.address, a.keyId)) throw new HttpError(401, "登入已失效，請使用有效的 Passkey 重新登入");
  return live;
}

export function forgetSession(s: Store, sid: string) {
  if (s.webSessions) delete s.webSessions[sid];
  for (const [id, item] of Object.entries(s.actionChallenges ?? {})) {
    if (item.sid === sid) delete s.actionChallenges![id];
  }
}

export function startSession(s: Store, address: Address, keyId: Hex, loginProof: string, now = Date.now()): WebSession {
  address = getAddress(address);
  const kid = keyId.toLowerCase() as Hex;
  if (!loginProof || !usableKey(s, address, kid)) throw new HttpError(401, "裝置已失效，請重新登入");
  const sessions = s.webSessions ??= {};
  const proofs = s.usedLoginProofs ??= {};
  for (const [id, exp] of Object.entries(proofs)) if (exp <= now) delete proofs[id];
  const digest = createHash("sha256").update(loginProof).digest("hex");
  if (proofs[digest]) throw new HttpError(409, "登入挑戰已使用，請重新驗證");
  proofs[digest] = now + 15 * 60_000;
  for (const entry of Object.values(sessions)) if (entry.expiresAt <= now) forgetSession(s, entry.sid);
  const current = Object.values(sessions).filter(x => x.address === address).sort((a, b) => a.createdAt - b.createdAt);
  for (const old of current.slice(0, Math.max(0, current.length - 19))) forgetSession(s, old.sid);
  const sid = opaqueId();
  return sessions[sid] = { sid, address, keyId: kid, createdAt: now, expiresAt: now + sessionSeconds * 1000 };
}

export function recordSecurityEvent(s: Store, actor: Pick<Actor, "address" | "keyId">, kind: Purpose, ref: string) {
  const key = actor.address.toLowerCase();
  const events = (s.securityEvents ??= {})[key] ??= [];
  events.unshift({ at: Date.now(), kind, ref, keyId: actor.keyId });
  events.splice(100);
}

export function removePrivateDevice(s: Store, account: string) {
  const key = account.toLowerCase();
  if (s.privateDevices) delete s.privateDevices[key];
  for (const [id, r] of Object.entries(s.privateRooms ?? {})) {
    if (r.members.includes(key)) delete s.privateRooms![id];
  }
}

export function cancelAgentInvites(s: Store, account: string, agent: string) {
  for (const inv of Object.values(s.chatInvites ?? {})) {
    if (inv.kind === "agent" && inv.from === agent && inv.to === account && inv.status === "pending") {
      inv.status = "cancelled";
      inv.respondedAt = Date.now();
    }
  }
}

// Info: (20261224 - Luphia) 代表權變更後保留代理登記及既有證據。新代表必須換鑰，用戶也需重新同意。
export function suspendCorporateAgents(s: Store, company: string) {
  const ids = new Set<string>();
  for (const agent of Object.values(s.aiAgents ?? {})) {
    if (agent.entity !== company.toLowerCase() || agent.status === "revoked") continue;
    ids.add(agent.id);
    agent.needsRotation = true;
    if (agent.status === "active") {
      agent.status = "disabled";
      agent.statusAt = Date.now();
      agent.statusReason = "負責機構代表權變更";
    }
  }
  if (!ids.size) return;
  for (const c of Object.values(s.aiAgentConnections ?? {})) {
    if (!ids.has(c.agentId)) continue;
    c.revokedAt ??= Date.now();
    c.updatedAt = Date.now();
    delete c.chatGrant;
    cancelAgentInvites(s, c.account, c.agentId);
  }
  for (const [id, grant] of Object.entries(s.aiAgentGrants ?? {})) {
    if (ids.has(grant.agentId)) delete s.aiAgentGrants![id];
  }
}

// Info: (20261224 - Luphia) 撤銷憑證時一併清除對應的登入，所有未送出的敏感核准須重新確認。
export function invalidateKey(s: Store, account: string, keyId: string) {
  const id = account.toLowerCase();
  if (s.privateDevices?.[id]?.keyId === keyId.toLowerCase()) removePrivateDevice(s, id);
  for (const c of Object.values(s.aiAgentConnections ?? {})) {
    if (c.account !== id) continue;
    c.revokedAt ??= Date.now();
    c.updatedAt = Date.now();
    delete c.chatGrant;
    cancelAgentInvites(s, id, c.agentId);
  }
  (s.accessVersions ??= {})[id] = accessVersion(s, account) + 1;
  for (const session of Object.values(s.webSessions ?? {})) {
    if (session.address.toLowerCase() === id && session.keyId === keyId.toLowerCase()) forgetSession(s, session.sid);
  }
  for (const [ref, item] of Object.entries(s.actionChallenges ?? {})) {
    if (item.address.toLowerCase() === id) delete s.actionChallenges![ref];
  }
}

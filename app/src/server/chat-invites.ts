import "server-only";
import { randomBytes } from "crypto";
import { getAddress, isAddress, type Address } from "viem";
import { chatEnabledFor, consentTarget } from "./agents";
import { checkSession, opaqueId, removePrivateDevice, type Actor } from "./access";
import { inviteFields } from "@/lib/agent-consent";
import type { Proof } from "@/lib/authorization";
import { insist, takeAction } from "./authorization";
import { writeAudit } from "./audit";
import { HttpError } from "./session";
import { read, update, type ChatInvite, type Store } from "./store";

/**
 * Info: (20261211 - Luphia)
 * 聊天邀請與聯絡人（服務條款 2027-01 第五條第 4 項；開發計劃 C2）
 * - 其他用戶要和你聊天或通話，需先送出邀請並經你同意；拒絕時不通知對方（對方一直顯示等待中，直到 30 天到期）
 * - 同意後雙方成為「可以通話的對象」；聊天室在任一方第一次開啟時建立
 * - 既有聊天室的雙方自動視為聯絡人
 * - 智能代理新增對話權限時，另需用戶以 Passkey 核准。AGENT_CHAT=0 可關閉。
 */
export const INVITE = {
  days: 30,
  cooldownDays: 7,
  perDay: 20,
  pending: 50,
  noteMax: 100,
  keepDays: 30,
} as const;
const DAY = 86_400_000;
const lc = (a: string) => a.toLowerCase();
export const pairKey = (a: string, b: string) => [lc(a), lc(b)].sort().join("|");
/** Info: (20261211 - Luphia) 智能代理的「對話」權限（第二期，2026-12-11 已公告）：預設開啟，AGENT_CHAT=0 可關閉 */
export const agentChatEnabled = () => process.env.AGENT_CHAT !== "0";

function roomBetween(s: Store, a: string, b: string) {
  return Object.values(s.dropHereRooms ?? {}).some((r) => {
    const m = r.members.map(lc);
    return m.includes(lc(a)) && m.includes(lc(b)) && lc(a) !== lc(b);
  });
}

export function isContact(s: Store, a: string, b: string) {
  return !!s.chatContacts?.[pairKey(a, b)] || roomBetween(s, a, b);
}

function addContact(s: Store, a: string, b: string, source: "invite" | "room") {
  s.chatContacts ??= {};
  if (s.chatContacts[pairKey(a, b)]?.source === "invite") return;
  s.chatContacts[pairKey(a, b)] = { a: lc(a), b: lc(b), createdAt: Date.now(), source };
}

/** Info: (20261211 - Luphia) 到期與清理：等待中超過期限 → expired；已回應或到期 30 天後刪除 */
function tidy(s: Store, now = Date.now()) {
  for (const [id, x] of Object.entries(s.chatInvites ?? {})) {
    if (x.status === "pending" && x.expiresAt <= now) {
      x.status = "expired";
      x.respondedAt = x.expiresAt;
    }
    if (x.status !== "pending" && (x.respondedAt ?? x.createdAt) < now - INVITE.keepDays * DAY) delete s.chatInvites![id];
  }
}

const cleanNote = (v: unknown) =>
  typeof v === "string"
    ? [...v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()].slice(0, INVITE.noteMax).join("") || undefined
    : undefined;

/** Info: (20261211 - Luphia) 送出邀請。已經是聯絡人時回 contact；對方也邀請過我時直接成為聯絡人 */
export async function sendInvite(me: Address, peerInput: string, note?: unknown): Promise<{ status: "sent" | "contact" | "accepted"; peer: Address; invite?: string }> {
  if (!isAddress(peerInput)) throw new HttpError(400, "對方地址錯誤");
  const peer = getAddress(peerInput);
  if (lc(peer) === lc(me)) throw new HttpError(400, "不能邀請自己");
  const text = cleanNote(note);
  const r = await update((s) => {
    tidy(s);
    if (!s.identities?.[lc(peer)] || s.identities[lc(peer)].closedAt) throw new HttpError(404, "找不到這個身分");
    if (s.chatBlocks?.[lc(me)]?.[lc(peer)]) throw new HttpError(409, "你已封鎖這位用戶，解除封鎖後才能邀請");
    if (s.chatContacts?.[pairKey(me, peer)]?.source === "invite") return { status: "contact" as const };
    s.chatInvites ??= {};
    const all = Object.values(s.chatInvites);
    // Info: (20261211 - Luphia) 對方也邀請過我（我沒有封鎖對方時）：直接成為聯絡人
    const reverse = all.find((x) => x.kind === "user" && x.status === "pending" && lc(x.from) === lc(peer) && lc(x.to) === lc(me));
    if (reverse && !reverse.muted && !s.chatBlocks?.[lc(peer)]?.[lc(me)]) {
      reverse.status = "accepted";
      reverse.respondedAt = Date.now();
      addContact(s, me, peer, "invite");
      return { status: "accepted" as const, invite: reverse.id };
    }
    const mine = all.filter((x) => x.kind === "user" && lc(x.from) === lc(me));
    // Info: (20261211 - Luphia) 被拒絕但還沒到期的邀請，對邀請者來說仍是「等待中」（不透露對方拒絕）
    if (mine.some((x) => (x.status === "pending" || (x.status === "declined" && x.expiresAt > Date.now())) && lc(x.to) === lc(peer)))
      throw new HttpError(409, "已經送出邀請，等待對方回應");
    // Info: (20261211 - Luphia) 冷卻期：被拒絕、取消或到期後 7 天內不能再邀請同一位（不透露是哪一種）
    if (mine.some((x) => lc(x.to) === lc(peer) && x.status !== "pending" && x.status !== "accepted" && (x.respondedAt ?? 0) > Date.now() - INVITE.cooldownDays * DAY))
      throw new HttpError(429, `暫時無法再邀請這位用戶，請 ${INVITE.cooldownDays} 天後再試`);
    if (mine.filter((x) => x.createdAt > Date.now() - DAY).length >= INVITE.perDay) throw new HttpError(429, `每天最多送出 ${INVITE.perDay} 則邀請`);
    if (mine.filter((x) => x.status === "pending").length >= INVITE.pending) throw new HttpError(429, `等待回應的邀請最多 ${INVITE.pending} 則，請先取消一些`);
    const id = `inv_${randomBytes(9).toString("base64url")}`;
    const muted = !!s.chatBlocks?.[lc(peer)]?.[lc(me)];
    s.chatInvites[id] = { id, kind: "user", from: lc(me), to: lc(peer), note: text, createdAt: Date.now(), expiresAt: Date.now() + INVITE.days * DAY, status: "pending", ...(muted ? { muted } : {}) };
    return { status: "sent" as const, invite: id };
  });
  if (r.status !== "contact") await writeAudit({ who: `user:${getAddress(me)}`, action: r.status === "sent" ? "chat.invite.send" : "chat.invite.accept", to: lc(peer), invite: r.invite });
  return { ...r, peer };
}

/** Info: (20261211 - Luphia) 智能代理的邀請（AGENT_CHAT=1 時由 MCP 工具 invite_chat 呼叫；呼叫端已確認連結有效） */
export async function sendAgentInvite(agentId: string, account: string, reason: string) {
  if (!agentChatEnabled()) throw new HttpError(403, "「對話」權限尚未開放");
  const note = cleanNote(reason);
  return update((s) => {
    tidy(s);
    s.chatInvites ??= {};
    const c = Object.values(s.aiAgentConnections ?? {}).find(y => y.agentId === agentId && y.account === lc(account));
    if (!chatEnabledFor(s, agentId) || !c || c.blockedAt || c.revokedAt || (c.expiresAt !== null && c.expiresAt <= Date.now()))
      throw new HttpError(403, "這個連結已失效");
    const all = Object.values(s.chatInvites).filter((x) => x.kind === "agent" && x.from === agentId && x.to === lc(account));
    if (all.some((x) => x.status === "pending")) throw new HttpError(409, "已經送出邀請，等待用戶回應");
    if (all.some((x) => x.status !== "accepted" && x.status !== "pending" && (x.respondedAt ?? 0) > Date.now() - INVITE.cooldownDays * DAY))
      throw new HttpError(429, `暫時無法再邀請這位用戶，請 ${INVITE.cooldownDays} 天後再試`);
    const id = `inv_${randomBytes(9).toString("base64url")}`;
    s.chatInvites[id] = { id, kind: "agent", from: agentId, to: lc(account), note, createdAt: Date.now(), expiresAt: Date.now() + INVITE.days * DAY, status: "pending" };
    return { invite: id, expires_at: new Date(s.chatInvites[id].expiresAt).toISOString() };
  });
}

const person = (s: Store, a: string) => {
  const addr = getAddress(a);
  return { address: addr, handle: s.profiles[addr]?.handle ?? null, linked: !!s.dropHere?.[addr] };
};

function agentInfo(s: Store, agentId: string, account?: string) {
  const a = s.aiAgents?.[agentId];
  if (!a) return { id: agentId, name: "已刪除的智能代理", company: "" };
  const e = s.entities?.[lc(a.entity)];
  return { id: a.id, name: a.name, company: e?.verified?.name ?? e?.displayName ?? "",
    target: account ? consentTarget(s, a, account) : undefined };
}

/** Info: (20261211 - Luphia) 聊天頁的「邀請」與「可以通話的對象」 */
export async function chatOverview(me: Address) {
  const s = await read();
  const now = Date.now();
  const key = lc(me);
  const live = (x: ChatInvite) => x.status === "pending" && x.expiresAt > now;
  const invites = Object.values(s.chatInvites ?? {});
  const incoming = invites
    .filter((x) => live(x) && x.to === key && !x.muted && (x.kind === "user" || agentChatEnabled()))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((x) => ({ id: x.id, kind: x.kind, note: x.note ?? null, createdAt: x.createdAt, expiresAt: x.expiresAt, ...(x.kind === "user" ? { user: person(s, x.from) } : { agent: agentInfo(s, x.from, key) }) }));
  // Info: (20261211 - Luphia) 我送出的：被拒絕的也顯示為等待中，直到到期（拒絕不通知邀請者）
  const outgoing = invites
    .filter((x) => (x.status === "pending" || x.status === "declined") && x.expiresAt > now && x.kind === "user" && x.from === key)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((x) => ({ id: x.id, user: person(s, x.to), note: x.note ?? null, createdAt: x.createdAt, expiresAt: x.expiresAt }));
  // Info: (20261211 - Luphia) 聯絡人：邀請同意的＋既有聊天室的對方
  const peers = new Set<string>();
  for (const c of Object.values(s.chatContacts ?? {})) if (c.a === key || c.b === key) peers.add(c.a === key ? c.b : c.a);
  for (const r of Object.values(s.dropHereRooms ?? {})) {
    const m = r.members.map(lc);
    if (m.includes(key)) for (const x of m) if (x !== key) peers.add(x);
  }
  const blocked = s.chatBlocks?.[key] ?? {};
  const users = [...peers]
    .filter((p) => s.identities?.[p] && !s.identities[p].closedAt && !blocked[p])
    .map((p) => person(s, p))
    .sort((a, b) => (a.handle ?? a.address).localeCompare(b.handle ?? b.address));
  const agents = agentChatEnabled()
    ? Object.values(s.aiAgentConnections ?? {})
        .filter((c) => c.account === key && c.scopes.includes("chat") && !c.revokedAt && !c.blockedAt && (!c.expiresAt || c.expiresAt > now))
        .map((c) => agentInfo(s, c.agentId))
    : [];
  return {
    incoming,
    outgoing,
    contacts: { users, agents },
    blocked: Object.keys(blocked).map((a) => person(s, a)),
    limits: { noteMax: INVITE.noteMax, days: INVITE.days },
  };
}

/** Info: (20261211 - Luphia) 同意、拒絕或封鎖。拒絕與封鎖都不通知對方 */
export async function respondInvite(me: Address, id: string, action: "accept" | "decline" | "block",
  auth?: { actor: Actor; origin: string; proof?: Proof }) {
  const key = lc(me);
  const x = await update((s) => {
    if (auth) {
      checkSession(s, auth.actor);
      insist(lc(auth.actor.address) === key, "請以本人的帳戶操作", 403);
    }
    tidy(s);
    const inv = s.chatInvites?.[id];
    if (!inv || inv.to !== key || inv.status !== "pending" || inv.muted) throw new HttpError(404, "找不到這則邀請，可能已經到期或被取消");
    inv.status = action === "accept" ? "accepted" : "declined";
    inv.respondedAt = Date.now();
    if (action === "accept" && inv.kind === "user") addContact(s, inv.from, inv.to, "invite");
    if (action === "accept" && inv.kind === "agent") {
      if (!agentChatEnabled()) throw new HttpError(403, "「對話」權限尚未開放");
      const c = Object.values(s.aiAgentConnections ?? {}).find((y) => y.agentId === inv.from && y.account === key && !y.revokedAt);
      if (!c || c.blockedAt || (c.expiresAt !== null && c.expiresAt <= Date.now()) || !chatEnabledFor(s, inv.from))
        throw new HttpError(404, "你已經沒有連結這個智能代理");
      insist(auth?.proof, "請以 Passkey 核准新增對話權限", 403);
      const target = consentTarget(s, s.aiAgents![inv.from], key);
      c.consentId = takeAction(s, auth.actor, auth.origin, "agent.chat", inviteFields(target, inv.id), auth.proof).ticket.id;
      c.chatGrant = opaqueId();
      if (!c.scopes.includes("chat")) c.scopes = [...c.scopes, "chat"];
      c.updatedAt = Date.now();
    }
    if (action === "block" && inv.kind === "user") {
      s.chatBlocks ??= {};
      (s.chatBlocks[key] ??= {})[inv.from] = Date.now();
      if (s.privateRooms) delete s.privateRooms[pairKey(key, inv.from)];
      // Info: (20261211 - Luphia) 對方其他等待中的邀請也不再顯示
      for (const y of Object.values(s.chatInvites ?? {})) if (y.kind === "user" && y.from === inv.from && y.to === key && y.status === "pending") y.muted = true;
    }
    return { ...inv };
  });
  await writeAudit({ who: `user:${getAddress(me)}`, action: `chat.invite.${action}`, invite: id, kind: x.kind, from: x.from });
  if (action === "block" && x.kind === "agent") {
    const { changeConnection } = await import("./agents");
    await changeConnection(me, x.from, "block");
  }
  return { status: x.status, kind: x.kind, ...(x.kind === "user" ? { peer: getAddress(x.from) } : { agent: x.from }) };
}

export async function cancelInvite(me: Address, id: string) {
  await update((s) => {
    const inv = s.chatInvites?.[id];
    // Info: (20261211 - Luphia) 被拒絕的邀請也可以取消（邀請者看到的是等待中）
    if (!inv || inv.kind !== "user" || inv.from !== lc(me) || (inv.status !== "pending" && inv.status !== "declined")) throw new HttpError(404, "找不到這則邀請");
    inv.status = "cancelled";
    inv.respondedAt = Date.now();
  });
  await writeAudit({ who: `user:${getAddress(me)}`, action: "chat.invite.cancel", invite: id });
  return { status: "cancelled" };
}

export async function unblock(me: Address, peerInput: string) {
  if (!isAddress(peerInput)) throw new HttpError(400, "地址錯誤");
  await update((s) => {
    delete s.chatBlocks?.[lc(me)]?.[lc(peerInput)];
  });
  await writeAudit({ who: `user:${getAddress(me)}`, action: "chat.unblock", peer: lc(peerInput) });
  return { ok: true };
}

/** Info: (20261211 - Luphia) 開聊天室前的檢查：雙方是聯絡人（或已有聊天室），而且我沒有封鎖對方 */
export async function requireContact(me: Address, peer: Address) {
  const s = await read();
  if (s.chatBlocks?.[lc(me)]?.[lc(peer)]) throw new HttpError(409, "你已封鎖這位用戶，解除封鎖後才能聊天");
  if (!isContact(s, me, peer)) throw new HttpError(409, "請先送出邀請，對方同意後才能聊天");
}

/** Info: (20261211 - Luphia) 待回應的邀請數（「聊天」徽章） */
export async function pendingInviteCount(me: Address) {
  const s = await read();
  const now = Date.now();
  return Object.values(s.chatInvites ?? {}).filter((x) => x.to === lc(me) && x.status === "pending" && x.expiresAt > now && !x.muted && (x.kind === "user" || agentChatEnabled())).length;
}

/** Info: (20261211 - Luphia) 帳號刪除：邀請、聯絡人與封鎖紀錄一併刪除 */
export function removeChatData(s: Store, account: string) {
  removePrivateDevice(s, account);
  const key = lc(account);
  let n = 0;
  for (const [id, x] of Object.entries(s.chatInvites ?? {}))
    if (x.from === key || x.to === key) {
      delete s.chatInvites![id];
      n++;
    }
  for (const [k, c] of Object.entries(s.chatContacts ?? {}))
    if (c.a === key || c.b === key) {
      delete s.chatContacts![k];
      n++;
    }
  if (s.chatBlocks?.[key]) {
    delete s.chatBlocks[key];
    n++;
  }
  for (const b of Object.values(s.chatBlocks ?? {})) delete b[key];
  return n;
}

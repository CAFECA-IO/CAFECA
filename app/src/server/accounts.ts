import "server-only";
import { getAddress, type Address } from "viem";
import { writeAudit } from "./audit";
import { removeAgentData } from "./agents";
import { closing, forgetSession, removePrivateDevice } from "./access";
import { openDocument } from "./document-storage";
import { liveGrant } from "./mandate";
import { removeSystemNotices } from "./system-notices";
import { removeChatData } from "./chat-invites";
import { removePairs } from "./borg/pairing";
import { deleteDropHereAccount } from "./drophere";
import { maskEmail, notify } from "./email";
import { policy } from "./policy";
import { read, update, type AccountDeletion, type Store } from "./store";

/**
 * Info: (20261208 - Luphia)
 * 帳號生命週期（服務條款第八條「久未使用的帳號」）
 *
 * - 最後使用時間：登入、或已登入時使用 App（每 6 小時最多記錄一次）；沒有紀錄時以建立身分、新增裝置、同意條款、實名送件中最晚的時間推估
 * - 久未使用：超過 policy().account.inactiveDays（預設 365 天）
 * - 刪除分兩步：管理者「預定刪除」→ 寬限期（預設 30 天）內使用者登入即自動取消 → 期滿後管理者確認刪除
 * - 預定刪除時寄 Email 通知（只限已登記並驗證 Email 的使用者；未登記者無法事先通知）
 * - 刪除：身分停用（所有裝置金鑰失效、不能再登入）、移除代稱與個人檔案、聊天與檔案、票券；
 *   依隱私權告知需保存的資料（實名驗證紀錄、條款同意紀錄、資料調閱紀錄、稽核紀錄）保留，並記下帳號終止時間
 * - 鏈上的錢包合約無法刪除，鏈上只有公鑰與實名證明
 */

const DAY = 86_400_000;
const TOUCH_INTERVAL = 6 * 3600_000;

const g = globalThis as unknown as { cafecaAccounts?: { closed: Set<string> | null; touched: Map<string, number> } };
const mem = (g.cafecaAccounts ??= { closed: null, touched: new Map() });

async function closedSet(): Promise<Set<string>> {
  if (!mem.closed) {
    const s = await read();
    mem.closed = new Set(Object.entries(s.identities ?? {}).filter(([, i]) => i.closedAt).map(([k]) => k));
  }
  return mem.closed;
}

export async function isClosed(account: Address | string): Promise<boolean> {
  return (await closedSet()).has(account.toLowerCase());
}

/** Info: (20261208 - Luphia) 記錄使用時間；預定刪除中的帳號再次使用時自動取消刪除 */
export async function touchActivity(account: Address, force = false) {
  const k = account.toLowerCase();
  const now = Date.now();
  if (!force && now - (mem.touched.get(k) ?? 0) < TOUCH_INTERVAL) return;
  mem.touched.set(k, now);
  const cancelled = await update((s) => {
    if (closing(s, k) || s.identities?.[k]?.closedAt) return false;
    s.accountActivity ??= {};
    s.accountActivity[k] = now;
    const d = s.accountDeletions?.[k];
    if (d?.status !== "scheduled") return false;
    d.status = "cancelled";
    d.cancelledAt = now;
    d.cancelledBy = "user";
    logEvent(s, k, "cancel", `user:${getAddress(account)}`, "使用者在寬限期內再次使用");
    return true;
  });
  if (cancelled) await writeAudit({ who: `user:${getAddress(account)}`, action: "account.deletion.cancel", account: k, reason: "使用者在寬限期內再次使用" });
}

type ActivitySource = "activity" | "created" | "device" | "terms" | "kyc";

/** Info: (20261208 - Luphia) 最後使用時間與依據 */
function lastActiveOf(s: Store, k: string): { at: number; source: ActivitySource } {
  const c: [number, ActivitySource][] = [
    [s.accountActivity?.[k] ?? 0, "activity"],
    [s.identities?.[k]?.createdAt ?? 0, "created"],
    [Math.max(0, ...Object.values(s.identityKeys?.[k] ?? {}).filter((x) => x.source !== "chain").map((x) => x.addedAt)), "device"],
    [Math.max(0, ...(s.termsConsents?.[k] ?? []).map((x) => x.at)), "terms"],
    [Math.max(0, ...kycCasesOf(s, k).map((x) => x.createdAt)), "kyc"],
  ];
  return c.reduce<{ at: number; source: ActivitySource }>((best, [at, source]) => (at > best.at ? { at, source } : best), { at: 0, source: "created" });
}

function kycCasesOf(s: Store, k: string) {
  const key = Object.keys(s.kyc ?? {}).find((x) => x.toLowerCase() === k);
  return key ? (s.kyc[key].cases ?? []) : [];
}

function profileOf(s: Store, k: string) {
  const key = Object.keys(s.profiles ?? {}).find((x) => x.toLowerCase() === k);
  return key ? s.profiles[key] : undefined;
}

export type AccountStatus = "active" | "inactive" | "scheduled" | "deleted";

function statusOf(s: Store, k: string, lastActive: number, now = Date.now()): AccountStatus {
  if (s.identities?.[k]?.closedAt) return "deleted";
  if (s.accountDeletions?.[k]?.status === "scheduled") return "scheduled";
  return now - lastActive >= policy().account.inactiveDays * DAY ? "inactive" : "active";
}

function rowOf(s: Store, k: string) {
  const ident = s.identities![k];
  const last = lastActiveOf(s, k);
  const cases = kycCasesOf(s, k);
  const del = s.accountDeletions?.[k];
  const status = statusOf(s, k, last.at);
  return {
    id: getAddress(ident.id),
    handle: profileOf(s, k)?.handle ?? null,
    createdAt: ident.createdAt,
    lastActiveAt: last.at,
    lastActiveSource: last.source,
    kyc: cases.some((c) => c.status === "approved") ? "approved" : cases.some((c) => c.status === "review" || c.status === "pending" || c.status === "processing") ? "pending" : "none",
    devices: Object.values(s.identityKeys?.[k] ?? {}).filter((x) => !x.revokedAt).length,
    chat: !!Object.keys(s.dropHere ?? {}).find((x) => x.toLowerCase() === k),
    email: !!s.emails?.[k],
    status,
    deletion: del
      ? {
          status: del.status,
          scheduledAt: del.scheduledAt,
          dueAt: del.dueAt,
          due: del.status === "scheduled" && del.dueAt <= Date.now(),
          by: del.scheduledBy,
          reason: del.reason,
          deletedAt: del.deletedAt ?? null,
          cancelledAt: del.cancelledAt ?? null,
          notice: del.notice ?? null,
        }
      : null,
  };
}

export type AccountRow = ReturnType<typeof rowOf>;

export async function accountStats(now = Date.now()) {
  const s = await read();
  const keys = Object.keys(s.identities ?? {});
  const out = { total: 0, active30: 0, new7: 0, inactive: 0, scheduled: 0, due: 0, deleted: 0 };
  for (const k of keys) {
    const last = lastActiveOf(s, k).at;
    const st = statusOf(s, k, last, now);
    if (st === "deleted") {
      out.deleted++;
      continue;
    }
    out.total++;
    if (now - last < 30 * DAY) out.active30++;
    if (now - (s.identities![k].createdAt ?? 0) < 7 * DAY) out.new7++;
    if (st === "inactive") out.inactive++;
    if (st === "scheduled") {
      out.scheduled++;
      if ((s.accountDeletions?.[k]?.dueAt ?? Infinity) <= now) out.due++;
    }
  }
  return out;
}

export async function listAccounts(p: { q?: string; status?: string; limit?: number }) {
  const s = await read();
  const q = (p.q ?? "").trim().replace(/^@/, "").toLowerCase();
  const rows = Object.keys(s.identities ?? {})
    .map((k) => rowOf(s, k))
    .filter((r) => (p.status && p.status !== "all" ? r.status === p.status : r.status !== "deleted"))
    .filter((r) => !q || r.id.toLowerCase().includes(q) || (r.handle ?? "").includes(q));
  // Info: (20261208 - Luphia) 久未使用與預定刪除：最久沒用的在前；其他：最近使用的在前
  rows.sort((a, b) => (p.status === "inactive" || p.status === "scheduled" ? a.lastActiveAt - b.lastActiveAt : b.lastActiveAt - a.lastActiveAt));
  const limit = Math.min(Math.max(p.limit ?? 100, 1), 500);
  return { total: rows.length, rows: rows.slice(0, limit), policy: policy().account };
}

// Info: (20261224 - Luphia) 只回報待處理的類別。預先計算的主人地址也可能已收款，不能因沒有部署紀錄就刪除。
export function blockersOf(s: Store, k: string): string[] {
  k = k.toLowerCase();
  const out = Object.values(s.entities ?? {})
    .filter((e) => e.creator?.toLowerCase() === k || e.application?.applicant.toLowerCase() === k)
    .map((e) => `法人帳戶 ${e.displayName ?? e.entity}（建立者或驗證申請人）`);
  if (s.borgOwners?.[k] || Object.values(s.borgDrones ?? {}).some(d => d.account === k && d.status !== "unlinked")) {
    out.push("尚未確認 BORG 資產、代理及金鑰的退出狀態");
  }
  if (Object.values(s.mandates ?? {}).some(g => [g.member, g.representative].some(x => x.toLowerCase() === k) && liveGrant(s, g))) {
    out.push("仍有有效的企業委任");
  }
  for (const [id, record] of Object.entries(s.documents ?? {})) {
    if (!record.audience.some(x => x.toLowerCase() === k)) continue;
    try {
      const d = openDocument(id, record);
      if (d.packet || d.cancellation || d.replacedBy || d.manifest.deadline <= Date.now()) continue;
      out.push("有尚未結束的簽署文件");
    } catch {
      out.push("無法確認文件結案狀態");
    }
    break;
  }
  return out;
}

export async function accountDetail(id: string) {
  const s = await read();
  const k = id.toLowerCase();
  if (!s.identities?.[k]) return null;
  const cs = getAddress(s.identities[k].id);
  const rooms = Object.values(s.dropHereRooms ?? {}).filter((r) => r.members.some((m) => m.toLowerCase() === k));
  return {
    ...rowOf(s, k),
    factoryKind: s.identities[k].factoryKind,
    source: s.identities[k].source,
    closedAt: s.identities[k].closedAt ?? null,
    closedBy: s.identities[k].closedBy ?? null,
    keys: Object.entries(s.identityKeys?.[k] ?? {}).map(([keyId, x]) => ({ keyId, label: x.label ?? null, keyClass: x.keyClass, addedAt: x.addedAt, source: x.source, revokedAt: x.revokedAt ?? null })),
    kycCases: kycCasesOf(s, k).map((c) => ({ id: c.id, purpose: c.purpose, status: c.status, createdAt: c.createdAt })),
    terms: (s.termsConsents?.[k] ?? []).map((c) => ({ version: c.version, at: c.at })),
    chatRooms: rooms.length,
    ownedChatRooms: rooms.filter((r) => r.owner.toLowerCase() === k).length,
    tickets: Object.values(s.tickets ?? {}).filter((t) => t.owner.toLowerCase() === k).length,
    blockers: blockersOf(s, k),
    history: Object.values(s.accountDeletionLog ?? {}).filter((x) => x.account === k).sort((a, b) => b.at - a.at).slice(0, 20),
    address: cs,
    emailMasked: s.emails?.[k] ? maskEmail(s.emails[k].email) : null,
  };
}

const logEvent = (s: Store, account: string, action: string, by: string, note?: string) => {
  s.accountDeletionLog ??= {};
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  s.accountDeletionLog[id] = { account, action, by, at: Date.now(), note };
};

/** Info: (20261208 - Luphia) 預定刪除（只限久未使用的帳號）：寬限期內使用者再次使用即自動取消 */
export async function scheduleDeletion(by: string, ids: string[], reason: string) {
  const pol = policy().account;
  const now = Date.now();
  const note = reason.trim().slice(0, 200) || `超過 ${pol.inactiveDays} 天未使用`;
  const result = await update((s) => {
    const done: string[] = [];
    const skipped: { id: string; why: string }[] = [];
    for (const raw of ids.slice(0, 200)) {
      const k = raw.toLowerCase();
      if (!s.identities?.[k]) {
        skipped.push({ id: raw, why: "找不到帳號" });
        continue;
      }
      const last = lastActiveOf(s, k).at;
      const st = statusOf(s, k, last, now);
      if (st !== "inactive") {
        skipped.push({ id: raw, why: st === "active" ? "最近仍有使用" : st === "scheduled" ? "已預定刪除" : "已刪除" });
        continue;
      }
      s.accountDeletions ??= {};
      s.accountDeletions[k] = { status: "scheduled", scheduledAt: now, scheduledBy: by, dueAt: now + pol.graceDays * DAY, reason: note, lastActiveAt: last };
      logEvent(s, k, "schedule", by, note);
      done.push(k);
    }
    return { done, skipped };
  });
  let notified = 0;
  for (const k of result.done) {
    const r = await sendDeletionNotice(k);
    if (r.sent) notified++;
    await update((s) => {
      const d = s.accountDeletions?.[k];
      if (d) d.notice = { sent: r.sent, reason: r.reason, at: Date.now() };
    });
    await writeAudit({ who: by, action: "account.deletion.schedule", account: k, reason: note, graceDays: pol.graceDays, notified: r.sent });
  }
  return { scheduled: result.done.length, notified, skipped: result.skipped };
}

export async function cancelDeletion(by: string, id: string, note: string) {
  const k = id.toLowerCase();
  const ok = await update((s) => {
    const d = s.accountDeletions?.[k];
    if (d?.status !== "scheduled" || closing(s, k)) return false;
    d.status = "cancelled";
    d.cancelledAt = Date.now();
    d.cancelledBy = by;
    logEvent(s, k, "cancel", by, note.slice(0, 200) || undefined);
    return true;
  });
  if (!ok) throw new Error("這個帳號沒有預定刪除");
  await writeAudit({ who: by, action: "account.deletion.cancel", account: k, reason: note.slice(0, 200) });
}

/**
 * Info: (20261208 - Luphia)
 * 刪除帳號（寬限期滿、期間沒有再使用）。confirm 必須是地址的最後 6 碼，避免誤刪。
 * 先刪除 DropHere 帳戶（失敗即中止、可重試），再停用身分並移除個人資料。
 */
/** Info: (20261208 - Luphia) 終止帳號的依據：inactive＝久未使用（第八條）；request＝本人申請（第九條第 1 項）；violation＝違反條款或法令（第九條第 2 項） */
export type TerminationBasis = "inactive" | "request" | "violation";
const BASIS_LABEL: Record<TerminationBasis, string> = { inactive: "久未使用", request: "本人申請終止", violation: "違反服務條款或法令" };

export async function deleteAccount(by: string, id: string, confirm: string, opts: { basis?: TerminationBasis; reason?: string } = {}) {
  const basis = opts.basis ?? "inactive";
  const k = id.toLowerCase();
  const s0 = await read();
  const ident = s0.identities?.[k];
  if (!ident) throw new Error("找不到帳號");
  if (ident.closedAt) throw new Error("這個帳號已刪除");
  if (confirm.trim().toLowerCase() !== k.slice(-6)) throw new Error("確認碼不符（請輸入地址最後 6 碼）");
  if (basis === "inactive") {
    const d = s0.accountDeletions?.[k];
    if (d?.status !== "scheduled") throw new Error("請先預定刪除，寬限期滿後才能刪除");
    if (Date.now() < d.dueAt) throw new Error(`寬限期到 ${new Date(d.dueAt).toLocaleString("zh-TW")} 才結束`);
    if (lastActiveOf(s0, k).at > d.scheduledAt) throw new Error("使用者在寬限期內有使用紀錄，不能刪除");
  } else {
    // Info: (20261208 - Luphia) 本人申請或違規：需要具體原因（例如申請信件的日期與確認方式、違規事實），寫入紀錄與稽核
    const reason = (opts.reason ?? "").trim();
    if (reason.length < 4) throw new Error("請填寫終止原因（申請信件與本人確認方式，或違規事實）");
  }
  const blockers = blockersOf(s0, k);
  if (blockers.length) throw new Error(`需要先處理：${blockers.join("、")}`);
  const lock = await update((s) => {
    const now = Date.now();
    const d = s.accountDeletions?.[k];
    if (!s.identities?.[k] || s.identities[k].closedAt || closing(s, k) || blockersOf(s, k).length)
      throw new Error("關戶條件已改變，請重新核對");
    if (basis === "inactive") {
      if (d?.status !== "scheduled" || d.scheduledAt !== s0.accountDeletions?.[k]?.scheduledAt ||
        now < d.dueAt || lastActiveOf(s, k).at > d.scheduledAt) throw new Error("帳戶已使用或關戶狀態已改變");
    } else {
      const reason = `${BASIS_LABEL[basis]}：${(opts.reason ?? "").trim().slice(0, 200)}`;
      s.accountDeletions ??= {};
      s.accountDeletions[k] = { status: "scheduled", scheduledAt: now, scheduledBy: by, dueAt: now, reason, lastActiveAt: lastActiveOf(s, k).at };
      logEvent(s, k, "terminate", by, reason);
    }
    s.accountDeletions![k].closingAt = now;
    return now;
  });

  const unlock = async (e: unknown): Promise<never> => {
    await update(s => {
      const d = s.accountDeletions?.[k];
      if (d?.closingAt === lock) delete d.closingAt;
    });
    throw e;
  };

  const address = getAddress(ident.id);
  const handle = profileOf(s0, k)?.handle ?? null;
  // Info: (20261208 - Luphia) 先刪除 DropHere 帳戶（金鑰、聊天室、授權）；失敗時中止，保留金鑰以便重試
  const chat = await deleteDropHereAccount(address).catch(unlock);

  const removed = await update((s) => {
    const now = Date.now();
    if (!closing(s, k) || s.accountDeletions?.[k]?.closingAt !== lock || blockersOf(s, k).length)
      throw new Error("關戶條件已改變，請核對外部服務與待辦事項");
    for (const session of Object.values(s.webSessions ?? {})) {
      if (session.address.toLowerCase() === k) forgetSession(s, session.sid);
    }
    removePrivateDevice(s, k);
    const n = { devices: 0, handles: 0, profile: 0, chatRooms: 0, tickets: 0, pairings: 0, chatKey: 0, agents: 0, borg: 0, notices: 0, chatInvites: 0 };
    const i = s.identities![k];
    i.closedAt = now;
    i.closedBy = by;
    i.closedReason = s.accountDeletions![k].reason;
    // Info: (20261208 - Luphia) 所有裝置金鑰失效（標記為使用者移除：鏈上同步不會恢復）
    for (const key of Object.values(s.identityKeys?.[k] ?? {})) {
      if (key.revokedAt) continue;
      key.revokedAt = now;
      key.revokedBy = "user";
      n.devices++;
    }
    if (s.keyDirectory?.[k]) delete s.keyDirectory[k];
    // Info: (20261208 - Luphia) 代稱：釋出對應，但保留給這個（已刪除的）帳號，避免被他人註冊冒用
    for (const [h, a] of Object.entries(s.handles ?? {})) {
      if (a.toLowerCase() !== k) continue;
      delete s.handles[h];
      s.retiredHandles ??= {};
      s.retiredHandles[h] = address;
      n.handles++;
    }
    for (const key of Object.keys(s.profiles ?? {})) {
      if (key.toLowerCase() !== k) continue;
      delete s.profiles[key];
      n.profile++;
    }
    for (const key of Object.keys(s.dropHere ?? {})) {
      if (key.toLowerCase() !== k) continue;
      delete s.dropHere![key];
      n.chatKey++;
    }
    // Info: (20261208 - Luphia) 自己建立的聊天室已隨 DropHere 帳戶刪除；對方建立的聊天室屬於對方（DropHere 已移除他的授權），保留
    for (const [rid, r] of Object.entries(s.dropHereRooms ?? {})) {
      if (r.owner.toLowerCase() !== k) continue;
      delete s.dropHereRooms![rid];
      n.chatRooms++;
    }
    for (const [tid, t] of Object.entries(s.tickets ?? {})) {
      if (t.owner.toLowerCase() !== k) continue;
      delete s.tickets[tid];
      n.tickets++;
    }
    for (const [pid, p] of Object.entries(s.pairings ?? {})) {
      if (p.address?.toLowerCase() !== k) continue;
      delete s.pairings[pid];
      n.pairings++;
    }
    // Info: (20261209 - Luphia) AI Agent 的授權與通知（Agent 之後查不到這位用戶）
    n.agents = removeAgentData(s, k);
    // Info: (20261210 - Luphia) 系統通知（小鈴鐺）
    n.notices = removeSystemNotices(s, k);
    // Info: (20261211 - Luphia) 聊天邀請、聯絡人與封鎖紀錄
    n.chatInvites = removeChatData(s, k);
    // Info: (20261211 - Luphia) 區塊鏈智能代理的配對請求
    n.borg += removePairs(s, k);
    // Info: (20261210 - Luphia) Borg drone（服務條款第六條之二第 7 項）：刪除對話、停止對話與主人合約的代為操作；鏈上的主人合約與憑證無法刪除
    for (const [id, m] of Object.entries(s.borgMessages ?? {}))
      if (m.account === k) {
        delete s.borgMessages![id];
        n.borg++;
      }
    for (const d of Object.values(s.borgDrones ?? {}))
      if (d.account === k && d.status !== "unlinked") {
        d.status = "unlinked";
        d.statusReason = "帳號已刪除";
        n.borg++;
      }
    delete s.accountActivity?.[k];
    delete s.emailCodes?.[k];
    const del = s.accountDeletions![k];
    delete del.closingAt;
    del.status = "deleted";
    del.deletedAt = now;
    del.deletedBy = by;
    del.removed = n;
    logEvent(s, k, "delete", by);
    return n;
  }).catch(unlock);
  (await closedSet()).add(k);
  // Info: (20261208 - Luphia) 最後一封通知寄出後才刪除 Email
  const why =
    basis === "inactive"
      ? `已依服務條款第八條，因超過 ${policy().account.inactiveDays} 天未使用而刪除`
      : basis === "request"
        ? "已依你的申請（服務條款第九條第 1 項）終止並刪除"
        : `已依服務條款第九條第 2 項終止並刪除。原因：${(opts.reason ?? "").trim().slice(0, 200)}`;
  const final = await notify(
    k,
    "CAFECA 帳號已刪除",
    `你的 CAFECA 帳號（${handle ? `@${handle}，` : ""}${address}）${why}。\n\n如需繼續使用 CAFECA，請以新的 Passkey 重新建立數位身分。依隱私權告知需保存的紀錄（實名驗證、條款同意、資料調閱與稽核紀錄），會在帳號終止後保存 5 年。\n如有疑問，請來信 contact@cafeca.io。`,
    { bell: false },
  );
  await update((s) => {
    delete s.emails?.[k];
  });
  await writeAudit({ who: by, action: "account.delete", account: k, basis, removed, dropHere: chat, notified: final.sent, retained: ["kyc", "termsConsents", "disclosures", "audit"] });
  return { removed, dropHere: chat };
}

const origin = () => process.env.PUBLIC_ORIGIN?.split(",")[0]?.trim() || "https://cafeca.io";

/** Info: (20261208 - Luphia) 預定刪除通知（寄到已驗證的 Email） */
async function sendDeletionNotice(k: string) {
  const s = await read();
  const d = s.accountDeletions?.[k];
  if (!d) return { sent: false, reason: "no-record" };
  const handle = profileOf(s, k)?.handle;
  const due = new Date(d.dueAt).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "long", day: "numeric" });
  return notify(
    k,
    "CAFECA 帳號即將刪除通知",
    [
      `你的 CAFECA 帳號（${handle ? `@${handle}，` : ""}${getAddress(s.identities![k].id)}）已超過 ${policy().account.inactiveDays} 天未使用。`,
      `依服務條款第八條，帳號將在 ${due} 之後刪除。`,
      "",
      `如要保留帳號，請在這之前登入 CAFECA：${origin()}`,
      "登入或使用 App 後即自動取消刪除，不需要其他操作。",
      "",
      "刪除後，你的裝置金鑰將無法再登入這個身分；代稱、個人檔案、票券，以及你建立的聊天室（含訊息與檔案）都會刪除。",
    ].join("\n"),
  );
}

export type { AccountDeletion };

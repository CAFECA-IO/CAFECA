import "server-only";
import { requireMemberLevel } from "./qualification";
import { randomBytes } from "crypto";
import { getAddress, parseAbi, type Address } from "viem";
import type { Proof } from "@/lib/authorization";
import type { Actor } from "../access";
import { takeAction } from "../authorization";
import { websiteOnly } from "../activation/website-policy";
import { requirePermit } from "./authority";
import { kycOf } from "./owner";
import { writeAudit } from "../audit";
import { addSystemNotice } from "../system-notices";
import { HttpError } from "../session";
import { read, update, type BorgDrone, type BorgMessage, type Store } from "../store";
import { borgPublic } from "./chain";
import { requireBorg } from "./config";

/**
 * Info: (20261210 - Luphia)
 * 主人與自己的 drone 對話（ADR-15）。CAFECA 不連到 drone：
 * - 主人送出的訊息存在 CAFECA，等 drone 以 drone.key 簽章、定期來取（cafeca_inbox，可長輪詢）；
 * - drone 以 cafeca_reply 回覆，或以 kind=alert 送出需要主人處理的警戒（同時列入「通知」）；
 * - CAFECA 在 drone 每次來取時確認它在 BorgChain 上的主人仍是這位會員的主人合約。
 */

const lower = (a: string) => a.toLowerCase();
const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const QUOTA = { perMinute: 10, perDay: 200, maxLen: 4000, alertsPerHour: 2, repliesPerMinute: 20 };

const ACCOUNT_OF_ABI = [
  {
    type: "function",
    name: "accountOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [
      { type: "uint8" }, { type: "uint8" }, { type: "uint64" }, { type: "address" }, { type: "address" },
      { type: "uint64" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint64" },
    ],
  },
] as const;

/** Info: (20261210 - Luphia) drone 在鏈上的主人（讀不到時丟出錯誤） */
export async function chainOwnerOf(drone: string): Promise<Address | null> {
  const cfg = await requireBorg();
  const r = await (await borgPublic()).readContract({ address: cfg.protocol, abi: ACCOUNT_OF_ABI, functionName: "accountOf", args: [drone as Address] });
  if (websiteOnly()) {
    if (r[0] !== 1 || ![1, 2].includes(r[1]) || !r[2]) return null;
    const [status] = await (await borgPublic()).readContract({ address: cfg.protocol,
      abi: parseAbi(["function ownerStatus(uint64) view returns (uint8,uint64,uint64)"]), functionName: "ownerStatus", args: [r[2]] });
    if (status !== 1) return null;
  }
  const owner = r[3];
  return owner && owner !== "0x0000000000000000000000000000000000000000" ? owner : null;
}

const g = globalThis as unknown as { cafecaDroneOwnerCache?: Map<string, { owner: string | null; at: number }> };
/** Info: (20261210 - Luphia) 鏈上主人（快取 5 分鐘，drone 的長輪詢不必每次讀鏈） */
async function cachedChainOwner(drone: string) {
  g.cafecaDroneOwnerCache ??= new Map();
  const c = g.cafecaDroneOwnerCache.get(drone);
  if (!websiteOnly() && c && c.at > Date.now() - 5 * MIN) return c.owner;
  const owner = await chainOwnerOf(drone);
  g.cafecaDroneOwnerCache.set(drone, { owner: owner ? lower(owner) : null, at: Date.now() });
  return owner ? lower(owner) : null;
}

function myDrone(s: Store, account: string, drone: string): BorgDrone {
  const d = s.borgDrones?.[lower(drone)];
  if (!d || d.account !== lower(account) || d.status === "unlinked") throw new HttpError(404, "找不到這個區塊鏈智能代理");
  return d;
}

function messagingAllowed(s: Store, d: BorgDrone) {
  if (d.messagingPaused || d.status === "unlinked") throw new HttpError(403, "這個代理的通訊已暫停");
  if (websiteOnly()) {
    requirePermit(s, "agents");
    if (!s.borgSettings?.enabled || s.identities?.[d.account]?.closedAt || !kycOf(s, d.account).l2 ||
        s.borgOwners?.[d.account]?.owner !== d.owner)
      throw new HttpError(403, "主人或代理授權已變更");
  }
}

export async function setMessaging(actor: Actor, origin: string, drone: string, paused: boolean, proof: Proof) {
  await requireBorg();
  if (!paused && websiteOnly()) await requireMemberLevel(await read(), actor.address);
  const action = paused ? "pause" : "resume";
  const address = getAddress(drone);
  await update(s => {
    const d = myDrone(s, actor.address, address);
    if (!!d.messagingPaused === paused) throw new HttpError(409, "通訊設定已變更");
    takeAction(s, actor, origin, "borg.messaging", { drone: lower(address), owner: lower(d.owner), action }, proof);
    d.messagingPaused = paused;
    if (!paused) messagingAllowed(s, d);
  });
  await writeAudit({ who: lower(actor.address), action: "borg.messaging." + action, drone: lower(address) });
  return { paused };
}

type NewMessage = Omit<BorgMessage, "id" | "at" | "seq"> & { at?: number };

// Info: (20270102 - Luphia) 在同一筆寫入中檢查收件人與速率，避免並行請求分別看到最後一個名額。
export function checkMessageQuota(s: Store, message: NewMessage, now = Date.now()) {
  const { drone, account, from } = message;
  const mine = Object.values(s.borgMessages ?? {}).filter(m =>
    m.account === account && m.drone === drone && m.from === from && m.at > now - DAY);
  const max = from === "owner" ? QUOTA.perMinute : QUOTA.repliesPerMinute;
  if (mine.filter(m => m.at > now - MIN).length >= max) throw new HttpError(429, `每分鐘最多 ${max} 則`);
  if (from === "owner" && mine.length >= QUOTA.perDay) throw new HttpError(429, `每天最多 ${QUOTA.perDay} 則`);
  if (message.alert && mine.filter(m => m.alert && m.at > now - HOUR).length >= QUOTA.alertsPerHour)
    throw new HttpError(429, `警戒每小時最多 ${QUOTA.alertsPerHour} 則`);
  if (message.replyTo) {
    const ref = s.borgMessages?.[message.replyTo];
    if (!ref || ref.account !== account || ref.drone !== drone || ref.from !== "owner")
      throw new HttpError(400, "回覆的訊息不屬於這段對話");
  }
}

export async function addMessage(m: NewMessage) {
  const id = "bm_" + randomBytes(9).toString("base64url");
  const seq = await update((s) => {
    s.borgMessages ??= {};
    const d = s.borgDrones?.[m.drone];
    if (m.from !== "system") {
      messagingAllowed(s, myDrone(s, m.account, m.drone));
      checkMessageQuota(s, m);
    }
    const n = (d?.nextSeq ?? 1);
    if (d) d.nextSeq = n + 1;
    s.borgMessages[id] = { ...m, id, seq: n, at: m.at ?? Date.now() };
    return n;
  });
  return { id, seq };
}

// Info: (20261210 - Luphia) ───────────────────────── 主人（CAFECA 畫面） ─────────────────────────

export async function sendToDrone(account: string, droneInput: string, text: string) {
  await requireBorg();
  const body = text.trim();
  if (!body) throw new HttpError(400, "訊息不能空白");
  if ([...body].length > QUOTA.maxLen) throw new HttpError(400, `每則最多 ${QUOTA.maxLen} 字`);
  const s0 = await read();
  const d = myDrone(s0, account, lower(droneInput));
  await requireMemberLevel(s0, account);
  if (websiteOnly() && d.status === "active" && lower((await chainOwnerOf(d.drone)) ?? "") !== lower(d.owner))
    throw new HttpError(409, "代理主人已變更");
  return addMessage({ drone: d.drone, account: d.account, from: "owner", text: body, readAt: Date.now() });
}

export async function messagesOf(account: string, droneInput: string, after = 0) {
  const s = await read();
  const d = myDrone(s, account, lower(droneInput));
  const list = Object.values(s.borgMessages ?? {})
    .filter((m) => m.account === d.account && m.drone === d.drone && m.at > after)
    .sort((a, b) => a.seq - b.seq)
    .slice(-300);
  return {
    drone: getAddress(d.drone),
    status: d.status, messagingPaused: !!d.messagingPaused,
    lastSeenAt: d.lastSeenAt ?? null,
    messages: list.map((m) => ({ id: m.id, from: m.from, text: m.text, at: m.at, alert: !!m.alert, delivered: !!m.deliveredAt, replyTo: m.replyTo ?? null })),
  };
}

export async function markRead(account: string, droneInput: string) {
  await update((s) => {
    for (const m of Object.values(s.borgMessages ?? {})) if (m.account === lower(account) && m.drone === lower(droneInput) && !m.readAt) m.readAt = Date.now();
  });
}

/** Info: (20261210 - Luphia) 對話清單（聊天頁）：每個 drone 的最後一則與未讀數 */
export async function conversations(account: string) {
  const s = await read();
  const msgs = Object.values(s.borgMessages ?? {}).filter((m) => m.account === lower(account));
  return Object.values(s.borgDrones ?? {})
    .filter((d) => d.account === lower(account) && d.status !== "unlinked")
    .map((d) => {
      const mine = msgs.filter((m) => m.drone === d.drone).sort((a, b) => b.seq - a.seq);
      return { drone: getAddress(d.drone), status: d.status, lastSeenAt: d.lastSeenAt ?? null, last: mine[0] ? { text: mine[0].text, from: mine[0].from, at: mine[0].at } : null, unread: mine.filter((m) => !m.readAt).length };
    })
    .sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
}

export async function unlinkDrone(drone: string, reason: string) {
  const d = await update((s) => {
    const r = s.borgDrones?.[lower(drone)];
    if (!r || r.status === "unlinked") return null;
    r.status = "unlinked";
    r.statusReason = reason;
    return { ...r };
  });
  if (d) {
    await addMessage({ drone: d.drone, account: d.account, from: "system", text: `已停止與這個區塊鏈智能代理對話：${reason}`, alert: true });
    await writeAudit({ who: "system", action: "borg.drone.unlink", drone: d.drone, account: d.account, reason });
    await addSystemNotice(d.account, { title: "已停止與區塊鏈智能代理對話", body: `區塊鏈智能代理 ${getAddress(d.drone)}：${reason}`, url: "/settings/borg", importance: "important" }).catch(() => undefined);
  }
}

// Info: (20261210 - Luphia) ───────────────────────── drone（以 drone.key 簽章呼叫） ─────────────────────────

/** Info: (20261210 - Luphia) 確認是 CAFECA 簽發過主人身分憑證、而且鏈上主人仍是該會員主人合約的 drone */
async function droneRecord(drone: Address): Promise<BorgDrone> {
  await requireBorg();
  const s = await read();
  const d = s.borgDrones?.[lower(drone)];
  if (!d || d.status === "unlinked") throw new HttpError(403, "這個區塊鏈智能代理沒有在 CAFECA 登記主人，或已停止對話");
  messagingAllowed(s, d);
  await requireMemberLevel(s, d.account);
  const owner = await cachedChainOwner(lower(drone)).catch(() => undefined);
  if (owner === undefined) throw new HttpError(503, "暫時無法讀取區塊鏈，請稍後再試");
  if (owner !== lower(d.owner)) throw new HttpError(403, "這個區塊鏈智能代理在鏈上的主人不是 CAFECA 會員的主人合約（請先以 CAFECA 簽發的憑證登記）");
  if (d.status === "issued" || !d.lastSeenAt || d.lastSeenAt < Date.now() - MIN) {
    const first = d.status === "issued";
    await update((st) => {
      const x = myDrone(st, d.account, drone);
      messagingAllowed(st, x);
      if (x.owner !== d.owner) throw new HttpError(409, "主人已變更");
      x.status = "active";
      x.registeredAt ??= Date.now();
      x.lastSeenAt = Date.now();
    });
    if (first) {
      await addMessage({ drone: d.drone, account: d.account, from: "system", text: "區塊鏈智能代理已上線，可以開始對話" });
      await writeAudit({ who: `drone:${d.drone}`, action: "borg.drone.online", account: d.account });
    }
  }
  return d;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Info: (20261210 - Luphia) cafeca_inbox：主人送給 drone、seq 大於 since 的訊息；wait 秒內沒有新訊息就等（最多 25 秒） */
export async function droneInbox(drone: Address, since = 0, wait = 0, limit = 50) {
  const d = await droneRecord(drone);
  const until = Date.now() + Math.min(Math.max(wait, 0), 25) * 1000;
  for (;;) {
    const s = await read();
    messagingAllowed(s, myDrone(s, d.account, d.drone));
    const list = Object.values(s.borgMessages ?? {})
      .filter((m) => m.account === d.account && m.drone === d.drone && m.from === "owner" && m.seq > since)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, Math.min(Math.max(limit, 1), 200));
    if (list.length || Date.now() >= until) {
      if (list.length) {
        if (websiteOnly() && lower((await chainOwnerOf(d.drone)) ?? "") !== lower(d.owner))
          throw new HttpError(403, "代理主人已變更");
        await requireMemberLevel(s, d.account);
        const ids = new Set(list.map((m) => m.id));
        await update((st) => {
          messagingAllowed(st, myDrone(st, d.account, d.drone));
          for (const m of Object.values(st.borgMessages ?? {})) if (ids.has(m.id)) m.deliveredAt ??= Date.now();
        });
      }
      const next = list.length ? list[list.length - 1].seq : since;
      return { messages: list.map((m) => ({ id: m.id, seq: m.seq, text: m.text, at: m.at })), next };
    }
    await sleep(1000);
  }
}

/** Info: (20261210 - Luphia) cafeca_reply：drone 的回覆（kind=reply）或需要主人處理的警戒（kind=alert） */
export async function droneReply(drone: Address, p: { text?: unknown; kind?: unknown; reply_to?: unknown }) {
  const d = await droneRecord(drone);
  const text = typeof p.text === "string" ? p.text.trim() : "";
  if (!text) throw new HttpError(400, "text 不能空白");
  if ([...text].length > QUOTA.maxLen) throw new HttpError(400, `text 最多 ${QUOTA.maxLen} 字`);
  const alert = p.kind === "alert";
  if (p.kind !== undefined && p.kind !== "reply" && p.kind !== "alert") throw new HttpError(400, "kind 只能是 reply 或 alert");
  const replyTo = typeof p.reply_to === "string" ? p.reply_to : undefined;
  return addMessage({ drone: d.drone, account: d.account, from: "drone", text, alert: alert || undefined, replyTo });
}

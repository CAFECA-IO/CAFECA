import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto";
import { getAddress, isAddress, type Address } from "viem";
import type { SignInResponse } from "@/lib/signin";
import { env } from "./env";
import { allowLegacy } from "./federation/vault";
import { writeAudit } from "./audit";
import { HttpError } from "./session";
import { addSystemNotice } from "./system-notices";
import { termsVersion } from "./terms";
import { read, update } from "./store";

/**
 * Info: (20261208 - Luphia)
 * 聊天、視訊通話與檔案分享改用 DropHere 的 CAFECA Room（服務房間）。
 * 規格：https://github.com/CAFECA-IO/SwarmStorage/blob/main/CAFECA.md
 *
 * - 連結：使用者以 Passkey 簽署綁定 DropHere 網域的「Sign in with CAFECA」訊息，
 *   本伺服器代為送到 DropHere 登入並建立一把屬於該帳戶的存取金鑰（S3 / MCP token），加密後保存。
 * - 房間：兩人一間 CAFECA Room，房號由雙方地址決定（16 字元 hex）；由發起的一方建立，並授權對方寫入。
 * - 聊天：以自己的金鑰 join 取得聊天 token，事件串流（SSE）與送訊息經本伺服器轉送（DropHere 聊天 API 不開放跨網域）。
 * - 檔案：S3 預先簽章網址，瀏覽器直接上傳、閱覽與下載（DropHere 的 S3 介面開放跨網域）。
 * - 通話：DropHere 發的 LiveKit 入場憑證，瀏覽器以 livekit-client 連線。
 */

export const DROPHERE = (process.env.DROPHERE_URL ?? "https://drophere.io").trim().replace(/\/+$/, "");
const ORIGIN = () => new URL(DROPHERE).origin;
const S3_ENDPOINT = () => `${DROPHERE}/s3`;
const S3_REGION = "us-east-1";
const LOGIN_COOKIE = "drophere_login";
const SESSION_COOKIE = "drophere_session";

/** Info: (20261208 - Luphia) 未連結 DropHere 時的錯誤訊息（前端以此判斷要顯示連結畫面） */
export const NOT_LINKED = "DROPHERE_NOT_LINKED";

export class DropHereError extends HttpError {
  constructor(
    status: number,
    public code: string,
    message: string,
  ) {
    super(status >= 500 || !status ? 502 : status, message);
  }
}

type Envelope<T> = { success: boolean; code: string; message: string; payload: T };

async function dh<T>(
  path: string,
  init: { method?: string; bearer?: string; cookie?: string; origin?: boolean; body?: unknown } = {},
): Promise<{ payload: T; res: Response }> {
  const headers = new Headers();
  if (init.bearer) headers.set("authorization", `Bearer ${init.bearer}`);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.origin) headers.set("origin", ORIGIN());
  if (init.body !== undefined) headers.set("content-type", "application/json");
  let res: Response;
  try {
    res = await fetch(DROPHERE + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
  } catch {
    throw new DropHereError(502, "NETWORK", "無法連線到 DropHere，請稍後再試");
  }
  const j = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (!j || !j.success) throw new DropHereError(res.status, j?.code ?? "", translate(j?.code, j?.message ?? `DropHere HTTP ${res.status}`));
  return { payload: j.payload, res };
}

function translate(code: string | undefined, message: string): string {
  if (code === "RATE_LIMIT") return "訊息送得太快，請稍候再試";
  if (code === "NOT_FOUND") return "找不到這個聊天室，或你沒有權限";
  if (/Invalid or revoked access key/i.test(message)) return "DropHere 連結已失效，請重新啟用聊天";
  if (/Invalid or expired chat token|Join the room first/i.test(message)) return "聊天連線已過期，請重新進入聊天室";
  if (/call is full/i.test(message)) return "通話人數已滿";
  if (/Calls are not enabled/i.test(message)) return "DropHere 目前沒有開放視訊通話";
  return message;
}

// Info: (20261208 - Luphia) ───────────────────────── 金鑰保存（AES-256-GCM） ─────────────────────────

const sealKey = (secret = env.recordSecret()) => createHash("sha256").update(`${secret}:drophere-access-key`).digest();

function seal(plain: string, secret?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(secret), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}

function unseal(sealed: string, secret?: string): string {
  const buf = Buffer.from(sealed, "base64url");
  const d = createDecipheriv("aes-256-gcm", sealKey(secret), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

type Creds = { keyId: string; secret: string; token: string };

// Info: (20261221 - Luphia) 移交只驗證能否解封，不產生 token、不查詢第三方，也不回傳明文。
export function canOpenLink(sealed: string, secret?: string) {
  try { return unseal(sealed, secret).length > 0; } catch { return false; }
}

// Info: (20261222 - Luphia) 只輪替本機加密。外部存取金鑰仍需向 DropHere 換發和撤銷。
export function reencryptLink(sealed: string, previous: string, next: string) {
  const plain = unseal(sealed, previous);
  const encrypted = seal(plain, next);
  if (!plain || unseal(encrypted, next) !== plain || canOpenLink(encrypted, previous)) throw new Error("LINK_ROTATION_FAILED");
  return encrypted;
}

export async function credsOf(me: Address): Promise<Creds | null> {
  const rec = (await read()).dropHere?.[getAddress(me)];
  if (!rec) return null;
  try {
    const secret = unseal(rec.secret);
    return { keyId: rec.keyId, secret, token: `${rec.keyId}.${secret}` };
  } catch {
    return null;
  }
}

async function requireCreds(me: Address): Promise<Creds> {
  const c = await credsOf(me);
  if (!c) throw new HttpError(412, NOT_LINKED);
  return c;
}

/** Info: (20261208 - Luphia) 金鑰被撤銷時清掉，讓使用者重新連結 */
async function withCreds<T>(me: Address, fn: (c: Creds) => Promise<T>): Promise<T> {
  const c = await requireCreds(me);
  try {
    return await fn(c);
  } catch (e) {
    if (e instanceof DropHereError && e.status === 401 && /DropHere 連結已失效/.test(e.message)) {
      await update((s) => {
        if (s.dropHere?.[getAddress(me)]?.keyId === c.keyId) delete s.dropHere[getAddress(me)];
      });
      throw new HttpError(412, NOT_LINKED);
    }
    throw e;
  }
}

// Info: (20261208 - Luphia) ───────────────────────── 連結（Sign in with CAFECA → 存取金鑰） ─────────────────────────

type Pending = { attemptId: string; nonce: string; expiresAt: number };
const g = globalThis as unknown as { dropHereLinks?: Map<string, Pending> };
const pending = (g.dropHereLinks ??= new Map());

const cookieOf = (res: Response, name: string): string | null => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim() || null;
  }
  return null;
};

/** Info: (20261208 - Luphia) 第一步：向 DropHere 取得 nonce，回傳給錢包組出要簽署的 SignIn 訊息 */
export async function startLink(me: Address) {
  if (!(await allowLegacy())) throw new HttpError(409, "DropHere 尚未支援隱私登入，已暫停新的連結。");
  const { payload, res } = await dh<{ nonce: string; issuedAt: number; expiresAt: number }>("/api/v1/auth/cafeca/nonce", { method: "POST", origin: true });
  const attemptId = cookieOf(res, LOGIN_COOKIE);
  if (!attemptId) throw new DropHereError(502, "", "DropHere 沒有回傳登入流程識別碼");
  pending.set(getAddress(me), { attemptId, nonce: payload.nonce, expiresAt: payload.expiresAt * 1000 });
  return { domain: ORIGIN(), uri: `${ORIGIN()}/`, nonce: payload.nonce, issuedAt: payload.issuedAt, expiresAt: payload.expiresAt };
}

/** Info: (20261208 - Luphia) 第二步：把錢包簽好的結果送到 DropHere 登入，建立存取金鑰並保存 */
export async function finishLink(me: Address, response: SignInResponse) {
  if (!(await allowLegacy())) throw new HttpError(409, "DropHere 尚未支援隱私登入，已暫停新的連結。");
  const key = getAddress(me);
  const p = pending.get(key);
  pending.delete(key);
  if (!p || p.expiresAt <= Date.now()) throw new HttpError(400, "授權已逾時，請再試一次");
  if (!isAddress(response?.account ?? "") || getAddress(response.account) !== key) throw new HttpError(400, "簽署的帳戶與目前登入的身分不一致");
  if (response.message?.nonce !== p.nonce || response.message?.domain !== ORIGIN()) throw new HttpError(400, "授權內容不正確");

  const { res } = await dh<{ account: string; handle: string | null }>("/api/v1/auth/cafeca/login", {
    method: "POST",
    origin: true,
    cookie: `${LOGIN_COOKIE}=${p.attemptId}`,
    body: response,
  });
  const session = cookieOf(res, SESSION_COOKIE);
  if (!session) throw new DropHereError(502, "", "DropHere 登入失敗");
  const cookie = `${SESSION_COOKIE}=${session}`;

  const { payload: created } = await dh<{ accessKeyId: string; secretAccessKey: string }>("/api/v1/me/access-keys", {
    method: "POST",
    origin: true,
    cookie,
    body: { name: "CAFECA App" },
  });

  const old = await credsOf(key);
  await update((s) => {
    s.dropHere ??= {};
    s.dropHere[key] = { keyId: created.accessKeyId, secret: seal(created.secretAccessKey), linkedAt: Date.now() };
  });
  // Info: (20261208 - Luphia) 舊金鑰以自己撤銷（盡力而為；每個帳戶最多 10 把）
  if (old && old.keyId !== created.accessKeyId) {
    await dh("/api/v1/me/access-keys/current", { method: "DELETE", bearer: old.token }).catch(() => undefined);
  }
  // Info: (20261208 - Luphia) DropHere 的 session 只用來建立金鑰，不保留
  await dh("/api/v1/auth/session", { method: "DELETE", origin: true, cookie }).catch(() => undefined);
  // Info: (20261211 - Luphia) 授權恢復：補刪之前因為沒有房主授權而延後的聊天室
  await retryPendingDeletes(key).catch((e) => console.error("[chat] 補刪聊天室失敗", e));
}

export async function isLinked(me: Address) {
  return !!(await read()).dropHere?.[getAddress(me)];
}

// Info: (20261208 - Luphia) ───────────────────────── 房間 ─────────────────────────

const lc = (a: string) => a.toLowerCase();

/** Info: (20261208 - Luphia) 兩人的房號：sha256("cafeca-chat:" + 排序後的地址) 前 8 bytes */
export function roomIdFor(a: Address, b: Address): string {
  const pair = [lc(a), lc(b)].sort().join(",");
  return createHash("sha256").update(`cafeca-chat:${pair}`).digest("hex").slice(0, 16);
}

/** Info: (20261208 - Luphia) DropHere 的成員雜湊與房內固定代號（訊息的 authorId、通話的 identity） */
const memberHash = (a: string) => createHash("sha256").update(`cafeca:${lc(a)}`).digest("hex");
export const authorIdFor = (roomId: string, a: string) => createHash("sha256").update(`${roomId}:${memberHash(a)}`).digest("hex").slice(0, 16);

export const isRoomId = (id: string) => /^[0-9a-f]{16}$/.test(id);

/** Info: (20261208 - Luphia) 確認是這個房間的成員，回傳對方地址 */
export async function membership(me: Address, roomId: string): Promise<{ peer: Address; members: Address[] }> {
  if (!isRoomId(roomId)) throw new HttpError(404, "找不到這個聊天室");
  const r = (await read()).dropHereRooms?.[roomId];
  const key = getAddress(me);
  if (!r || !r.members.includes(key)) throw new HttpError(404, "找不到這個聊天室");
  const members = r.members.map((m) => getAddress(m));
  return { peer: members.find((m) => m !== key) ?? key, members };
}

/** Info: (20261208 - Luphia) 開啟（或第一次建立）與對方的聊天室 */
export async function ensureRoom(me: Address, peer: Address): Promise<string> {
  const a = getAddress(me);
  const b = getAddress(peer);
  if (a === b) throw new HttpError(400, "不能和自己聊天");
  const id = roomIdFor(a, b);
  const existing = (await read()).dropHereRooms?.[id];
  if (existing) {
    // Info: (20261211 - Luphia) 之前要求刪除、但還沒刪掉的聊天室：重新開啟時取消刪除並恢復顯示
    if (existing.hiddenFor?.length || existing.pendingDelete) {
      await update((s) => {
        const r = s.dropHereRooms?.[id];
        if (!r) return;
        delete r.hiddenFor;
        delete r.pendingDelete;
      });
    }
    return id;
  }

  await withCreds(a, async (c) => {
    try {
      await dh("/api/v1/me/service-rooms", { method: "POST", bearer: c.token, body: { id, name: "CAFECA chat" } });
    } catch (e) {
      // Info: (20261208 - Luphia) 已經是自己的房間（例如本機紀錄遺失）時繼續授權
      if (!(e instanceof DropHereError && e.code === "CONFLICT" && /own/i.test(e.message))) throw e;
    }
    await dh(`/api/v1/me/service-rooms/${id}`, { method: "PATCH", bearer: c.token, body: { addWriters: [lc(b)] } });
  });

  await update((s) => {
    s.dropHereRooms ??= {};
    s.dropHereRooms[id] ??= { members: [a, b], owner: a, createdAt: Date.now(), lastAt: Date.now() };
  });
  return id;
}

export async function touchRoom(roomId: string) {
  await update((s) => {
    const r = s.dropHereRooms?.[roomId];
    if (r) r.lastAt = Date.now();
  });
}

export async function listRooms(me: Address) {
  const s = await read();
  const key = getAddress(me);
  return Object.entries(s.dropHereRooms ?? {})
    .filter(([, r]) => r.members.includes(key) && !r.hiddenFor?.includes(key))
    .map(([id, r]) => {
      const peer = getAddress(r.members.find((m) => m !== key) ?? key);
      return { id, peer, handle: s.profiles[peer]?.handle ?? null, peerLinked: !!s.dropHere?.[peer], lastAt: r.lastAt ?? r.createdAt };
    })
    .sort((x, y) => y.lastAt - x.lastAt);
}

// Info: (20261208 - Luphia) ───────────────────────── 聊天與通話 ─────────────────────────

export async function joinChat(me: Address, roomId: string) {
  const { peer, members } = await membership(me, roomId);
  const joined = await withCreds(me, async (c) => {
    const { payload } = await dh<{ token: string; memberId: string; nickname: string; expiresAt: number }>(`/api/v1/room/${roomId}/chat/join`, {
      method: "POST",
      bearer: c.token,
    });
    return payload;
  });
  const call = await dh<{ enabled: boolean; participants: number }>(`/api/v1/room/${roomId}/call`, { bearer: joined.token })
    .then((r) => r.payload)
    .catch(() => ({ enabled: false, participants: 0 }));
  const s = await read();
  const people = Object.fromEntries(members.map((m) => [authorIdFor(roomId, m), { address: m, handle: s.profiles[m]?.handle ?? null }]));
  return {
    token: joined.token,
    expiresAt: joined.expiresAt,
    me: authorIdFor(roomId, me),
    peer: { address: peer, handle: s.profiles[peer]?.handle ?? null, linked: !!s.dropHere?.[peer] },
    people,
    call,
  };
}

/**
 * Info: (20261209 - Luphia)
 * 拒接來電（DropHere `POST /api/v1/room/:id/call/decline`）：所有裝置停止響鈴，撥出方收到 call-declined。
 * 帶上響鈴時的 callId，避免誤拒同一間房後來的另一通（409 時回傳目前的通話狀態）。
 */
export async function declineCall(me: Address, roomId: string, callId: string | undefined, reason: "declined" | "busy") {
  await membership(me, roomId);
  if (callId !== undefined && !/^[0-9a-f]{8,64}$/i.test(callId)) throw new HttpError(400, "callId 格式錯誤");
  const result = await withCreds(me, async (c) => {
    try {
      return (await dh<Record<string, unknown>>(`/api/v1/room/${roomId}/call/decline`, { bearer: c.token, body: { ...(callId ? { callId } : {}), reason } })).payload;
    } catch (e) {
      // Info: (20261209 - Luphia) 這一通已結束、已加入或已換成另一通：不必再拒接，回傳目前狀態即可
      if (e instanceof DropHereError && e.status === 409) return { stale: true } as Record<string, unknown>;
      throw e;
    }
  });
  // Info: (20261209 - Luphia) 在聊天室留下通話紀錄（作者＝拒接的人）；重複拒接（DropHere 回 200 但先前已拒接）不再寫
  const already = (result as { call?: { declined?: boolean }; decline?: { at?: number } }).decline?.at;
  if (!result.stale && (!already || Date.now() - already < 10_000)) {
    await postAsUser(me, roomId, reason === "busy" ? CALL_RECORD.busy : CALL_RECORD.declined).catch(() => undefined);
  }
  return result;
}

/** Info: (20261209 - Luphia) 通話紀錄訊息（DropHere 網站也看得懂；CAFECA 依作者顯示成「你拒接了來電」或「對方拒絕了通話」） */
export const CALL_RECORD = { missed: "📞 未接來電", declined: "📞 拒接來電", busy: "📞 忙線中" } as const;

/** Info: (20261209 - Luphia) 以使用者自己的身分在房間送一則訊息（伺服器端：用存取金鑰加入聊天取得 token） */
async function postAsUser(me: Address, roomId: string, text: string) {
  await withCreds(me, async (c) => {
    const { payload } = await dh<{ token: string }>(`/api/v1/room/${roomId}/chat/join`, { method: "POST", bearer: c.token });
    await dh(`/api/v1/room/${roomId}/chat`, { bearer: payload.token, body: { text } });
  });
  await touchRoom(roomId);
}

/** Info: (20261208 - Luphia) 以聊天 token 呼叫 DropHere 的房間 API（送訊息、往前讀取、通話憑證） */
export async function roomApi<T>(roomId: string, path: string, chatToken: string, body?: unknown, method?: string) {
  if (!/^[A-Za-z0-9._~+/=-]{10,2048}$/.test(chatToken)) throw new HttpError(401, "聊天連線已過期，請重新進入聊天室");
  return (await dh<T>(`/api/v1/room/${roomId}${path}`, { bearer: chatToken, body, method })).payload;
}

// Info: (20261208 - Luphia) ───────────────────────── 檔案（S3 預先簽章網址） ─────────────────────────

function uriEncode(value: string, keepSlash = false): string {
  let out = "";
  for (const byte of Buffer.from(value, "utf-8")) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-_.~]/.test(ch) || (keepSlash && ch === "/")) out += ch;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf-8").digest();
const sha256Hex = (data: string) => createHash("sha256").update(data).digest("hex");

/** Info: (20261208 - Luphia) AWS Signature V4 預先簽章網址（與 DropHere 的 S3 介面相同的作法：只簽 host、UNSIGNED-PAYLOAD） */
function presign(c: Creds, method: "GET" | "PUT", objectPath: string, expiresIn: number, extraQuery: [string, string][] = []): string {
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${S3_REGION}/s3/aws4_request`;
  const url = new URL(S3_ENDPOINT());
  const canonicalPath = `${uriEncode(url.pathname.replace(/\/+$/, ""), true)}${uriEncode(objectPath, true)}`;
  const query = [
    ...extraQuery,
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${c.keyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresIn)],
    ["X-Amz-SignedHeaders", "host"],
  ]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalRequest = [method, canonicalPath, query, `host:${url.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${c.secret}`, date), S3_REGION), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf-8").digest("hex");
  return `${url.protocol}//${url.host}${canonicalPath}?${query}&X-Amz-Signature=${signature}`;
}

const FILE_PREFIX = "files/";
export const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;

export type RoomFile = { key: string; name: string; size: number; lastModified: number; uploader: Address | null };

const xmlUnescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");

/** Info: (20261208 - Luphia) 檔名：files/<毫秒時間>-<上傳者地址前 8 碼>/<原始檔名> */
export const fileNameOf = (key: string) => key.split("/").slice(2).join("/") || key;

function uploaderOf(key: string, members: Address[]): Address | null {
  const tag = /^files\/\d+-([0-9a-f]{8})\//.exec(key)?.[1];
  return (tag && members.find((m) => lc(m).slice(2, 10) === tag)) || null;
}

export async function listFiles(me: Address, roomId: string): Promise<RoomFile[]> {
  const { members } = await membership(me, roomId);
  return withCreds(me, async (c) => {
    const url = presign(c, "GET", `/${roomId}`, 60, [
      ["list-type", "2"],
      ["prefix", FILE_PREFIX],
      ["max-keys", "1000"],
    ]);
    const res = await fetch(url, { cache: "no-store" }).catch(() => null);
    const xml = res ? await res.text() : "";
    if (!res?.ok) {
      if (res?.status === 403) throw new HttpError(412, NOT_LINKED);
      throw new DropHereError(502, "", "無法讀取檔案清單");
    }
    return [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)]
      .map((m) => {
        const key = xmlUnescape(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] ?? "");
        return {
          key,
          name: fileNameOf(key),
          size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? 0),
          lastModified: Date.parse(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1])?.[1] ?? "") || 0,
          uploader: uploaderOf(key, members),
        };
      })
      .filter((f) => f.key.startsWith(FILE_PREFIX) && !f.key.endsWith("/"))
      .sort((a, b) => b.lastModified - a.lastModified);
  });
}

const cleanName = (name: string) =>
  name
    .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 150) || "file";

/** Info: (20261208 - Luphia) 上傳：回傳預先簽章的 PUT 網址，瀏覽器直接上傳到 DropHere */
export async function uploadUrl(me: Address, roomId: string, name: string, size: number) {
  await membership(me, roomId);
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, "沒有檔案內容");
  if (size > MAX_UPLOAD) throw new HttpError(413, "檔案不能超過 2 GB");
  const key = `${FILE_PREFIX}${Date.now()}-${lc(me).slice(2, 10)}/${cleanName(name)}`;
  const url = await withCreds(me, async (c) => presign(c, "PUT", `/${roomId}/${key}`, 30 * 60));
  return { key, url };
}

const validKey = (key: string) => key.startsWith(FILE_PREFIX) && !key.split("/").some((p) => p === ".." || p === ".") && key.length < 1024;

/** Info: (20261208 - Luphia) 閱覽或下載：預先簽章的 GET 網址（1 小時） */
export async function fileUrl(me: Address, roomId: string, key: string, download: boolean) {
  await membership(me, roomId);
  if (!validKey(key)) throw new HttpError(400, "檔案路徑錯誤");
  const name = fileNameOf(key);
  const disposition = `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`;
  return withCreds(me, async (c) => presign(c, "GET", `/${roomId}/${key}`, 3600, [["response-content-disposition", disposition]]));
}

// Info: (20261208 - Luphia) ───────────────────────── 收件匣（帳戶層級：未讀數、來電、即時推送） ─────────────────────────

type DhCall = {
  active: boolean;
  participants: number;
  startedAt: number | null;
  startedBy: { identity: string; name: string; me: boolean } | null;
  joined: boolean;
} | null;

type DhRoomSummary = {
  room: string;
  latestSeq: number;
  lastRead: number;
  unread: number;
  lastMessage: { seq: number; nickname: string; text: string; sentAt: number; location: boolean } | null;
  call: DhCall;
};

/**
 * Info: (20261208 - Luphia)
 * 我的聊天室摘要：DropHere 帳戶層級的摘要，只保留 CAFECA 的聊天室（同一個帳戶在 DropHere 網站上的其他房間不列出），
 * 並附上對方的地址與代稱。瀏覽器以 streamUrl（一小時有效的 streamToken）直接連 DropHere 的事件串流。
 */
export async function inboxSummary(me: Address) {
  if (!(await isLinked(me))) return { linked: false as const };
  const payload = await withCreds(me, async (c) => {
    const { payload } = await dh<{ rooms: DhRoomSummary[]; streamToken: string; streamTokenExpiresAt: number }>("/api/v1/me/rooms/summary", { bearer: c.token });
    return payload;
  });
  const s = await read();
  const key = getAddress(me);
  const rooms = payload.rooms
    .map((r) => {
      const rec = s.dropHereRooms?.[r.room];
      if (!rec || !rec.members.includes(key) || rec.hiddenFor?.includes(key)) return null;
      const peer = getAddress(rec.members.find((m) => m !== key) ?? key);
      return {
        id: r.room,
        peer,
        handle: s.profiles[peer]?.handle ?? null,
        latestSeq: r.latestSeq,
        lastRead: r.lastRead,
        unread: r.unread,
        lastMessage: r.lastMessage,
        call: r.call,
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r);
  return {
    linked: true as const,
    rooms,
    unread: rooms.reduce((n, r) => n + r.unread, 0),
    streamUrl: `${DROPHERE}/api/v1/me/rooms/events?token=${encodeURIComponent(payload.streamToken)}`,
    streamExpiresAt: payload.streamTokenExpiresAt,
  };
}

/** Info: (20261208 - Luphia) 記錄讀到哪一則（只會往後移動；同帳戶的其他裝置會收到 read 事件） */
export async function markRead(me: Address, roomId: string, seq: number) {
  await membership(me, roomId);
  if (!Number.isInteger(seq) || seq < 0) throw new HttpError(400, "參數錯誤");
  return withCreds(me, async (c) => (await dh<{ lastRead: number; unread: number; latestSeq: number }>(`/api/v1/room/${roomId}/chat/read`, { bearer: c.token, body: { seq } })).payload);
}

// Info: (20261208 - Luphia) ───────────────────────── 帳號刪除 ─────────────────────────

export type DropHereDeletion =
  | { via: "key"; result: Record<string, unknown> | null }
  | { via: "webhook"; result: Record<string, unknown> | null }
  | { via: "none"; reason: string };

/**
 * Info: (20261208 - Luphia)
 * 刪除帳號時同步刪除 DropHere 帳戶（CAFECA.md「刪除帳戶與撤銷金鑰」）：
 * 1. 有金鑰：以這個帳戶的金鑰呼叫 DELETE /api/v1/me；200 或 401（金鑰早已失效）才算完成
 * 2. 沒有金鑰：以 DROPHERE_WEBHOOK_SECRET 簽章送出 account-deleted 通知
 * 逾時或 5xx 時丟出錯誤，呼叫端不要刪除自己保管的金鑰（先刪掉金鑰就無法再撤銷），稍後重試。
 * DropHere 會撤銷金鑰與 token、刪除他的 CAFECA Room（含訊息與檔案）、把他從別人的房間授權移除。
 */
export async function deleteDropHereAccount(account: Address): Promise<DropHereDeletion> {
  const confirm = lc(account);
  const c = await credsOf(account);
  if (c) {
    try {
      const { payload } = await dh<Record<string, unknown>>("/api/v1/me", { method: "DELETE", bearer: c.token, body: { confirm } });
      return { via: "key", result: payload };
    } catch (e) {
      if (e instanceof DropHereError && e.status === 401) {
        // Info: (20261208 - Luphia) 金鑰已失效（例如在 DropHere 網站撤銷）：改用平台通知確保帳戶也刪除
      } else {
        throw new HttpError(502, `DropHere 帳戶刪除失敗，請稍後重試（${(e as Error).message}）`);
      }
    }
  }
  const secret = process.env.DROPHERE_WEBHOOK_SECRET?.trim();
  if (!secret) return { via: "none", reason: c ? "金鑰已失效，且未設定 DROPHERE_WEBHOOK_SECRET" : "沒有啟用聊天，且未設定 DROPHERE_WEBHOOK_SECRET" };
  const body = JSON.stringify({ account: confirm });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = "sha256=" + createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  let res: Response;
  try {
    res = await fetch(`${DROPHERE}/api/v1/integrations/cafeca/account-deleted`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-cafeca-timestamp": ts, "x-cafeca-signature": sig },
      body,
      cache: "no-store",
    });
  } catch {
    throw new HttpError(502, "無法連線到 DropHere，請稍後重試");
  }
  const j = (await res.json().catch(() => null)) as { success?: boolean; payload?: Record<string, unknown>; message?: string } | null;
  if (!res.ok || !j?.success) throw new HttpError(502, `DropHere 帳戶刪除通知失敗（${j?.message ?? res.status}），請稍後重試`);
  return { via: "webhook", result: j.payload ?? null };
}

// Info: (20261211 - Luphia) ───────────────────────── 刪除聊天室（服務條款 2027-01 第五條第 5 項） ─────────────────────────

/** Info: (20261211 - Luphia) 任一方刪除聊天室（含對方的內容）要等 2027-01 版服務條款生效；之前只能刪對方沒有傳過訊息或檔案的聊天室 */
const canDeletePeerContent = () => termsVersion() >= "2027-01";
const DELETE_ALL_FROM = "2027 年 1 月 1 日";
const INACTIVE_DAYS = 90;

type ChatPage = { messages?: { seq: number; authorId?: string | null }[]; hasMore?: boolean };

/** Info: (20261211 - Luphia) 對方有沒有在這間聊天室留下訊息或檔案（最多往前讀 20 頁；讀不完時視為有） */
async function peerHasContent(me: Address, roomId: string, peer: Address, latestSeq: number, uploads: RoomFile[]): Promise<boolean> {
  if (uploads.some((f) => f.uploader === peer)) return true;
  if (!latestSeq) return false;
  const j = await joinChat(me, roomId);
  const author = authorIdFor(roomId, peer);
  let before = latestSeq + 1;
  for (let page = 0; page < 20; page++) {
    const r = await roomApi<ChatPage>(roomId, `/chat?before=${before}`, j.token);
    const list = r?.messages ?? [];
    if (list.some((m) => m.authorId === author)) return true;
    if (!r?.hasMore || !list.length) return false;
    before = Math.min(...list.map((m) => m.seq));
  }
  return true;
}

export type RoomDeletionPreview = {
  files: number;
  callActive: boolean;
  peerContent: boolean;
  allowed: boolean;
  reason: string | null;
  inactive: boolean;
  lastActivity: number;
};

/** Info: (20261211 - Luphia) 刪除前的檢查：檔案數、是否通話中、對方有沒有內容、現在能不能刪 */
export async function roomDeletionPreview(me: Address, roomId: string): Promise<RoomDeletionPreview> {
  const { peer } = await membership(me, roomId);
  const rec = (await read()).dropHereRooms![roomId];
  const summary = await inboxSummary(me);
  const info = summary.linked ? summary.rooms.find((r) => r.id === roomId) : undefined;
  const uploads = await listFiles(me, roomId).catch(() => [] as RoomFile[]);
  const callActive = !!info?.call?.active;
  const all = canDeletePeerContent();
  const peerContent = all ? false : await peerHasContent(me, roomId, peer, info?.latestSeq ?? 0, uploads);
  const lastActivity = Math.max(info?.lastMessage?.sentAt ?? 0, rec.lastAt ?? rec.createdAt);
  const reason = callActive
    ? "通話進行中，結束後才能刪除"
    : peerContent
      ? `對方傳過訊息或檔案的聊天室，要到 ${DELETE_ALL_FROM} 新版服務條款生效後才能刪除`
      : null;
  return {
    files: uploads.length,
    callActive,
    peerContent,
    allowed: !reason,
    reason,
    inactive: Date.now() - lastActivity > INACTIVE_DAYS * 86_400_000,
    lastActivity,
  };
}

/** Info: (20261211 - Luphia) 以房主的 DropHere 授權刪除房間（含訊息與檔案）；房主授權無法使用時回傳 false */
async function dropRoom(roomId: string, owner: Address): Promise<boolean> {
  try {
    await withCreds(owner, (c) => dh(`/api/v1/me/service-rooms/${roomId}`, { method: "DELETE", bearer: c.token }));
    return true;
  } catch (e) {
    if (e instanceof DropHereError && e.status === 404) return true; // Info: (20261211 - Luphia) DropHere 上已經不存在
    if (e instanceof HttpError && e.status === 412) return false; // Info: (20261211 - Luphia) 房主沒有連結或授權已失效
    throw e;
  }
}

const nameOf = (s: Awaited<ReturnType<typeof read>>, a: Address) => (s.profiles[a]?.handle ? `@${s.profiles[a].handle}` : `${a.slice(0, 6)}…${a.slice(-4)}`);

/**
 * Info: (20261211 - Luphia)
 * 刪除聊天室：聊天室的任一方都可以刪除，刪除後雙方的訊息與檔案都消失，並以系統通知告訴另一方。
 * DropHere 只有房主能刪房間，所以由 CAFECA 以房主的授權刪除；
 * 房主的授權暫時無法使用時，先從要求者的清單隱藏，等房主重新連結時補刪。
 */
export async function deleteRoom(me: Address, roomId: string) {
  const key = getAddress(me);
  const p = await roomDeletionPreview(me, roomId);
  if (!p.allowed) throw new HttpError(409, p.reason!);
  const s = await read();
  const rec = s.dropHereRooms![roomId];
  const owner = getAddress(rec.owner);
  const peer = getAddress(rec.members.find((m) => getAddress(m) !== key) ?? key);
  const deleted = await dropRoom(roomId, owner);
  await update((st) => {
    const r = st.dropHereRooms?.[roomId];
    if (!r) return;
    // Info: (20261211 - Luphia) 刪除聊天室後雙方仍是聯絡人（之後再開始聊天會建立新的空聊天室）
    st.chatContacts ??= {};
    const pk = [key, peer].map((x) => x.toLowerCase()).sort().join("|");
    st.chatContacts[pk] ??= { a: key.toLowerCase(), b: peer.toLowerCase(), createdAt: Date.now(), source: "room" };
    if (deleted) delete st.dropHereRooms![roomId];
    else {
      r.hiddenFor = [...new Set([...(r.hiddenFor ?? []), key])];
      r.pendingDelete = { by: key, at: Date.now() };
    }
  });
  await writeAudit({ who: `user:${key}`, action: "chat.room.delete", room: roomId, files: p.files, pending: !deleted });
  if (deleted && peer !== key) {
    await addSystemNotice(peer, {
      title: `${nameOf(s, key)} 刪除了你們的聊天室`,
      body: "雙方在這個聊天室的訊息與檔案都已刪除，無法復原。之後再開始聊天會是新的聊天室。",
    }).catch(() => undefined);
  }
  return { deleted, pending: !deleted, files: p.files };
}

/** Info: (20261211 - Luphia) 房主重新連結 DropHere 時：補刪之前延後的聊天室 */
async function retryPendingDeletes(owner: Address) {
  const s = await read();
  for (const [id, r] of Object.entries(s.dropHereRooms ?? {})) {
    if (!r.pendingDelete || getAddress(r.owner) !== owner) continue;
    if (!(await dropRoom(id, owner))) continue;
    const by = getAddress(r.pendingDelete.by);
    const peer = getAddress(r.members.find((m) => getAddress(m) !== by) ?? by);
    await update((st) => {
      delete st.dropHereRooms?.[id];
    });
    await writeAudit({ who: "system", action: "chat.room.delete.retry", room: id, requestedBy: by });
    if (peer !== by)
      await addSystemNotice(peer, { title: `${nameOf(s, by)} 刪除了你們的聊天室`, body: "雙方在這個聊天室的訊息與檔案都已刪除，無法復原。之後再開始聊天會是新的聊天室。" }).catch(() => undefined);
  }
}

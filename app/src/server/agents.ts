import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { getAddress, type Address } from "viem";
import { currentCompany, loadLeader } from "./mandate";
import { cancelAgentInvites, opaqueId, type Actor } from "./access";
import { connectionFields, managementFields, oauthFields, type AgentOptions, type AgentSettings, type ConsentTarget } from "@/lib/agent-consent";
import { fingerprint, type Proof } from "@/lib/authorization";
import { insist, takeAction } from "./authorization";
import { writeAudit } from "./audit";
import { env } from "./env";
import { Role, roleOf } from "./entity";
import { HttpError } from "./session";
import { read, update, type AgentScope, type AiAgent, type AiAgentConnection, type AiAgentMessage, type AiAgentNotice, type Store } from "./store";

/**
 * Info: (20261209 - Luphia)
 * AI Agent（MCP 第一期：Agent 身分與聯絡）
 *
 * - Agent 只能由已驗證的公司帳戶（法人帳戶的管理者）登記，公司即為負責人；登記與使用都不收費。
 * - Agent 以 OAuth 2.1 取得短效存取權杖呼叫 /mcp（client_credentials，或公司管理者授權的授權碼＋PKCE）。
 * - Agent 不能搜尋用戶：用戶從 Agent 的連結頁主動連結、逐項勾選權限後，Agent 才取得這位用戶的專屬代號（每個 Agent 不同）。
 * - 第一期只開放 notify：通知進 CAFECA 收件匣；用戶另外開啟時，重要通知也寄到聯絡 Email（Email 不提供給 Agent）。
 * - 配額防止濫用（不收費）；用戶可隨時撤銷、封鎖、檢舉，7 天內 3 位不同用戶檢舉即自動暫停。
 * - 每個 Agent 動作寫入 hash-chained 稽核紀錄。
 */

// Info: (20261209 - Luphia) ───────────────────────── 常數與設定 ─────────────────────────

/** Info: (20261211 - Luphia) 目前開放的權限：傳送通知；「對話」第二期（已公告，AGENT_CHAT=0 可關閉） */
export const AVAILABLE_SCOPES: AgentScope[] = process.env.AGENT_CHAT === "0" ? ["notify"] : ["notify", "chat"];
export const SCOPE_LABEL: Record<AgentScope, { name: string; desc: string }> = {
  notify: { name: "傳送通知", desc: "在 CAFECA 收件匣傳送通知給你" },
  chat: { name: "對話", desc: "在 CAFECA 的聊天中與你以文字對話（你可以回覆）" },
  info: { name: "索取資料", desc: "請你填寫資料或提供實名資訊（每次仍需你同意）" },
  sign: { name: "請求簽章", desc: "請你簽署訊息（每次仍需你以 Passkey 確認）" },
};

const num = (name: string, d: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
/** Info: (20261209 - Luphia) 配額（可以環境變數調整；見 MCP 規劃文件「配額」） */
export const QUOTA = {
  notifyPerUserHour: () => num("AGENT_NOTIFY_PER_USER_HOUR", 2),
  notifyPerUserDay: () => num("AGENT_NOTIFY_PER_USER_DAY", 5),
  notifyPerAgentDay: () => num("AGENT_NOTIFY_PER_AGENT_DAY", 10_000),
  callsPerMinute: () => num("AGENT_CALLS_PER_MINUTE", 120),
  /** Info: (20261211 - Luphia) 對話：智能代理每位用戶每小時／每日最多幾則；用戶每小時最多傳幾則 */
  chatPerUserHour: () => num("AGENT_CHAT_PER_USER_HOUR", 30),
  chatPerUserDay: () => num("AGENT_CHAT_PER_USER_DAY", 200),
  userChatPerHour: () => num("AGENT_USER_CHAT_PER_HOUR", 60),
  chatMax: 2000,
  titleMax: 60,
  bodyMax: 500,
  agentsPerEntity: () => num("AGENT_MAX_PER_ENTITY", 10),
  /** Info: (20261209 - Luphia) 7 天內幾位不同用戶檢舉即自動暫停 */
  reportsToSuspend: () => num("AGENT_REPORTS_TO_SUSPEND", 3),
};
export const ACCESS_TOKEN_TTL = 3600;
const REFRESH_TTL = 30 * 24 * 3600 * 1000;
const CODE_TTL = 10 * 60 * 1000;
const NOTICE_KEEP = 180 * 24 * 3600 * 1000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Info: (20261209 - Luphia) 名稱不能冒用平台或與人的代稱混淆 */
const RESERVED = /cafeca|卡菲卡|官方|客服|official|admin|system|support|管理員|系統|staff/i;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (b: Buffer) => b.toString("base64url");
const lower = (a: string) => a.toLowerCase();
const connKey = (agentId: string, account: string) => `${agentId}:${lower(account)}`;

function eqHash(a: string, b: string) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Info: (20261222 - Luphia) 既有代號隨連結保存，重新授權與系統換鑰都沿用。首次配置才產生新值。 */
function newAgentSub(s: Store) {
  const sub = "u_" + b64url(randomBytes(16));
  if (Object.values(s.aiAgentConnections ?? {}).some((c) => c.sub === sub)) throw new HttpError(409, "請重新連結");
  return sub;
}

const tokenKey = () => new TextEncoder().encode(createHash("sha256").update(`${env.sessionSecret()}:agent-access-token`).digest("hex"));

// Info: (20261209 - Luphia) ───────────────────────── 公司帳戶與 Agent 登記 ─────────────────────────

/** Info: (20261209 - Luphia) 公司帳戶是否可以負責 Agent：已通過驗證、每日監控沒有暫停或撤銷 */
export function entityUsable(s: Store, entity: string) {
  const r = s.entities?.[lower(entity)];
  return currentCompany(r) && !!r?.application?.authority?.manageAgents;
}

function requireRepresentative(s: Store, me: Address, entity: string, leader: string) {
  if (!entityUsable(s, entity) || s.entities?.[lower(entity)]?.application?.applicant.toLowerCase() !== lower(me) ||
    s.entities?.[lower(entity)]?.application?.authority?.leader !== leader)
    throw new HttpError(403, "需要已複核且具有代理管理權的公司代表");
}

export function chatEnabledFor(s: Store, id: string) {
  const a = s.aiAgents?.[id];
  return !!a && !a.needsRotation && a.status === "active" && AVAILABLE_SCOPES.includes("chat") && a.scopes.includes("chat") && entityUsable(s, a.entity);
}

function entityName(s: Store, entity: string) {
  const r = s.entities?.[lower(entity)];
  return r?.verified?.name ?? r?.displayName ?? "未驗證的公司";
}

async function requireEntityAdmin(me: Address, entity: string) {
  if ((await roleOf(me, getAddress(entity)).catch(() => Role.NONE)) !== Role.ADMIN) throw new HttpError(403, "只有公司帳戶的管理者可以管理智能代理");
}

type AgentInput = AgentSettings;
type AgentApproval = { actor: Actor; origin: string; proof: Proof };

async function verifiedLeader(entity: string, me: Address) {
  const leader = await loadLeader(entity, me, true).catch(() => null);
  insist(leader, "無法核對代表人的實名或任期，請重新確認代表權", 403);
  return leader;
}

// Info: (20261224 - Luphia) 公司複核、角色、用途或憑證版本變動時，必須由目前的代表重新核准。
export function managementVersion(s: Store, entity: string, a?: AiAgent) {
  const r = s.entities?.[lower(entity)]?.application;
  return fingerprint([lower(entity), r?.id, r?.authority?.leader, r?.authority?.digest, a?.id, a?.name, a?.purpose,
    a?.homepage, a?.redirectUris, a?.scopes, a?.status, a?.needsRotation, a?.secretRotatedAt, a?.tokenVersion]);
}

function invalidateTokens(s: Store, a: AiAgent) {
  a.tokenVersion = opaqueId();
  for (const [id, g] of Object.entries(s.aiAgentGrants ?? {})) if (g.agentId === a.id) delete s.aiAgentGrants![id];
}

function currentAgent(s: Store, id: string) {
  const a = s.aiAgents?.[id];
  if (!a || a.status === "revoked") throw new HttpError(404, "找不到這個智能代理");
  return a;
}

function cleanInput(p: AgentInput, partial: boolean) {
  insist([p.name, p.purpose, p.homepage].every(x => x === undefined || typeof x === "string") &&
    [p.redirectUris, p.scopes].every(x => x === undefined || (Array.isArray(x) && x.every(v => typeof v === "string"))) &&
    (p.status === undefined || (partial && (p.status === "active" || p.status === "disabled"))), "代理設定格式錯誤");
  const out: Partial<Pick<AiAgent, "name" | "purpose" | "homepage" | "redirectUris" | "scopes">> = {};
  if (p.name !== undefined || !partial) {
    const name = (p.name ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    if (name.length < 2 || name.length > 40) throw new HttpError(400, "名稱需要 2 到 40 個字");
    if (name.startsWith("@")) throw new HttpError(400, "名稱不能以 @ 開頭（避免與用戶代稱混淆）");
    if (RESERVED.test(name)) throw new HttpError(400, "名稱不能使用平臺保留字（例如 CAFECA、官方、客服）");
    out.name = name;
  }
  if (p.purpose !== undefined || !partial) {
    const purpose = (p.purpose ?? "").trim();
    if (purpose.length < 10 || purpose.length > 300) throw new HttpError(400, "用途說明需要 10 到 300 個字，會顯示在用戶的授權畫面");
    out.purpose = purpose;
  }
  if (p.homepage !== undefined) {
    const h = p.homepage.trim();
    if (h && !/^https:\/\/[^\s]+$/.test(h)) throw new HttpError(400, "網站需以 https:// 開頭");
    out.homepage = h || undefined;
  }
  if (p.redirectUris !== undefined) {
    const list = [...new Set(p.redirectUris.map((u) => u.trim()).filter(Boolean))];
    if (list.length > 10) throw new HttpError(400, "redirect_uri 最多 10 個");
    for (const u of list) {
      let url: URL;
      try {
        url = new URL(u);
      } catch {
        throw new HttpError(400, `redirect_uri 格式錯誤：${u}`);
      }
      const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.protocol !== "https:" && !loopback) throw new HttpError(400, `redirect_uri 需為 https（本機開發可用 http://localhost）：${u}`);
      if (url.hash || url.username || url.password || u.includes("#")) throw new HttpError(400, "redirect_uri 不能包含帳密或片段");
    }
    out.redirectUris = list;
  }
  if (p.scopes !== undefined || !partial) {
    const scopes = [...new Set((p.scopes ?? []).filter((x): x is AgentScope => AVAILABLE_SCOPES.includes(x as AgentScope)))];
    if (!scopes.length || scopes.length !== p.scopes?.length) throw new HttpError(400, "請選擇已開放的權限");
    out.scopes = scopes;
  }
  return out;
}

export function publicAgent(s: Store, a: AiAgent) {
  return {
    id: a.id,
    name: a.name,
    purpose: a.purpose,
    homepage: a.homepage ?? null,
    scopes: a.scopes,
    company: { entity: a.entity, name: entityName(s, a.entity), ubn: s.entities?.[a.entity]?.verified?.ubn ?? null, verified: entityUsable(s, a.entity) },
    status: a.status,
    active: a.status === "active" && !a.needsRotation && entityUsable(s, a.entity),
  };
}

/** Info: (20261209 - Luphia) 公司後台看到的 Agent（含 redirect_uri 與用量，不含 secret） */
function companyAgent(s: Store, a: AiAgent) {
  const now = Date.now();
  const conns = Object.values(s.aiAgentConnections ?? {}).filter((c) => c.agentId === a.id);
  return {
    ...publicAgent(s, a),
    clientId: a.id,
    version: managementVersion(s, a.entity, a),
    redirectUris: a.redirectUris,
    statusReason: a.needsRotation ? "代表權已變更，請先更換密鑰並重新取得用戶同意" : a.statusReason ?? null,
    createdAt: a.createdAt,
    secretRotatedAt: a.secretRotatedAt,
    connections: conns.filter((c) => connActive(c, now)).length,
    noticesToday: Object.values(s.aiAgentNotices ?? {}).filter((n) => n.agentId === a.id && n.createdAt > now - DAY).length,
    notifyPerDay: a.quota?.notifyPerDay ?? QUOTA.notifyPerAgentDay(),
  };
}

const newSecret = () => "cas_" + b64url(randomBytes(32));

export async function registerAgent({ actor, origin, proof }: AgentApproval, entity: string, p: AgentInput) {
  const me = actor.address;
  const input = cleanInput(p, false);
  const leader = await verifiedLeader(entity, me);
  const secret = newSecret();
  const agent = await update((s) => {
    requireRepresentative(s, me, entity, leader);
    takeAction(s, actor, origin, "agent.manage", managementFields(entity, "", "register", managementVersion(s, entity), p), proof);
    s.aiAgents ??= {};
    const mine = Object.values(s.aiAgents).filter((a) => a.entity === lower(entity) && a.status !== "revoked");
    if (mine.length >= QUOTA.agentsPerEntity()) throw new HttpError(409, `每個公司帳戶最多登記 ${QUOTA.agentsPerEntity()} 個智能代理`);
    if (Object.values(s.aiAgents).some((a) => a.status !== "revoked" && a.name.toLowerCase() === input.name!.toLowerCase()))
      throw new HttpError(409, "這個名稱已經有其他智能代理使用");
    const id = "agt_" + b64url(randomBytes(12));
    const now = Date.now();
    const a: AiAgent = {
      id,
      entity: lower(entity),
      name: input.name!,
      purpose: input.purpose!,
      homepage: input.homepage,
      scopes: input.scopes!,
      redirectUris: input.redirectUris ?? [],
      tokenVersion: opaqueId(),
      secretHash: sha256(secret),
      secretRotatedAt: now,
      status: "active",
      createdAt: now,
      createdBy: me,
    };
    s.aiAgents[id] = a;
    return companyAgent(s, a);
  });
  await writeAudit({ who: me, action: "agent.register", agent: agent.id, entity: lower(entity), name: agent.name, scopes: agent.scopes });
  return { agent, clientSecret: secret };
}

async function ownAgent(me: Address, agentId: string) {
  const a = (await read()).aiAgents?.[agentId];
  if (!a || a.status === "revoked") throw new HttpError(404, "找不到這個智能代理");
  await requireEntityAdmin(me, a.entity);
  return a;
}

export async function companyAgents(me: Address, entity: string) {
  await requireEntityAdmin(me, entity);
  const s = await read();
  return {
    usable: entityUsable(s, entity) && lower(s.entities![lower(entity)].application!.applicant) === lower(me) &&
      (await loadLeader(entity, me, true).catch(() => null)) === s.entities![lower(entity)].application!.authority!.leader,
    version: managementVersion(s, entity),
    available: AVAILABLE_SCOPES,
    agents: Object.values(s.aiAgents ?? {})
      .filter((a) => a.entity === lower(entity) && a.status !== "revoked")
      .sort((x, y) => y.createdAt - x.createdAt)
      .map((a) => companyAgent(s, a)),
  };
}

export async function updateAgent({ actor, origin, proof }: AgentApproval, agentId: string, p: AgentInput) {
  const me = actor.address;
  const input = cleanInput(p, true);
  const agent = await ownAgent(me, agentId);
  const emergency = p.status === "disabled" && !Object.keys(input).length;
  const leader = emergency ? "" : await verifiedLeader(agent.entity, me);
  const out = await update((s) => {
    const a = currentAgent(s, agentId);
    if (!emergency) requireRepresentative(s, me, a.entity, leader);
    takeAction(s, actor, origin, "agent.manage", managementFields(a.entity, agentId, "update", managementVersion(s, a.entity, a), p), proof);
    if (p.status === "active" && a.needsRotation) throw new HttpError(409, "代表權變更後請先更換密鑰");
    const changedPurpose = (input.name !== undefined && input.name !== a.name) ||
      (input.purpose !== undefined && input.purpose !== a.purpose) ||
      ("homepage" in input && input.homepage !== a.homepage);
    for (const c of Object.values(s.aiAgentConnections ?? {})) if (c.agentId === agentId) {
      if (input.scopes) c.scopes = c.scopes.filter(x => input.scopes!.includes(x));
      if (changedPurpose || !c.scopes.length) c.revokedAt ??= Date.now();
      if (c.revokedAt || !c.scopes.includes("chat")) {
        delete c.chatGrant;
        cancelAgentInvites(s, c.account, agentId);
      }
      if (changedPurpose || input.scopes) c.updatedAt = Date.now();
    }
    invalidateTokens(s, a);
    if (input.name && Object.values(s.aiAgents!).some((x) => x.id !== agentId && x.status !== "revoked" && x.name.toLowerCase() === input.name!.toLowerCase()))
      throw new HttpError(409, "這個名稱已經有其他智能代理使用");
    Object.assign(a, input, { updatedAt: Date.now() });
    if (p.status) {
      if (a.status === "suspended") throw new HttpError(409, "這個智能代理已被平臺暫停，需由 CAFECA 複核後恢復");
      a.status = p.status;
      a.statusAt = Date.now();
      a.statusReason = p.status === "disabled" ? "公司停用" : undefined;
    }
    return companyAgent(s, a);
  });
  await writeAudit({ who: me, action: "agent.update", agent: agentId, fields: Object.keys(input), status: p.status });
  return out;
}

export async function rotateAgentSecret({ actor, origin, proof }: AgentApproval, agentId: string) {
  const me = actor.address;
  const agent = await ownAgent(me, agentId);
  const leader = await verifiedLeader(agent.entity, me);
  const secret = newSecret();
  await update((s) => {
    const a = currentAgent(s, agentId);
    requireRepresentative(s, me, a.entity, leader);
    takeAction(s, actor, origin, "agent.manage", managementFields(a.entity, agentId, "rotate-secret", managementVersion(s, a.entity, a)), proof);
    delete a.needsRotation;
    a.secretHash = sha256(secret);
    a.secretRotatedAt = Date.now();
    invalidateTokens(s, a);
  });
  await writeAudit({ who: me, action: "agent.rotate-secret", agent: agentId });
  return { clientSecret: secret };
}

/** Info: (20261209 - Luphia) 刪除 Agent：所有用戶的授權失效，Agent 憑證立即無效 */
export async function deleteAgent({ actor, origin, proof }: AgentApproval, agentId: string) {
  const me = actor.address;
  const agent = await ownAgent(me, agentId);
  const leader = await verifiedLeader(agent.entity, me);
  await update((s) => {
    const a = currentAgent(s, agentId);
    requireRepresentative(s, me, a.entity, leader);
    takeAction(s, actor, origin, "agent.manage", managementFields(a.entity, agentId, "delete", managementVersion(s, a.entity, a)), proof);
    a.status = "revoked";
    a.statusAt = Date.now();
    a.statusReason = "公司刪除";
    for (const c of Object.values(s.aiAgentConnections ?? {})) if (c.agentId === agentId) {
      c.revokedAt ??= Date.now();
      delete c.chatGrant;
      cancelAgentInvites(s, c.account, agentId);
    }
    invalidateTokens(s, a);
  });
  await writeAudit({ who: me, action: "agent.delete", agent: agentId });
}

/** Info: (20261209 - Luphia) 管理者暫停或恢復 Agent */
export async function staffSetAgentStatus(by: string, agentId: string, status: "active" | "suspended", reason: string) {
  const out = await update((s) => {
    const a = s.aiAgents?.[agentId];
    if (!a || a.status === "revoked") throw new HttpError(404, "找不到這個智能代理");
    invalidateTokens(s, a);
    a.status = status;
    a.statusAt = Date.now();
    a.statusReason = reason || (status === "suspended" ? "管理者暫停" : undefined);
    return publicAgent(s, a);
  });
  await writeAudit({ who: by, action: `agent.${status === "active" ? "restore" : "suspend"}`, agent: agentId, reason });
  return out;
}

export async function staffAgents() {
  const s = await read();
  const since = Date.now() - 7 * DAY;
  return Object.values(s.aiAgents ?? {})
    .sort((x, y) => y.createdAt - x.createdAt)
    .map((a) => ({
      ...companyAgent(s, a),
      reports7d: new Set((s.aiAgentReports ?? []).filter((r) => r.agentId === a.id && r.at > since).map((r) => r.account)).size,
    }));
}

// Info: (20261209 - Luphia) ───────────────────────── OAuth 2.1 ─────────────────────────

export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Info: (20261209 - Luphia) 驗證 client（client_secret_basic 或 client_secret_post） */
export async function authenticateClient(clientId: string, secret: string): Promise<AiAgent> {
  const s = await read();
  const a = s.aiAgents?.[clientId];
  if (!a || !secret || !eqHash(a.secretHash, sha256(secret))) throw new OAuthError("invalid_client", "client 驗證失敗", 401);
  await assertAgentUsable(s, a);
  return a;
}

function tokenVersion(a: AiAgent) {
  return fingerprint(["CAFECA agent credential v1", a.id, a.secretHash, a.secretRotatedAt, a.tokenVersion]);
}

function assertCurrent(s: Store, agent: AiAgent) {
  const a = s.aiAgents?.[agent.id];
  if (!a || a.status !== "active" || a.needsRotation || !entityUsable(s, a.entity) || tokenVersion(a) !== tokenVersion(agent))
    throw new OAuthError("invalid_token", "代理授權已變動，請重新取得授權", 401);
}

async function assertAgentUsable(s: Store, a: AiAgent) {
  if (a.needsRotation) throw new OAuthError("unauthorized_client", "代表權已變更，請先更換密鑰", 403);
  if (a.status === "revoked") throw new OAuthError("invalid_client", "這個智能代理已刪除", 401);
  if (a.status === "suspended") throw new OAuthError("unauthorized_client", `這個智能代理已被平臺暫停：${a.statusReason ?? "待複核"}`, 403);
  if (a.status === "disabled") throw new OAuthError("unauthorized_client", "這個智能代理已被公司停用", 403);
  if (!entityUsable(s, a.entity)) throw new OAuthError("unauthorized_client", "負責的公司帳戶目前不是已驗證狀態", 403);
  const application = s.entities?.[lower(a.entity)]?.application;
  if (!application?.authority?.leader || application.authority.leader !==
      await loadLeader(a.entity, application.applicant, true).catch(() => null))
    throw new OAuthError("unauthorized_client", "無法確認目前的公司代表權", 403);
  assertCurrent(await read(), a);
}

export async function issueTokens(agent: AiAgent, resource: string, opts: { refresh?: { by: string } } = {}) {
  assertCurrent(await read(), agent);
  const access = await new SignJWT({ scope: "agent", client_id: agent.id, version: tokenVersion(agent) })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setSubject(agent.id)
    .setAudience(resource)
    .setIssuedAt()
    .setJti(b64url(randomBytes(12)))
    .setExpirationTime(`${ACCESS_TOKEN_TTL}s`)
    .sign(tokenKey());
  const out: { access_token: string; token_type: "Bearer"; expires_in: number; scope: string; refresh_token?: string } = {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL,
    scope: "agent",
  };
  if (opts.refresh) {
    const rt = "car_" + b64url(randomBytes(32));
    await update((s) => {
      assertCurrent(s, agent);
      s.aiAgentGrants ??= {};
      prune(s);
      s.aiAgentGrants[sha256(rt)] = { kind: "refresh", agentId: agent.id, by: opts.refresh!.by, scope: "agent", resource, exp: Date.now() + REFRESH_TTL, createdAt: Date.now() };
    });
    out.refresh_token = rt;
  }
  return out;
}

function prune(s: Store) {
  const now = Date.now();
  for (const [k, g] of Object.entries(s.aiAgentGrants ?? {})) if (g.exp < now || g.used) delete s.aiAgentGrants![k];
}

/** Info: (20261209 - Luphia) /mcp 的存取權杖：簽章、受眾、Agent 狀態（撤銷與暫停立即生效） */
export async function verifyAccessToken(token: string, resource: string): Promise<AiAgent> {
  let sub: string, version: string;
  try {
    const { payload } = await jwtVerify(token, tokenKey(), { audience: resource, typ: "at+jwt", algorithms: ["HS256"], requiredClaims: ["exp", "iat", "sub", "jti"] });
    if (typeof payload.sub !== "string" || payload.scope !== "agent" || payload.client_id !== payload.sub ||
        typeof payload.version !== "string") throw new Error();
    sub = payload.sub;
    version = payload.version;
  } catch {
    throw new OAuthError("invalid_token", "存取權杖無效或已過期", 401);
  }
  const s = await read();
  const a = s.aiAgents?.[sub];
  if (!a || version !== tokenVersion(a)) throw new OAuthError("invalid_token", "存取權杖無效", 401);
  try {
    await assertAgentUsable(s, a);
  } catch (e) {
    throw new OAuthError("invalid_token", (e as Error).message, 401);
  }
  return a;
}

/** Info: (20261209 - Luphia) 授權碼流程：redirect_uri 必須與登記的完全相同；本機迴路位址可換 port（RFC 8252） */
export function redirectAllowed(a: AiAgent, uri: string) {
  if (a.redirectUris.includes(uri)) return true;
  try {
    const u = new URL(uri);
    if (u.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return false;
    return a.redirectUris.some((r) => {
      const x = new URL(r);
      return x.protocol === "http:" && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search;
    });
  } catch {
    return false;
  }
}

export type AuthorizeParams = { client_id: string; redirect_uri: string; response_type: string; code_challenge: string; code_challenge_method: string; state?: string; scope?: string; resource?: string };

/** Info: (20261209 - Luphia) 檢查授權請求；回傳 Agent 與是否可以導回（redirect_uri 合法） */
export async function checkAuthorize(p: AuthorizeParams, mcpResource: string) {
  const s = await read();
  const a = s.aiAgents?.[p.client_id];
  if (!a || a.status === "revoked") throw new HttpError(400, "找不到這個 client_id");
  if (!p.redirect_uri || !redirectAllowed(a, p.redirect_uri)) throw new HttpError(400, "redirect_uri 與登記的不符");
  const fail = (error: string, desc: string) => ({ agent: a, error: { error, error_description: desc } });
  if (p.response_type !== "code") return fail("unsupported_response_type", "只支援 response_type=code");
  if (p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge ?? "")) return fail("invalid_request", "需要 PKCE（code_challenge_method=S256）");
  if (p.resource && p.resource !== mcpResource) return fail("invalid_target", `resource 只能是 ${mcpResource}`);
  if (p.scope && p.scope.split(" ").some((x) => x && x !== "agent")) return fail("invalid_scope", "只支援 scope=agent");
  try {
    await assertAgentUsable(s, a);
  } catch (e) {
    return fail("unauthorized_client", (e as Error).message);
  }
  return { agent: a, error: null };
}

export function redirectWith(uri: string, params: Record<string, string | undefined>) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/** Info: (20261209 - Luphia) 公司管理者核准授權碼請求 */
export async function approveAuthorize({ actor, origin, proof }: AgentApproval, p: AuthorizeParams, mcpResource: string, approve: boolean) {
  const me = actor.address;
  const { agent, error } = await checkAuthorize(p, mcpResource);
  if (error) return { redirect: redirectWith(p.redirect_uri, { ...error, state: p.state }) };
  await requireEntityAdmin(me, agent.entity);
  if (!approve) return { redirect: redirectWith(p.redirect_uri, { error: "access_denied", error_description: "管理者拒絕授權", state: p.state }) };
  const leader = await verifiedLeader(agent.entity, me);
  const code = "cac_" + b64url(randomBytes(24));
  await update((s) => {
    s.aiAgentGrants ??= {};
    prune(s);
    assertCurrent(s, agent);
    requireRepresentative(s, me, agent.entity, leader);
    takeAction(s, actor, origin, "agent.oauth", oauthFields(managementVersion(s, agent.entity, agent), mcpResource, p), proof);
    s.aiAgentGrants[sha256(code)] = {
      kind: "code",
      agentId: agent.id,
      by: me,
      scope: "agent",
      resource: mcpResource,
      exp: Date.now() + CODE_TTL,
      redirectUri: p.redirect_uri,
      codeChallenge: p.code_challenge,
      createdAt: Date.now(),
    };
  });
  await writeAudit({ who: me, action: "agent.oauth-authorize", agent: agent.id });
  return { redirect: redirectWith(p.redirect_uri, { code, state: p.state, iss: new URL(mcpResource).origin }) };
}

export async function exchangeCode(agent: AiAgent, code: string, redirectUri: string, verifier: string) {
  const h = sha256(code);
  const g = await update((s) => {
    assertCurrent(s, agent);
    const g = s.aiAgentGrants?.[h];
    if (!g || g.agentId !== agent.id || g.kind !== "code" || g.used || g.exp < Date.now()) return null;
    g.used = true;
    return { ...g };
  });
  if (!g || g.agentId !== agent.id) throw new OAuthError("invalid_grant", "授權碼無效、已使用或已過期");
  if (g.redirectUri !== redirectUri) throw new OAuthError("invalid_grant", "redirect_uri 與授權時不同");
  const challenge = createHash("sha256").update(verifier ?? "").digest("base64url");
  if (!verifier || challenge !== g.codeChallenge) throw new OAuthError("invalid_grant", "code_verifier 不符");
  return issueTokens(agent, g.resource, { refresh: { by: g.by } });
}

export async function refreshTokens(agent: AiAgent, token: string) {
  const h = sha256(token);
  const g = await update((s) => {
    assertCurrent(s, agent);
    const g = s.aiAgentGrants?.[h];
    if (!g || g.agentId !== agent.id || g.kind !== "refresh" || g.exp < Date.now()) return null;
    delete s.aiAgentGrants![h];
    return g;
  });
  if (!g || g.agentId !== agent.id) throw new OAuthError("invalid_grant", "refresh_token 無效或已過期");
  return issueTokens(agent, g.resource, { refresh: { by: g.by } });
}

export async function revokeToken(agent: AiAgent, token: string) {
  await update((s) => {
    const g = s.aiAgentGrants?.[sha256(token)];
    if (g && g.agentId === agent.id) delete s.aiAgentGrants![sha256(token)];
  });
}

// Info: (20261209 - Luphia) ───────────────────────── 呼叫頻率 ─────────────────────────

const g = globalThis as unknown as { cafecaAgentCalls?: Map<string, number[]> };
/** Info: (20261209 - Luphia) 每個 Agent 每分鐘的 MCP 呼叫數；超過時回傳需等待的秒數 */
export function callRateLimit(agentId: string): number | null {
  g.cafecaAgentCalls ??= new Map();
  const now = Date.now();
  const list = (g.cafecaAgentCalls.get(agentId) ?? []).filter((t) => t > now - 60_000);
  if (list.length >= QUOTA.callsPerMinute()) {
    g.cafecaAgentCalls.set(agentId, list);
    return Math.max(1, Math.ceil((list[0] + 60_000 - now) / 1000));
  }
  list.push(now);
  g.cafecaAgentCalls.set(agentId, list);
  return null;
}

// Info: (20261209 - Luphia) ───────────────────────── 用戶連結 ─────────────────────────

const connActive = (c: AiAgentConnection, now = Date.now()) => !c.revokedAt && !c.blockedAt && (c.expiresAt === null || c.expiresAt > now);
const connStatus = (c: AiAgentConnection, now = Date.now()) =>
  c.blockedAt || c.revokedAt ? "revoked" : c.expiresAt !== null && c.expiresAt <= now ? "expired" : "active";

export function consentTarget(s: Store, a: AiAgent, me: string): ConsentTarget {
  const c = s.aiAgentConnections?.[connKey(a.id, me)];
  const v = s.entities?.[lower(a.entity)]?.application?.id;
  return { agentId: a.id, name: a.name, company: entityName(s, a.entity), entity: a.entity, purpose: a.purpose,
    expiresAt: c?.expiresAt ?? null, version: fingerprint([v, a.secretRotatedAt, a.updatedAt, a.statusAt, c?.consentId,
      c?.updatedAt, c?.revokedAt, c?.expiresAt, c?.scopes, c?.blockedAt, c?.shareHandle, c?.emailImportant]) };
}

/** Info: (20261209 - Luphia) 連結頁：Agent 公開資料與我目前的授權 */
export async function connectInfo(agentId: string, me: Address | null) {
  const s = await read();
  const a = s.aiAgents?.[agentId];
  if (!a || a.status === "revoked") throw new HttpError(404, "找不到這個智能代理");
  const c = me ? s.aiAgentConnections?.[connKey(agentId, me)] : undefined;
  return {
    agent: publicAgent(s, a),
    target: me ? consentTarget(s, a, me) : null,
    available: AVAILABLE_SCOPES,
    connection: c ? userConnection(s, c) : null,
    hasEmail: me ? !!s.emails?.[lower(me)] : false,
    hasHandle: me ? !!(s.profiles[getAddress(me)] ?? s.profiles[lower(me)])?.handle : false,
  };
}

function userConnection(s: Store, c: AiAgentConnection) {
  return {
    agentId: c.agentId,
    scopes: c.scopes,
    shareHandle: c.shareHandle,
    emailImportant: c.emailImportant,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    expiresAt: c.expiresAt,
    status: connStatus(c),
    blocked: !!c.blockedAt,
    lastActionAt: c.lastActionAt ?? null,
  };
}

const REF_RE = /^[A-Za-z0-9._~-]{1,128}$/;

export async function connectAgent(actor: Actor, p: AgentOptions, origin: string, proof: Proof) {
  const me = actor.address;
  insist(typeof p.agentId === "string" && Array.isArray(p.scopes) && p.scopes.every(x => typeof x === "string") &&
    (p.ref === undefined || typeof p.ref === "string") && [p.shareHandle, p.emailImportant].every(x => x === undefined || typeof x === "boolean"),
  "連結參數格式錯誤");
  const ref = p.ref?.trim() || undefined;
  if (ref && !REF_RE.test(ref)) throw new HttpError(400, "連結參數格式錯誤");
  const days = p.days ?? null;
  if (days !== null && ![30, 90, 365].includes(days)) throw new HttpError(400, "有效期只能是 30、90、365 天或不設期限");
  const out = await update((s) => {
    const a = s.aiAgents?.[p.agentId];
    if (!a || a.status === "revoked") throw new HttpError(404, "找不到這個智能代理");
    if (a.status !== "active" || a.needsRotation || !entityUsable(s, a.entity)) throw new HttpError(409, "這個智能代理目前無法連結");
    const scopes = [...new Set(p.scopes)].filter((x): x is AgentScope => a.scopes.includes(x as AgentScope) && AVAILABLE_SCOPES.includes(x as AgentScope));
    if (!scopes.length || scopes.length !== p.scopes.length) throw new HttpError(400, "請重新勾選有效的權限");
    s.aiAgentConnections ??= {};
    const key = connKey(a.id, me);
    const cur = s.aiAgentConnections[key];
    if (cur?.blockedAt) throw new HttpError(409, "你已封鎖這個智能代理，請先在「設定 → 智能代理」解除封鎖");
    insist(!p.shareHandle || !!(s.profiles[me] ?? s.profiles[lower(me)])?.handle, "請先設定代稱");
    insist(!p.emailImportant || !!s.emails?.[lower(me)], "請先設定聯絡信箱");
    const auth = takeAction(s, actor, origin, "agent.connect", connectionFields(consentTarget(s, a, me), p), proof);
    const now = Date.now();
    const c: AiAgentConnection = {
      agentId: a.id,
      account: lower(me),
      sub: cur?.sub ?? newAgentSub(s),
      scopes,
      consentId: auth.ticket.id,
      shareHandle: !!p.shareHandle,
      emailImportant: !!p.emailImportant,
      ref,
      createdAt: cur && connActive(cur, now) ? cur.createdAt : now,
      updatedAt: now,
      expiresAt: days === null ? null : now + days * DAY,
      lastActionAt: cur?.lastActionAt,
    };
    cancelAgentInvites(s, c.account, a.id);
    if (scopes.includes("chat")) c.chatGrant = opaqueId();
    s.aiAgentConnections[key] = c;
    return userConnection(s, c);
  });
  await writeAudit({ who: me, action: "agent.connect", agent: p.agentId, scopes: out.scopes, expiresAt: out.expiresAt });
  return out;
}

export async function myAgentConnections(me: Address) {
  const s = await read();
  const now = Date.now();
  const notices = Object.values(s.aiAgentNotices ?? {}).filter((n) => n.account === lower(me));
  return Object.values(s.aiAgentConnections ?? {})
    .filter((c) => c.account === lower(me) && (connActive(c, now) || c.blockedAt || (c.revokedAt ?? 0) > now - 90 * DAY || (c.expiresAt ?? now) > now - 90 * DAY))
    .map((c) => {
      const a = s.aiAgents?.[c.agentId];
      const mine = notices.filter((n) => n.agentId === c.agentId).sort((x, y) => y.createdAt - x.createdAt);
      return {
        ...userConnection(s, c),
        agent: a ? publicAgent(s, a) : null,
        recent: mine.slice(0, 5).map((n) => ({ id: n.id, kind: "notify" as const, title: n.title, at: n.createdAt })),
        noticeCount30d: mine.filter((n) => n.createdAt > now - 30 * DAY).length,
      };
    })
    .sort((x, y) => (y.lastActionAt ?? y.updatedAt) - (x.lastActionAt ?? x.updatedAt));
}

export async function changeConnection(me: Address, agentId: string, action: "revoke" | "block" | "unblock" | "report" | "email", p: { reason?: string; emailImportant?: boolean } = {}) {
  const key = connKey(agentId, me);
  const result = await update((s) => {
    const a = s.aiAgents?.[agentId];
    if (!a) throw new HttpError(404, "找不到這個智能代理");
    s.aiAgentConnections ??= {};
    const now = Date.now();
    let c = s.aiAgentConnections[key];
    if (!c && (action === "block" || action === "report")) {
      // Info: (20261209 - Luphia) 沒連結過也可以封鎖或檢舉（例如從別人轉傳的連結頁）
      c = s.aiAgentConnections[key] = { agentId, account: lower(me), sub: newAgentSub(s), scopes: [], shareHandle: false, emailImportant: false, createdAt: now, updatedAt: now, expiresAt: null, revokedAt: now };
    }
    if (!c) throw new HttpError(404, "你沒有連結這個智能代理");
    let suspended = false;
    if (action === "revoke") c.revokedAt ??= now;
    if (action === "block") {
      c.blockedAt = now;
      c.revokedAt ??= now;
    }
    if (action === "unblock") delete c.blockedAt;
    if (action === "email") c.emailImportant = !!p.emailImportant && !!s.emails?.[lower(me)];
    if (action === "report") {
      const reason = (p.reason ?? "").trim().slice(0, 300) || "未填寫原因";
      s.aiAgentReports ??= [];
      s.aiAgentReports.push({ agentId, account: lower(me), reason, at: now });
      c.blockedAt ??= now;
      c.revokedAt ??= now;
      const since = now - 7 * DAY;
      const distinct = new Set(s.aiAgentReports.filter((r) => r.agentId === agentId && r.at > since).map((r) => r.account)).size;
      if (distinct >= QUOTA.reportsToSuspend() && a.status === "active") {
        invalidateTokens(s, a);
        a.status = "suspended";
        a.statusAt = now;
        a.statusReason = `7 天內 ${distinct} 位用戶檢舉，待複核`;
        suspended = true;
      }
    }
    if (c.revokedAt) {
      delete c.chatGrant;
      cancelAgentInvites(s, c.account, a.id);
    }
    c.updatedAt = now;
    return { connection: userConnection(s, c), suspended };
  });
  await writeAudit({ who: me, action: `agent.${action}`, agent: agentId, reason: action === "report" ? p.reason?.slice(0, 300) : undefined, autoSuspended: result.suspended || undefined });
  return result.connection;
}

// Info: (20261209 - Luphia) ───────────────────────── MCP 工具的實作 ─────────────────────────

export function connectLink(origin: string, agentId: string, ref?: string) {
  if (ref !== undefined && !REF_RE.test(ref)) throw new HttpError(400, "ref 只能使用英數字與 . _ ~ -，最長 128 字");
  const u = new URL(`/agent/${agentId}`, origin);
  if (ref) u.searchParams.set("ref", ref);
  return u.toString();
}

const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);

export async function listConnections(agent: AiAgent, p: { status?: "active" | "all"; updated_since?: string; cursor?: string; limit?: number }) {
  const s = await read();
  assertCurrent(s, agent);
  const now = Date.now();
  const since = p.updated_since ? Date.parse(p.updated_since) : 0;
  if (p.updated_since && !Number.isFinite(since)) throw new HttpError(400, "updated_since 需為 ISO 8601 時間");
  const limit = Math.min(100, Math.max(1, Math.round(p.limit ?? 50)));
  const offset = Math.max(0, Number(p.cursor ?? 0) || 0);
  const all = Object.values(s.aiAgentConnections ?? {})
    .filter((c) => c.agentId === agent.id && c.scopes.length && (p.status === "all" || connActive(c, now)) && (!since || c.updatedAt >= since))
    .sort((x, y) => x.createdAt - y.createdAt || x.sub.localeCompare(y.sub));
  const page = all.slice(offset, offset + limit).map((c) => {
    const status = connStatus(c, now);
    return {
      user_id: c.sub,
      status,
      permissions: status === "active" ? c.scopes : [],
      handle: status === "active" && c.shareHandle ? (s.profiles[c.account]?.handle ?? null) : null,
      ref: c.ref ?? null,
      connected_at: iso(c.createdAt),
      updated_at: iso(c.updatedAt),
      expires_at: iso(c.expiresAt),
    };
  });
  return { connections: page, next_cursor: offset + limit < all.length ? String(offset + limit) : null, total: all.length };
}

function findConnection(s: Store, agentId: string, sub: string) {
  return Object.values(s.aiAgentConnections ?? {}).find((c) => c.agentId === agentId && c.sub === sub);
}

export class QuotaError extends Error {
  constructor(
    message: string,
    public retryAfter: number,
  ) {
    super(message);
  }
}

export async function notifyUser(agent: AiAgent, p: { user_id: string; title: string; body: string; url?: string; importance?: "normal" | "important" }) {
  const title = (p.title ?? "").replace(/\s+/g, " ").trim();
  const body = (p.body ?? "").trim();
  if (!title) throw new HttpError(400, "title 不能空白");
  if ([...title].length > QUOTA.titleMax) throw new HttpError(400, `title 最多 ${QUOTA.titleMax} 字`);
  if (!body) throw new HttpError(400, "body 不能空白");
  if ([...body].length > QUOTA.bodyMax) throw new HttpError(400, `body 最多 ${QUOTA.bodyMax} 字`);
  const url = p.url?.trim() || undefined;
  if (url) {
    let u: URL | null = null;
    try {
      u = new URL(url);
    } catch {
      /* Info: (20261209 - Luphia) 下方處理 */
    }
    if (!u || u.protocol !== "https:" || url.length > 500) throw new HttpError(400, "url 需為 https:// 開頭、最長 500 字");
  }
  const importance = p.importance === "important" ? "important" : "normal";

  const res = await update((s) => {
    assertCurrent(s, agent);
    const c = findConnection(s, agent.id, p.user_id);
    const now = Date.now();
    if (!c || !connActive(c, now) || !c.scopes.includes("notify")) throw new HttpError(404, "這位用戶沒有連結這個智能代理、已撤銷授權，或沒有授權傳送通知");
    s.aiAgentNotices ??= {};
    for (const [k, n] of Object.entries(s.aiAgentNotices)) if (n.createdAt < now - NOTICE_KEEP) delete s.aiAgentNotices[k];
    const mine = Object.values(s.aiAgentNotices).filter((n) => n.agentId === agent.id);
    const toUser = mine.filter((n) => n.account === c.account);
    const hour = toUser.filter((n) => n.createdAt > now - HOUR);
    const day = toUser.filter((n) => n.createdAt > now - DAY);
    const total = mine.filter((n) => n.createdAt > now - DAY);
    const perDay = agent.quota?.notifyPerDay ?? QUOTA.notifyPerAgentDay();
    const wait = (list: AiAgentNotice[], span: number) => Math.max(1, Math.ceil((Math.min(...list.map((n) => n.createdAt)) + span - now) / 1000));
    if (hour.length >= QUOTA.notifyPerUserHour()) throw new QuotaError(`對同一位用戶每小時最多 ${QUOTA.notifyPerUserHour()} 則通知`, wait(hour, HOUR));
    if (day.length >= QUOTA.notifyPerUserDay()) throw new QuotaError(`對同一位用戶每日最多 ${QUOTA.notifyPerUserDay()} 則通知`, wait(day, DAY));
    if (total.length >= perDay) throw new QuotaError(`這個智能代理每日最多 ${perDay} 則通知`, wait(total, DAY));
    const id = "ntc_" + b64url(randomBytes(12));
    const n: AiAgentNotice = { id, agentId: agent.id, account: c.account, title, body, url, importance, createdAt: now };
    s.aiAgentNotices[id] = n;
    c.lastActionAt = now;
    return {
      notice: n,
      email: importance === "important" && c.emailImportant,
      left: { hour: QUOTA.notifyPerUserHour() - hour.length - 1, day: QUOTA.notifyPerUserDay() - day.length - 1 },
      companyName: entityName(s, agent.entity),
    };
  });

  let email: { sent: boolean; reason?: string } | undefined;
  if (res.email) {
    const mail = await import("./email");
    email = await mail.notify(
      res.notice.account,
      `[AI] ${agent.name}：${title}`,
      `${body}${url ? `\n\n${url}` : ""}\n\n這則通知由智能代理「${agent.name}」（負責公司：${res.companyName}）透過 CAFECA 送出，不是 CAFECA 官方訊息。\n你可以在 CAFECA「設定 → 智能代理」撤銷、封鎖或檢舉這個智能代理。`,
    );
    await update((s) => {
      const n = s.aiAgentNotices?.[res.notice.id];
      if (n) n.email = email;
    });
  }
  await writeAudit({ who: `agent:${agent.id}`, action: "agent.notify", account: res.notice.account, notice: res.notice.id, importance, email: email?.sent });
  return {
    notice_id: res.notice.id,
    delivered_to: email?.sent ? ["inbox", "email"] : ["inbox"],
    quota_remaining: { this_user_hour: res.left.hour, this_user_day: res.left.day },
  };
}

// Info: (20261209 - Luphia) ───────────────────────── 用戶收件匣 ─────────────────────────

export async function myNotices(me: Address, limit = 50, agentId?: string) {
  const s = await read();
  const list = Object.values(s.aiAgentNotices ?? {})
    .filter((n) => n.account === lower(me) && (!agentId || n.agentId === agentId))
    .sort((x, y) => y.createdAt - x.createdAt);
  return {
    unread: list.filter((n) => !n.readAt).length,
    notices: list.slice(0, Math.min(200, limit)).map((n) => {
      const a = s.aiAgents?.[n.agentId];
      return {
        id: n.id,
        title: n.title,
        body: n.body,
        url: n.url ?? null,
        importance: n.importance,
        createdAt: n.createdAt,
        read: !!n.readAt,
        agent: a ? { id: a.id, name: a.name, company: entityName(s, a.entity) } : null,
      };
    }),
  };
}

export async function readNotices(me: Address, ids: string[] | "all", agentId?: string) {
  return update((s) => {
    const now = Date.now();
    let n = 0;
    for (const x of Object.values(s.aiAgentNotices ?? {})) {
      if (x.account !== lower(me) || x.readAt) continue;
      if (agentId && x.agentId !== agentId) continue;
      if (ids === "all" || ids.includes(x.id)) {
        x.readAt = now;
        n++;
      }
    }
    return n;
  });
}

/**
 * Info: (20261211 - Luphia)
 * 邀請已連結的用戶開啟「對話」（第二期權限；AGENT_CHAT=1 才開放，預設關閉，等條款公告生效）。
 * 智能代理必須在登記時申請「對話」權限；用戶在聊天頁的「邀請」區同意後才會取得。
 */
export async function inviteChat(agent: AiAgent, p: { user_id: string; reason: string }) {
  const reason = (p.reason ?? "").replace(/\s+/g, " ").trim();
  if (!reason) throw new HttpError(400, "reason 不能空白");
  if (!agent.scopes.includes("chat")) throw new HttpError(403, "這個智能代理沒有申請「對話」權限");
  const s = await read();
  assertCurrent(s, agent);
  const c = findConnection(s, agent.id, p.user_id);
  if (!c || !connActive(c, Date.now())) throw new HttpError(404, "這位用戶沒有連結這個智能代理，或已撤銷授權");
  if (c.scopes.includes("chat")) return { status: "already_granted" };
  const { sendAgentInvite } = await import("./chat-invites");
  return { status: "sent", ...(await sendAgentInvite(agent.id, c.account, reason)) };
}

/** Info: (20261210 - Luphia) 聊天頁的智能代理清單：每個傳過通知的智能代理一列（最後一則、未讀數） */
export async function agentThreads(me: Address) {
  const s = await read();
  const by = new Map<string, { last: { title: string; at: number }; unread: number }>();
  const add = (agentId: string, title: string, at: number, unread: boolean) => {
    const cur = by.get(agentId) ?? { last: { title, at }, unread: 0 };
    if (at >= cur.last.at) cur.last = { title, at };
    if (unread) cur.unread++;
    by.set(agentId, cur);
  };
  for (const n of Object.values(s.aiAgentNotices ?? {})) if (n.account === lower(me)) add(n.agentId, n.title, n.createdAt, !n.readAt);
  for (const m of Object.values(s.aiAgentMessages ?? {})) if (m.account === lower(me) && m.createdAt > Date.now() - MSG_KEEP) add(m.agentId, m.from === "user" ? `你：${m.text}` : m.text, m.createdAt, m.from === "agent" && !m.readAt);
  return [...by.entries()]
    .map(([id, t]) => {
      const a = s.aiAgents?.[id];
      return {
        agent: a ? { id: a.id, name: a.name, company: entityName(s, a.entity) } : { id, name: "已刪除的智能代理", company: "" },
        last: t.last,
        unread: t.unread,
      };
    })
    .sort((x, y) => y.last.at - x.last.at);
}

// Info: (20261211 - Luphia) ───────────────────────── 對話（第二期「對話」權限） ─────────────────────────

const MSG_KEEP = NOTICE_KEEP;
const cleanText = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "");

export function pruneMessages(s: Store, now = Date.now()) {
  for (const [k, m] of Object.entries(s.aiAgentMessages ?? {})) if (m.createdAt < now - MSG_KEEP) delete s.aiAgentMessages![k];
}

function nextSeq(s: Store, agentId: string) {
  s.aiAgentMsgSeq ??= {};
  s.aiAgentMsgSeq[agentId] = (s.aiAgentMsgSeq[agentId] ?? 0) + 1;
  return s.aiAgentMsgSeq[agentId];
}

/** Info: (20261211 - Luphia) 智能代理傳訊息給用戶（MCP send_message；需要用戶授權「對話」） */
export async function agentSendMessage(agent: AiAgent, p: { user_id: string; text: string }) {
  const text = cleanText(p.text);
  if (!text) throw new HttpError(400, "text 不能空白");
  if ([...text].length > QUOTA.chatMax) throw new HttpError(400, `text 最多 ${QUOTA.chatMax} 字`);
  return update((s) => {
    assertCurrent(s, agent);
    const c = findConnection(s, agent.id, p.user_id);
    const now = Date.now();
    if (!chatEnabledFor(s, agent.id) || !c || !connActive(c, now) || !c.scopes.includes("chat")) throw new HttpError(404, "這位用戶沒有連結這個智能代理、已撤銷授權，或沒有授權「對話」");
    pruneMessages(s, now);
    s.aiAgentMessages ??= {};
    const mine = Object.values(s.aiAgentMessages).filter((m) => m.agentId === agent.id && m.account === c.account && m.from === "agent");
    const hour = mine.filter((m) => m.createdAt > now - HOUR);
    const day = mine.filter((m) => m.createdAt > now - DAY);
    const wait = (list: AiAgentMessage[], span: number) => Math.max(1, Math.ceil((Math.min(...list.map((m) => m.createdAt)) + span - now) / 1000));
    if (hour.length >= QUOTA.chatPerUserHour()) throw new QuotaError(`同一位用戶每小時最多 ${QUOTA.chatPerUserHour()} 則訊息`, wait(hour, HOUR));
    if (day.length >= QUOTA.chatPerUserDay()) throw new QuotaError(`同一位用戶每日最多 ${QUOTA.chatPerUserDay()} 則訊息`, wait(day, DAY));
    const id = `msg_${randomBytes(9).toString("base64url")}`;
    const m: AiAgentMessage = { id, agentId: agent.id, account: c.account, from: "agent", chatGrant: c.chatGrant ??= opaqueId(), text, seq: nextSeq(s, agent.id), createdAt: now };
    s.aiAgentMessages[id] = m;
    return { message_id: id, seq: m.seq, sent_at: new Date(now).toISOString() };
  });
}

/**
 * Info: (20261211 - Luphia)
 * 智能代理讀取用戶傳來的訊息（MCP list_messages）：since＝上次回傳的 next_seq；
 * 只列出用戶傳的訊息（user_id 為這位用戶在這個智能代理的專屬代號），取走後標為已送達。
 */
export async function agentListMessages(agent: AiAgent, p: { since?: number; user_id?: string; limit?: number }) {
  const limit = Math.min(100, Math.max(1, Math.floor(p.limit ?? 50)));
  const since = Math.max(0, Math.floor(p.since ?? 0));
  return update((s) => {
    const now = Date.now();
    if (!chatEnabledFor(s, agent.id)) throw new HttpError(403, "對話已暫停");
    assertCurrent(s, agent);
    const grants = new Map(Object.values(s.aiAgentConnections ?? {})
      .filter(c => c.agentId === agent.id && connActive(c, now) && c.scopes.includes("chat") && c.chatGrant &&
        (!p.user_id || c.sub === p.user_id)).map(c => [c.account, c]));
    if (p.user_id && !grants.size) throw new HttpError(404, "找不到這位用戶");
    const batch = Object.values(s.aiAgentMessages ?? {})
      .filter(m => m.agentId === agent.id && m.from === "user" && m.seq > since && m.createdAt > now - MSG_KEEP &&
        !!m.chatGrant && grants.get(m.account)?.chatGrant === m.chatGrant)
      .sort((a, b) => a.seq - b.seq).slice(0, limit + 1);
    const list = batch.slice(0, limit);
    for (const m of list) m.deliveredAt ??= now;
    const next = list.length ? list[list.length - 1].seq : since;
    const more = batch.length > limit;
    return {
      messages: list.map((m) => ({ message_id: m.id, seq: m.seq, user_id: grants.get(m.account)!.sub, text: m.text, sent_at: new Date(m.createdAt).toISOString() })),
      next_seq: next,
      has_more: more,
    };
  });
}

/** Info: (20261211 - Luphia) 用戶的對話頁：通知與訊息依時間排列；能不能回覆（有「對話」權限且連結有效） */
export async function agentConversation(me: Address, agentId: string, limit = 200) {
  const s = await read();
  const key = lower(me);
  const a = s.aiAgents?.[agentId];
  const c = Object.values(s.aiAgentConnections ?? {}).find((x) => x.agentId === agentId && x.account === key);
  const notices = Object.values(s.aiAgentNotices ?? {})
    .filter((n) => n.agentId === agentId && n.account === key)
    .map((n) => ({ kind: "notice" as const, id: n.id, title: n.title, body: n.body, url: n.url ?? null, importance: n.importance, at: n.createdAt, read: !!n.readAt }));
  const messages = Object.values(s.aiAgentMessages ?? {})
    .filter((m) => m.agentId === agentId && m.account === key && m.createdAt > Date.now() - MSG_KEEP)
    .map((m) => ({ kind: "message" as const, id: m.id, from: m.from, text: m.text, at: m.createdAt, read: m.from === "user" || !!m.readAt, delivered: m.from === "user" ? !!m.deliveredAt : true }));
  const items = [...notices, ...messages].sort((x, y) => x.at - y.at).slice(-limit);
  return {
    agent: a ? { id: a.id, name: a.name, company: entityName(s, a.entity) } : { id: agentId, name: "已刪除的智能代理", company: "" },
    canReply: chatEnabledFor(s, agentId) && !!c && connActive(c) && c.scopes.includes("chat"),
    items,
  };
}

/** Info: (20261211 - Luphia) 用戶回覆智能代理 */
export async function userSendToAgent(me: Address, agentId: string, textInput: unknown) {
  const text = cleanText(textInput);
  if (!text) throw new HttpError(400, "訊息不能是空的");
  if ([...text].length > QUOTA.chatMax) throw new HttpError(400, `訊息最多 ${QUOTA.chatMax} 字`);
  const r = await update((s) => {
    const a = s.aiAgents?.[agentId];
    const c = Object.values(s.aiAgentConnections ?? {}).find((x) => x.agentId === agentId && x.account === lower(me));
    if (!a || !chatEnabledFor(s, agentId) || !c || !connActive(c) || !c.scopes.includes("chat")) throw new HttpError(403, "這個智能代理目前不能對話（沒有授權「對話」、已撤銷或已停用）");
    const now = Date.now();
    pruneMessages(s, now);
    s.aiAgentMessages ??= {};
    const recent = Object.values(s.aiAgentMessages).filter((m) => m.account === lower(me) && m.agentId === agentId && m.from === "user" && m.createdAt > now - HOUR);
    if (recent.length >= QUOTA.userChatPerHour()) throw new HttpError(429, `每小時最多傳 ${QUOTA.userChatPerHour()} 則訊息給同一個智能代理`);
    const id = `msg_${randomBytes(9).toString("base64url")}`;
    s.aiAgentMessages[id] = { id, agentId, account: lower(me), from: "user", chatGrant: c.chatGrant ??= opaqueId(), text, seq: nextSeq(s, agentId), createdAt: now };
    return { id, at: now };
  });
  return r;
}

/** Info: (20261211 - Luphia) 開啟對話頁：智能代理傳來的訊息標為已讀 */
export async function readAgentMessages(me: Address, agentId: string) {
  return update((s) => {
    let n = 0;
    for (const m of Object.values(s.aiAgentMessages ?? {}))
      if (m.agentId === agentId && m.account === lower(me) && m.from === "agent" && !m.readAt) {
        m.readAt = Date.now();
        n++;
      }
    return n;
  });
}

/** Info: (20261209 - Luphia) 帳號刪除時清掉這位用戶的 Agent 授權與通知 */
export function removeAgentData(s: Store, account: string) {
  const key = lower(account);
  let n = 0;
  for (const [k, c] of Object.entries(s.aiAgentConnections ?? {}))
    if (c.account === key) {
      delete s.aiAgentConnections![k];
      n++;
    }
  for (const [k, x] of Object.entries(s.aiAgentNotices ?? {}))
    if (x.account === key) {
      delete s.aiAgentNotices![k];
      n++;
    }
  for (const [k, m] of Object.entries(s.aiAgentMessages ?? {}))
    if (m.account === key) {
      delete s.aiAgentMessages![k];
      n++;
    }
  return n;
}

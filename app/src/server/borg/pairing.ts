import "server-only";
import { memberLevel, requireMemberLevel } from "./qualification";
import { randomBytes } from "crypto";
import { getAddress, isAddress, keccak256, type Address, type Hex } from "viem";
import { writeAudit } from "../audit";
import { notify } from "../email";
import { approveDigest } from "@/lib/borg-execution";
import type { Actor } from "../access";
export { approveDigest } from "@/lib/borg-execution";
import type { WebAuthnSig } from "../passkey-auth/webauthn-verify";
import { HttpError } from "../session";
import { read, update, type BorgPair, type Store } from "../store";
import { websiteOnly } from "../activation/website-policy";
import type { DroneAuth } from "./drone-auth";
import { persistNonce } from "./gateway";
import { requirePermit } from "./authority";
import { requireBorg } from "./config";
import { issueOwnerCredential } from "./issuer";
import { kycOf, ownerSalt, predictOwner } from "./owner";
import { enableOwner, verifyAccountPasskey } from "./relay";

/**
 * Info: (20261211 - Luphia)
 * 配對：新的 drone 經 CAFECA（發行者）加入主人（Borg 配對規格第 2 版，2026-12-11 定案）。
 * - drone 端以 cafeca_pair_open／wait／cancel 呼叫（/api/borg/drone，drone 金鑰簽章；不要求已是會員）
 * - 方式 A：drone 給主人合約地址 → CAFECA 以系統通知請主人同意；方式 B：drone 顯示 QR → 會員在 /borg/pair 送出 code 後同意
 * - 同意＝會員以 Passkey 簽 approveDigest（不只看登入狀態），CAFECA 再簽主人身分憑證（第 1／2 版依協定）
 * - label 由 drone 提供、不可信：去掉控制字元與網址，顯示時標示來源
 */

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

export const PAIR = {
  ttlA: 7 * 86_400_000,
  ttlB: 10 * 60_000,
  perDroneHour: 5,
  perIpHour: 20,
  pendingPerIp: 20,
  pendingPerOwner: 10,
  pendingTotal: 5_000,
  cooldown: 7 * 86_400_000,
  codeTries: 5,
  keep: 30 * 86_400_000,
  waitMax: 25,
} as const;

const lower = (a: string) => a.toLowerCase();
const HOUR = 3_600_000;
const origin = () => process.env.PUBLIC_ORIGIN?.split(",")[0]?.trim() || "https://cafeca.io";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;


/** Info: (20261211 - Luphia) RFC 4648 base32（小寫、不補 =）→ 位元組；26 個字元 = 16 個位元組 */
export function base32Decode(s: string): Uint8Array | null {
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  if (!/^[a-z2-7]+$/.test(s)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    value = (value << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null; // Info: (20261211 - Luphia) 尾端多餘的位元必須是 0
  return new Uint8Array(out);
}

/** Info: (20261211 - Luphia) label：去掉控制字元與網址，最多 64 字 */
export function cleanLabel(v: unknown): string {
  if (typeof v !== "string") return "";
  return [...v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\s+/g, " ").trim()].slice(0, 64).join("");
}

// Info: (20261211 - Luphia) ───────────────────────── 限速（記憶體）與清理 ─────────────────────────

const g = globalThis as unknown as { cafecaPairHits?: Map<string, number[]> };
const hits = () => (g.cafecaPairHits ??= new Map());
function hit(key: string, limit: number) {
  const now = Date.now();
  const list = (hits().get(key) ?? []).filter((t: number) => t > now - HOUR);
  if (list.length >= limit) {
    hits().set(key, list);
    return false;
  }
  list.push(now);
  hits().set(key, list);
  return true;
}

/** Info: (20261211 - Luphia) 到期：pending 過期 → expired（去掉 label 與 code）；結束 30 天後刪除紀錄。回傳這次到期的配對（稽核用） */
function tidy(s: Store, now = Date.now()) {
  const expired: BorgPair[] = [];
  for (const [id, p] of Object.entries(s.borgPairs ?? {})) {
    if ((p.status === "pending" || p.status === "approved") && p.expiresAt <= now) {
      if (p.status === "pending") expired.push({ ...p });
      p.status = "expired";
      p.endedAt = p.expiresAt;
      p.label = "";
      delete p.codeHash;
      delete p.result;
    }
    if (p.status !== "pending" && p.status !== "approved" && (p.endedAt ?? p.createdAt) < now - PAIR.keep) delete s.borgPairs![id];
  }
  for (const [k, t] of Object.entries(s.borgPairCooldown ?? {})) if (t <= now) delete s.borgPairCooldown![k];
  return expired;
}

async function auditExpired(list: BorgPair[]) {
  for (const p of list) await writeAudit({ who: "system", action: "borg.pair.expire", pair: p.id, drone: p.drone, mode: p.mode });
}

const isLive = (p: BorgPair, now = Date.now()) => p.status === "pending" && p.expiresAt > now;

// Info: (20261211 - Luphia) ───────────────────────── drone 端（JSON-RPC） ─────────────────────────

export async function pairOpen(droneAddr: Address, params: Record<string, unknown>, ip: string, auth?: DroneAuth) {
  const cfg = await requireBorg();
  const drone = lower(droneAddr);
  const hasOwner = params.owner !== undefined && params.owner !== null;
  const hasCode = params.code_hash !== undefined && params.code_hash !== null;
  if (hasOwner === hasCode) throw new RpcError(-32602, "owner 與 code_hash 必須恰好給一個");
  if (!Number.isInteger(params.chain_id)) throw new RpcError(-32602, "chain_id 必須是整數");
  if (params.chain_id !== cfg.chainId) throw new RpcError(-32012, `chain_id 不是這個發行者服務的鏈（${cfg.chainId}）`);
  const label = cleanLabel(params.label);
  let owner: Address | null = null;
  let codeHash: Hex | null = null;
  if (hasOwner) {
    if (typeof params.owner !== "string" || !isAddress(params.owner, { strict: false })) throw new RpcError(-32602, "owner 必須是主人合約地址");
    owner = getAddress(params.owner);
  } else {
    if (typeof params.code_hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(params.code_hash)) throw new RpcError(-32602, "code_hash 必須是 0x 加 64 個十六進位字元");
    codeHash = lower(params.code_hash) as Hex;
  }

  const r = await update((s) => {
    const expired = tidy(s);
    persistNonce(s, droneAddr, auth);
    s.borgPairs ??= {};
    const all = Object.values(s.borgPairs);
    const now = Date.now();
    // Info: (20261211 - Luphia) 冪等：同一隻 drone 對同一位主人已有待處理的配對
    if (owner) {
      const same = all.find((p) => isLive(p, now) && p.mode === "A" && p.drone === drone && p.owner === lower(owner!));
      if (same) return { pair: same, created: false, expired };
    }
    if (!hit(`drone:${drone}`, PAIR.perDroneHour)) throw new RpcError(-32005, `每隻 drone 每小時最多開啟 ${PAIR.perDroneHour} 次配對`);
    if (!hit(`ip:${ip}`, PAIR.perIpHour)) throw new RpcError(-32005, "這個來源開啟配對的次數過多，請稍後再試");
    const live = all.filter((p) => isLive(p, now));
    if (live.filter((p) => p.ip === ip).length >= PAIR.pendingPerIp) throw new RpcError(-32005, "這個來源待處理的配對過多");
    if (live.length >= PAIR.pendingTotal) throw new RpcError(-32005, "目前待處理的配對過多，請稍後再試");
    let account: string | undefined;
    let silent = false;
    if (owner) {
      account = Object.values(s.borgOwners ?? {}).find((o) => lower(o.owner) === lower(owner!))?.account;
      if (!account) throw new RpcError(-32010, "這個地址不是 CAFECA 會員的主人合約；請改用 QR code 配對，或向其他發行者取得憑證");
      if (live.filter((p) => p.mode === "A" && p.account === account && !p.silent).length >= PAIR.pendingPerOwner) throw new RpcError(-32005, "這位主人待處理的請求過多");
      silent = (s.borgPairCooldown?.[`${drone}|${account}`] ?? 0) > now;
    }
    const id = randomBytes(12).toString("base64url");
    const p: BorgPair = {
      id,
      drone,
      mode: owner ? "A" : "B",
      ...(owner ? { owner: lower(owner), account, ...(silent ? { silent } : {}) } : { codeHash: codeHash!, codeTries: 0 }),
      label,
      chainId: cfg.chainId,
      ip,
      createdAt: now,
      expiresAt: now + (owner ? PAIR.ttlA : PAIR.ttlB),
      status: "pending",
    };
    s.borgPairs[id] = p;
    return { pair: p, created: true, expired };
  });
  await auditExpired(r.expired);
  const p = r.pair;
  if (r.created) {
    await writeAudit({ who: `drone:${drone}`, action: "borg.pair.open", pair: p.id, mode: p.mode, owner: p.owner, silent: !!p.silent });
    if (p.mode === "A" && !p.silent && p.account) {
      await notify(
        p.account,
        "CAFECA 區塊鏈智能代理要加入你的帳號",
        `區塊鏈智能代理 ${short(getAddress(p.drone))}${p.label ? `（由 drone 提供的名稱：${p.label}）` : ""} 請求以你為主人。\n請到「設定 → 區塊鏈智能代理」的加入請求，以 Passkey 同意或拒絕；7 天內沒有回應會自動失效。\n如果你沒有啟動這隻 drone，請拒絕。`,
        { url: "/settings/borg", importance: "important" },
      ).catch(() => undefined);
    }
  }
  return { pair: p.id, expires_at: Math.floor(p.expiresAt / 1000), ...(p.mode === "B" ? { url: `${origin()}/borg/pair` } : {}) };
}

function mine(s: Store, drone: Address, pairId: unknown) {
  const p = typeof pairId === "string" ? s.borgPairs?.[pairId] : undefined;
  if (!p || p.drone !== lower(drone) || p.status === "cancelled") throw new RpcError(-32011, "配對不存在、已過期或已取消");
  return p;
}

function livePair(s: Store, drone: Address, id: unknown) {
  const p = mine(s, drone, id);
  if (!websiteOnly()) return p;
  const permit = requirePermit(s, "agents");
  if (!s.borgSettings?.enabled || p.chainId !== permit.binding.chainId)
    throw new HttpError(403, "配對服務已停用");
  if (p.status === "approved" && p.result) {
    const d = s.borgDrones?.[lower(drone)];
    if (!p.account || !d || d.account !== p.account || d.status === "unlinked" ||
      !kycOf(s, p.account).l2 || !s.borgOwners?.[p.account]?.deployedAt ||
      s.borgOwners[p.account].owner !== d.owner || lower(d.owner) !== lower(p.result.owner) ||
      d.credentialHash !== keccak256(p.result.credential as Hex))
      throw new HttpError(403, "原配對已失效");
  }
  return p;
}

function waitResult(p: BorgPair) {
  if (p.status === "approved" && p.result)
    return {
      status: "approved" as const,
      owner: p.result.owner,
      nullifier: p.result.nullifier,
      credential: p.result.credential,
      chain_id: p.result.chainId,
      ...(p.result.expiresBlock !== null ? { expires_block: p.result.expiresBlock } : {}),
    };
  if (p.status === "declined") return { status: "declined" as const };
  if (p.status === "expired") return { status: "expired" as const };
  return { status: "pending" as const, expires_at: Math.floor(p.expiresAt / 1000) };
}

export async function pairWait(drone: Address, params: Record<string, unknown>) {
  const wait = Math.min(PAIR.waitMax, Math.max(0, Math.floor(Number(params.wait ?? 0)) || 0));
  const until = Date.now() + wait * 1000;
  for (;;) {
    // Info: (20270102 - Luphia) 等候時不重寫資料卷。回傳已核准內容前，重驗目前的授權、主人和簽發紀錄。
    let p = livePair(await read(), drone, params.pair);
    if ((p.status === "pending" || p.status === "approved") && p.expiresAt <= Date.now()) {
      const expired = await update(s => tidy(s));
      await auditExpired(expired);
      p = livePair(await read(), drone, params.pair);
    }
    if (websiteOnly() && p.status === "approved" && p.result) {
      const s = await read();
      p = livePair(s, drone, params.pair);
      if (p.status === "approved" && p.result && p.account) await requireMemberLevel(s, p.account);
      if (p.expiresAt <= Date.now()) return { status: "expired" as const };
    }
    if (p.status !== "pending" || Date.now() >= until) return waitResult(p);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export async function pairCancel(drone: Address, params: Record<string, unknown>) {
  const p = await update((s) => {
    const p = mine(s, drone, params.pair);
    if (p.status === "pending" || p.status === "approved") {
      p.status = "cancelled";
      p.endedAt = Date.now();
    }
    return { ...p };
  });
  await writeAudit({ who: `drone:${lower(drone)}`, action: "borg.pair.cancel", pair: p.id });
  return { ok: true };
}

// Info: (20261211 - Luphia) ───────────────────────── 會員端 ─────────────────────────

function view(s: Store, p: BorgPair, account: string) {
  const o = s.borgOwners?.[lower(account)];
  return {
    pair: p.id,
    mode: p.mode,
    drone: getAddress(p.drone),
    label: p.label,
    chainId: p.chainId,
    createdAt: p.createdAt,
    expiresAt: p.expiresAt,
    status: p.status,
    owner: o?.owner ?? null,
    /** Info: (20261211 - Luphia) 已有主人合約時直接簽這個摘要；沒有時先以 action=digest 取得（主人合約地址由這把 Passkey 決定） */
    digest: o ? approveDigest(p.chainId, p.id, getAddress(p.drone), getAddress(o.owner)) : null,
    l2: kycOf(s, account).l2,
  };
}

/** Info: (20261211 - Luphia) 「設定 → 區塊鏈智能代理」的加入請求（方式 A，拒絕冷卻期內的不列） */
export async function myPairRequests(account: string) {
  const s = await read();
  const now = Date.now();
  const requests = Object.values(s.borgPairs ?? {})
    .filter((p) => p.mode === "A" && p.account === lower(account) && !p.silent && isLive(p, now));
  if (requests.length && websiteOnly() && !await memberLevel(s, account)) return [];
  return requests.sort((a, b) => b.createdAt - a.createdAt).map((p) => view(s, p, account));
}

/** Info: (20261211 - Luphia) 配對頁讀取或送出 code（方式 B）：比對 keccak256(code) 後綁定這位會員 */
export async function openPair(account: string, pairId: string, code?: string) {
  if (websiteOnly()) await requireMemberLevel(await read(), account);
  const r = await update((s) => {
    const expired = tidy(s);
    const p = s.borgPairs?.[pairId];
    if (!p || !isLive(p)) return { error: "這個配對已過期或不存在，請在 drone 重新產生 QR code", expired };
    if (p.mode === "A") {
      if (p.account !== lower(account) || p.silent) return { error: "找不到這個配對", expired };
      return { view: view(s, p, account), expired };
    }
    if (p.account && p.account !== lower(account)) return { error: "這個配對已由其他會員開啟", expired };
    if (!p.account) {
      if (!code) return { error: "請重新掃描 drone 上的 QR code", expired };
      const bytes = base32Decode(code.trim().toLowerCase());
      if (!bytes || bytes.length !== 16 || keccak256(bytes) !== p.codeHash) {
        p.codeTries = (p.codeTries ?? 0) + 1;
        if (p.codeTries >= PAIR.codeTries) {
          p.status = "cancelled";
          p.endedAt = Date.now();
          return { error: "配對碼錯誤次數過多，這個配對已作廢；請在 drone 重新產生 QR code", expired };
        }
        return { error: "配對碼不正確，請重新掃描 drone 上的 QR code", expired };
      }
      p.account = lower(account);
    }
    return { view: view(s, p, account), expired };
  });
  await auditExpired(r.expired);
  if (r.error) throw new HttpError(409, r.error);
  return r.view!;
}

/** Info: (20261211 - Luphia) 還沒有主人合約時：這把 Passkey 會成為根 Passkey，主人合約地址由它決定，回傳要簽的同意摘要 */
export async function pairDigestFor(account: string, pairId: string, passkey: { qx?: string; qy?: string; rpIdHash?: string }) {
  const cfg = await requireBorg();
  const v = await openPair(account, pairId);
  if (v.owner) return { digest: v.digest!, owner: v.owner };
  if (!/^0x[0-9a-fA-F]{64}$/.test(passkey.qx ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(passkey.qy ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(passkey.rpIdHash ?? ""))
    throw new HttpError(400, "Passkey 公鑰格式錯誤");
  const owner = predictOwner(cfg.ownerFactory, cfg.protocol, await ownerSalt(account), passkey.qx as Hex, passkey.qy as Hex, lower(passkey.rpIdHash!) as Hex);
  return { digest: approveDigest(v.chainId, pairId, v.drone, owner), owner };
}

/**
 * Info: (20261211 - Luphia)
 * 同意：會員以 Passkey 簽同意摘要。沒有主人合約時，簽署的 Passkey 成為根 Passkey 並建立主人合約（一次確認）。
 * 之後簽主人身分憑證、把 drone 加為會員的 drone，drone 的 pair_wait 會收到結果。
 */
export async function approvePair(actor: Actor, origin: string, pairId: string, proof: { passkey?: { keyId: Hex; qx: Hex; qy: Hex }; sig?: WebAuthnSig }) {
  const cfg = await requireBorg();
  const account = actor.address;
  const v = await openPair(account, pairId);
  if (v.chainId !== cfg.chainId) throw new HttpError(409, "配對網路已改變");
  if (!v.l2) throw new HttpError(403, "成為區塊鏈智能代理主人需先完成實名驗證（L2）");
  let owner = v.owner as Address | null;
  if (owner) {
    await verifyAccountPasskey(actor, origin, approveDigest(v.chainId, pairId, v.drone, getAddress(owner)), proof.passkey, proof.sig);
  } else {
    // Info: (20261211 - Luphia) 主人合約地址由簽署的 Passkey 決定：以簽章裡的 rpIdHash 算出地址與摘要，驗證後以這把 Passkey 建立主人合約
    const ad = proof.sig?.authenticatorData ?? "";
    if (!proof.passkey || !/^0x[0-9a-fA-F]{74,}$/.test(ad)) throw new HttpError(400, "請以這台裝置的 Passkey 確認");
    const predicted = predictOwner(cfg.ownerFactory, cfg.protocol, await ownerSalt(account), proof.passkey.qx, proof.passkey.qy, lower(ad.slice(0, 66)) as Hex);
    const key = await verifyAccountPasskey(actor, origin, approveDigest(v.chainId, pairId, v.drone, predicted), proof.passkey, proof.sig);
    const rec = await enableOwner(actor, key, { keyId: actor.keyId, chainId: cfg.chainId, factory: cfg.ownerFactory, protocol: cfg.protocol });
    if (lower(rec.owner) !== lower(predicted)) throw new HttpError(409, "主人合約地址與簽署的內容不符，請重新整理後再試");
    owner = getAddress(rec.owner);
  }
  const c = await issueOwnerCredential(actor, v.drone, { kind: "pair", id: pairId, owner });
  await writeAudit({ who: lower(account), action: "borg.pair.approve", pair: pairId, drone: v.drone, mode: v.mode, owner: lower(owner), version: c.version });
  return { drone: v.drone, owner };
}

export async function declinePair(account: string, pairId: string) {
  const p = await update((s) => {
    tidy(s);
    const p = s.borgPairs?.[pairId];
    if (!p || !isLive(p) || p.account !== lower(account)) throw new HttpError(404, "找不到這個配對，可能已經到期");
    p.status = "declined";
    p.endedAt = Date.now();
    s.borgPairCooldown ??= {};
    s.borgPairCooldown[`${p.drone}|${lower(account)}`] = Date.now() + PAIR.cooldown;
    return { ...p };
  });
  await writeAudit({ who: lower(account), action: "borg.pair.decline", pair: p.id, drone: p.drone, mode: p.mode });
  return { ok: true };
}

/** Info: (20261211 - Luphia) 帳號刪除：配對請求與冷卻紀錄一併刪除 */
export function removePairs(s: Store, account: string) {
  let n = 0;
  for (const [id, p] of Object.entries(s.borgPairs ?? {}))
    if (p.account === lower(account)) {
      delete s.borgPairs![id];
      n++;
    }
  for (const k of Object.keys(s.borgPairCooldown ?? {})) if (k.endsWith(`|${lower(account)}`)) delete s.borgPairCooldown![k];
  return n;
}

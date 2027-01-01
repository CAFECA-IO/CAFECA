import "server-only";
import { createHash } from "node:crypto";
import { hexToBytes, type Hex } from "viem";
import {
  actionDigest, contentDigest, purposes, ticketSubject, type Fields, type Proof, type Purpose, type Ticket,
} from "@/lib/authorization";
import { checkSession, accessVersion, opaqueId, recordSecurityEvent, usableKey, type Actor } from "./access";
import { rootKeyIdOf } from "./passkey-auth/identities";
import { verifyWebAuthn } from "./passkey-auth/webauthn-verify";
import { HttpError } from "./http-error";
import { publicOrigin } from "./origin";
import { productionMode } from "./mode";
import type { Store } from "./store";

export type PendingAction = Ticket & Actor;
export type Authorization = { ticket: Ticket; proof: Proof; qx: Hex; qy: Hex; rpIdHash: Hex };

export function insist(value: unknown, message: string, status = 400): asserts value {
  if (!value) throw new HttpError(status, message);
}

export function actionOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const expected = publicOrigin(req);
  insist(!productionMode() || !!process.env.PUBLIC_ORIGIN, "請先設定安全的網站來源", 503);
  insist(origin && origin === expected && new URL(origin).origin === origin &&
    (!productionMode() || origin.startsWith("https://")), "請由本站操作", 403);
  return origin;
}

export async function actionBody(req: Request, max = 32_768) {
  actionOrigin(req);
  return boundedJson(req, max);
}

// Info: (20270102 - Luphia) 裝置呼叫沒有瀏覽器 Origin，另以簽章驗證身分，仍套用相同的串流大小限制。
export async function boundedJson(req: Request, max: number) {
  insist(req.headers.get("content-type")?.split(";")[0].trim() === "application/json", "請使用 JSON");
  const reader = req.body?.getReader();
  insist(reader, "缺少請求內容");
  const buffers: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new HttpError(413, "內容太大");
    }
    buffers.push(value);
  }
  try {
    const body = JSON.parse(Buffer.concat(buffers).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "無法解析資料");
  }
  throw new HttpError(400, "請求格式錯誤");
}

export function issueAction(s: Store, a: Actor, origin: string, purpose: Purpose, fields: Fields, now = Date.now()): Ticket {
  checkSession(s, a, now);
  insist(purposes.includes(purpose), "不支援這個操作");
  insist(fields && typeof fields === "object" && !Array.isArray(fields)
    && Object.keys(fields).length > 0 && Object.keys(fields).length <= 32
    && Object.entries(fields).every(([k, v]) => /^[a-zA-Z][a-zA-Z0-9]{0,48}$/.test(k) && typeof v === "string" && v.length <= 4096),
  "核准內容格式錯誤");
  const pending = s.actionChallenges ??= {};
  for (const [ref, item] of Object.entries(pending)) if (item.expiresAt <= now) delete pending[ref];
  const mine = Object.values(pending).filter(x => x.sid === a.sid).sort((x, y) => x.issuedAt - y.issuedAt);
  if (mine.length >= 12) delete pending[mine[0].id];
  const id = opaqueId();
  const ticket: Ticket = {
    id, origin, keyId: a.keyId, subject: ticketSubject(a.address, id), purpose, issuedAt: now,
    expiresAt: now + 180_000, version: accessVersion(s, a.address), digest: contentDigest(fields),
  };
  pending[id] = { ...ticket, sid: a.sid, address: a.address };
  return ticket;
}

export function checkEvidence({ ticket, proof, rpIdHash, qx, qy }: Authorization) {
  return ticket.id === proof.id && verifyDeviceDigest(actionDigest(ticket), ticket.origin, ticket.keyId, { rpIdHash, qx, qy }, proof.sig);
}

export function verifyDeviceDigest(d: Hex, origin: string, keyId: Hex, key: { qx: string; qy: string; rpIdHash: string }, sig: Proof["sig"]) {
  try {
    const { qx, qy, rpIdHash } = key as { qx: Hex; qy: Hex; rpIdHash: Hex };
    const cd = JSON.parse(sig.clientDataJSON);
    return rootKeyIdOf(qx, qy) === keyId
      && typeof sig.clientDataJSON === "string" && sig.clientDataJSON.length <= 4096
      && typeof sig.challengeIndex === "string" && typeof sig.typeIndex === "string"
      && typeof sig.authenticatorData === "string" && typeof sig.r === "string" && typeof sig.s === "string" && cd.type === "webauthn.get" && cd.origin === origin
      && cd.challenge === Buffer.from(hexToBytes(d)).toString("base64url")
      && (cd.crossOrigin === false || cd.crossOrigin === undefined) && !cd.topOrigin
      && rpIdHash.toLowerCase() === "0x" + createHash("sha256").update(new URL(origin).hostname).digest("hex")
      && /^0x[0-9a-f]{64}$/i.test(sig.r) && /^0x[0-9a-f]{64}$/i.test(sig.s)
      && /^0x(?:[0-9a-f]{2}){37,2048}$/i.test(sig.authenticatorData)
      && /^\d{1,6}$/.test(sig.challengeIndex) && /^\d{1,6}$/.test(sig.typeIndex)
      && verifyWebAuthn(hexToBytes(d), { ...sig, challengeIndex: BigInt(sig.challengeIndex), typeIndex: BigInt(sig.typeIndex) }, rpIdHash, qx, qy);
  } catch {
    return false;
  }
}

// Info: (20261224 - Luphia) 在業務寫入的同一個 update 內重新驗證，權限、內容或時間變更就不能消耗這次核准。
export function takeAction(s: Store, a: Actor, origin: string, purpose: Purpose, fields: Fields, proof: Proof, now = Date.now()): Authorization {
  checkSession(s, a, now);
  insist(typeof proof?.id === "string" && /^[a-zA-Z0-9_-]{32}$/.test(proof.id), "缺少核准");
  const stored = s.actionChallenges?.[proof.id];
  insist(stored && stored.sid === a.sid && stored.address === a.address && stored.keyId === a.keyId
    && stored.origin === origin && stored.version === accessVersion(s, a.address) && stored.purpose === purpose
    && stored.issuedAt <= now && stored.expiresAt > now && stored.digest === contentDigest(fields), "請求已變更、已使用或逾時，請重新核對", 409);
  const key = usableKey(s, a.address, a.keyId);
  insist(key && key.keyClass === 1, "請使用有效的個人裝置憑證", 403);
  const { id, keyId, subject, issuedAt, expiresAt, version, digest } = stored;
  const ticket: Ticket = { id, origin, keyId, subject, issuedAt, expiresAt, version, digest, purpose };
  insist(proof?.sig, "缺少 Passkey 簽章");
  const { authenticatorData, clientDataJSON, challengeIndex, typeIndex, r, s: scalar } = proof.sig;
  const evidence: Authorization = {
    ticket, proof: { id, sig: { authenticatorData, clientDataJSON, challengeIndex, typeIndex, r, s: scalar } }, qx: key.qx as Hex, qy: key.qy as Hex, rpIdHash: key.rpIdHash as Hex,
  };
  insist(checkEvidence(evidence), "Passkey 核准失敗", 403);
  delete s.actionChallenges![id];
  recordSecurityEvent(s, a, purpose, id);
  return evidence;
}

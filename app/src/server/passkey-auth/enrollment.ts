import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Hex } from "viem";
import { addKeyFields, enrollmentDigest } from "@/lib/key-change";
import type { Proof } from "@/lib/authorization";
import { checkSession, invalidateKey, usableKey, type Actor } from "../access";
import { insist, takeAction, verifyDeviceDigest } from "../authorization";
import type { Store } from "../store";
import { rootKeyIdOf } from "./identities";
import { directoryOf } from "./key-directory";

export const lifetime = 600;
const pollHash = (token: string) => createHash("sha256").update(token).digest("hex");
const idOf = (p: { qx: string; qy: string }) => rootKeyIdOf(p.qx as Hex, p.qy as Hex);

export function requestEnrollment(s: Store, origin: string, b: Record<string, unknown>, token: string) {
  const { qx, qy, rpIdHash, name, credentialId } = b;
  const word = (v: unknown): v is Hex => typeof v === "string" && /^0x[a-f0-9]{64}$/.test(v);
  insist(word(qx) && word(qy) && word(rpIdHash) && rpIdHash === "0x" + createHash("sha256").update(new URL(origin).hostname).digest("hex") &&
    typeof credentialId === "string" && /^[a-zA-Z0-9_-]{1,1400}$/.test(credentialId) && typeof name === "string" &&
    name.trim() && name.length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(name), "裝置資料不完整或來源不符");
  const id = randomBytes(16).toString("hex");
  const exp = Math.floor(Date.now() / 1000) + lifetime;
  for (const [k, v] of Object.entries(s.pairings)) if (v.exp * 1000 <= Date.now()) delete s.pairings[k];
  s.pairings[id] = { qx, qy, rpIdHash, name, credentialId, exp, createdAt: Date.now(), origin, pollHash: pollHash(token) };
  return { id, exp };
}

function ownRequest(s: Store, id: string, token?: string) {
  const p = s.pairings[id];
  insist(/^[a-f0-9]{32}$/.test(id) && token && p?.pollHash && pollHash(token) === p.pollHash, "找不到這台裝置的配對", 404);
  return p;
}

export function verifyEnrollment(s: Store, origin: string, id: string, token: string | undefined, sig: Proof["sig"]) {
  const p = ownRequest(s, id, token);
  insist(!p.verifiedAt && p.origin === origin && p.credentialId && p.exp * 1000 > Date.now(), "配對已使用或逾時", 409);
  insist(verifyDeviceDigest(enrollmentDigest(origin, id, p, p.credentialId), origin, idOf(p), p, sig),
    "請用剛建立的 Passkey 確認這台裝置", 403);
  p.verifiedAt = Date.now();
}

export function enrollmentStatus(s: Store, id: string, token?: string) {
  const p = ownRequest(s, id, token);
  if (p.exp * 1000 <= Date.now()) return { status: "expired" };
  if (!p.verifiedAt || !p.address) return { status: "waiting", exp: p.exp };
  const keyId = idOf(p);
  if (s.lostCredentials?.[p.address.toLowerCase()]?.[keyId] || s.identityKeys?.[p.address.toLowerCase()]?.[keyId]?.revokedAt)
    return { status: "expired" };
  return { status: "linked", address: p.address, keyId };
}

export function cancelEnrollment(s: Store, id: string, token?: string) {
  const p = ownRequest(s, id, token);
  insist(!p.address, "這把金鑰已加入，請至安全頁管理", 409);
  delete s.pairings[id];
}

export function inspectEnrollment(s: Store, actor: Actor, origin: string, id: string) {
  checkSession(s, actor);
  const p = s.pairings[id];
  insist(/^[a-f0-9]{32}$/.test(id) && p?.verifiedAt && p.origin === origin && p.credentialId &&
    !p.address && p.exp * 1000 > Date.now(), "配對尚未確認、已使用或逾時", 409);
  const kid = idOf(p);
  insist(kid !== actor.keyId && !s.lostCredentials?.[actor.address.toLowerCase()]?.[kid], "已掛失或相同的憑證不可加入", 409);
  return { p, kid, fields: addKeyFields(id, p) };
}

// Info: (20261224 - Luphia) 讀取配對、驗證既有裝置及寫入身分同一筆完成，避免重試重複授權或掛失後仍可加入。
export function applyKeyChange(s: Store, actor: Actor, origin: string, action: string, kid: Hex, pair: string, proof: Proof) {
  checkSession(s, actor);
  const id = actor.address.toLowerCase(), keys = (s.identityKeys ??= {})[id] ??= {};
  insist(s.identities?.[id], "身分尚未登記", 409);
  const active = Object.values(keys).filter(k => !k.revokedAt);
  const onChain = Object.values(directoryOf(s)[id] ?? {});
  insist(![...active, ...onChain].some(k => k.keyClass === 2), "持有實體卡的身分，裝置變更需要在錢包以卡片確認", 409);
  if (action === "add") {
    const link = inspectEnrollment(s, actor, origin, pair);
    insist(kid === link.kid && !usableKey(s, id, kid), "裝置不符或已加入", 409);
    takeAction(s, actor, origin, "security.add", link.fields, proof);
    const p = link.p;
    keys[kid] = { qx: p.qx, qy: p.qy, rpIdHash: p.rpIdHash, keyClass: 1, label: p.name, credentialId: p.credentialId,
      addedAt: Date.now(), source: "device", addedBy: actor.keyId };
    p.address = actor.address;
  } else {
    insist(action === "remove" && kid !== actor.keyId && usableKey(s, id, kid)?.keyClass === 1 && keys[kid],
      "只能從其他有效裝置移除這把日常憑證", 409);
    insist(active.filter(k => k.keyClass === 1).length > 1, "至少要保留一把裝置金鑰", 409);
    takeAction(s, actor, origin, "security.remove", { keyId: kid }, proof);
    keys[kid].revokedAt = Date.now();
    keys[kid].revokedBy = "user";
    invalidateKey(s, id, kid);
  }
}

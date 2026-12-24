import "server-only";
import type { Hex } from "viem";
import type { Proof } from "@/lib/authorization";
import { checkSession, forgetSession, invalidateKey, suspendCorporateAgents, usableKey, type Actor } from "./access";
import { insist, takeAction } from "./authorization";
import { directoryOf } from "./passkey-auth/key-directory";
import type { Store } from "./store";

export function protection(s: Store, a: Actor) {
  checkSession(s, a);
  const id = a.address.toLowerCase();
  const keys = { ...directoryOf(s)[id], ...s.identityKeys?.[id] };
  return {
    keyId: a.keyId,
    devices: Object.entries(keys).filter(([, k]) => k.keyClass === 1).map(([kid, k]) => ({
      keyId: kid as Hex, label: ("label" in k && typeof k.label === "string" && k.label) || "裝置憑證",
      addedAt: k.addedAt, revoked: !usableKey(s, id, kid), lostAt: s.lostCredentials?.[id]?.[kid] ?? null,
    })),
    sessions: Object.values(s.webSessions ?? {}).filter(x => x.address === a.address && x.expiresAt > Date.now() && usableKey(s, id, x.keyId))
      .map(x => ({ ref: x.sid, keyId: x.keyId, current: x.sid === a.sid, createdAt: x.createdAt })),
    events: (s.securityEvents?.[id] ?? []).slice(0, 8),
    hasOwner: !!s.borgOwners?.[id]?.deployedAt,
  };
}

export function secureAccount(s: Store, a: Actor, origin: string, op: unknown, ref: unknown, proof: Proof) {
  insist(typeof ref === "string", "缺少撤銷對象");
  const id = a.address.toLowerCase();
  if (op === "logout") {
    insist(ref !== a.sid && s.webSessions?.[ref]?.address === a.address, "這個登入已失效", 409);
    takeAction(s, a, origin, "security.logout", { ref }, proof);
    forgetSession(s, ref);
  } else {
    insist(op === "loss" && /^0x[0-9a-f]{64}$/.test(ref), "請選擇掛失的裝置");
    insist(ref !== a.keyId, "請從另一把有效的 Passkey 掛失這把憑證", 409);
    const key = usableKey(s, id, ref);
    insist(key && key.keyClass === 1, "只能掛失有效的日常裝置憑證", 409);
    takeAction(s, a, origin, "security.loss", { ref }, proof);
    const now = Date.now();
    ((s.lostCredentials ??= {})[id] ??= {})[ref] = now;
    const keys = (s.identityKeys ??= {})[id] ??= {};
    const local = keys[ref] ??= { qx: key.qx, qy: key.qy, rpIdHash: key.rpIdHash, keyClass: 1, source: "chain", addedAt: key.addedAt };
    local.revokedAt = now;
    local.revokedBy = "user";
    invalidateKey(s, id, ref);
    for (const rec of Object.values(s.entities ?? {})) {
      const a = rec.application;
      if (a?.applicant.toLowerCase() !== id || !a.authority || a.authority.revocation) continue;
      a.authority.revocation = { at: now, cause: "loss" };
      suspendCorporateAgents(s, rec.entity);
    }
  }
  return protection(s, a);
}

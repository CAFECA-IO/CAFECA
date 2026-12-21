import "server-only";
import { recoverFromAssertion, type DeviceAssertion } from "../passkey-auth/device-login";
import { directoryOf } from "../passkey-auth/key-directory";
import type { Staff, Store } from "../store";
import { check, derive, equal, mac, origin, ticket, validId, type Pair } from "./model";

export type Proof = { challenge: string; expires: number; request: string };
type Context = { action: string; actor: string; revision: number; detail: string };
function sign(p: Pair, context: Context, request: string, expires: number) {
  const { action, actor, revision, detail } = context;
  return mac(
    derive(p, "passkey/" + p.side),
    JSON.stringify([p.id, origin, action, actor, revision, detail, request, expires]),
  );
}

export function challenge(p: Pair, context: Context, now = Date.now()): Proof {
  const request = ticket();
  const expires = Math.min(now + 120_000, p.expires);
  return { request, expires, challenge: Buffer.from(sign(p, context, request, expires), "hex").toString("base64url") };
}

export function assertion(p: Pair, context: Context, proof: Proof, input: DeviceAssertion, now = Date.now()) {
  check(
    validId(proof?.request) &&
      Number.isSafeInteger(proof.expires) &&
      proof.expires > now &&
      proof.expires <= p.expires &&
      proof.expires <= now + 120_000 &&
      typeof proof.challenge === "string" &&
      equal(sign(p, context, proof.request, proof.expires), Buffer.from(proof.challenge, "base64url").toString("hex")),
    "PROOF_EXPIRED",
    403,
  );
  try {
    check(input && typeof input.credentialId === "string" && input.credentialId.length > 0, "INVALID_PASSKEY", 403);
    const cd = JSON.parse(Buffer.from(input.clientDataJSON, "base64url").toString("utf8"));
    check(!cd.crossOrigin && !cd.topOrigin, "INVALID_PASSKEY", 403);
    return recoverFromAssertion(input, proof.challenge, origin);
  } catch {
    check(false, "INVALID_PASSKEY", 403);
  }
}
type Verified = ReturnType<typeof assertion>;
export function matchStaff(st: Staff, a: DeviceAssertion, verified: Verified) {
  return (
    st.active &&
    st.roles.includes("admin") &&
    st.passkeys.some(
      (k) =>
        k.credentialId === a.credentialId &&
        verified.keys.some((c) => c.qx.toLowerCase() === k.qx.toLowerCase() && c.qy.toLowerCase() === k.qy.toLowerCase()),
    )
  );
}

export function matchMember(store: Store, a: DeviceAssertion, verified: Verified) {
  return verified.keys.some((c) => {
    const id = c.keyId.toLowerCase();
    for (const accounts of [store.identityKeys, directoryOf(store)]) {
      for (const [user, keys] of Object.entries(accounts ?? {})) {
        // Info: (20261221 - Luphia) 鏈上目錄不含裝置憑證 ID。已有本機紀錄時，必須沿用它的撤銷狀態與憑證綁定。
        const local = store.identityKeys?.[user]?.[id];
        const key = keys[id];
        if (
          !key ||
          (accounts !== store.identityKeys && local) ||
          local?.revokedAt ||
          (local?.credentialId && local.credentialId !== a.credentialId) ||
          store.identities?.[user]?.closedAt ||
          store.accountDeletions?.[user]?.status === "deleted"
        )
          continue;
        if (
          key.qx.toLowerCase() === c.qx.toLowerCase() &&
          key.qy.toLowerCase() === c.qy.toLowerCase() &&
          key.rpIdHash.toLowerCase() === verified.rpIdHash
        )
          return true;
      }
    }
    return false;
  });
}

"use client";

import type { Hex } from "viem";
import { api, type LocalWallet } from "./client";
import { approve } from "./approve";
import { signWithPasskey, type PasskeyInfo } from "./webauthn";
import { addKeyFields, enrollmentDigest, type PairSession } from "./key-change";

export async function beginEnrollment(key: PasskeyInfo) {
  const device = { qx: key.qx, qy: key.qy, rpIdHash: key.rpIdHash, name: key.label };
  const pair = await api<PairSession>("/api/link", { action: "request", ...device, credentialId: key.credentialId });
  const digest = enrollmentDigest(location.origin, pair.id, { ...device, exp: pair.exp }, key.credentialId);
  const { sig } = await signWithPasskey(digest, [key]);
  await api("/api/link", { action: "verify", id: pair.id,
    sig: { ...sig, typeIndex: String(sig.typeIndex), challengeIndex: String(sig.challengeIndex) } });
  return pair;
}

export async function authorizeEnrollment(wallet: LocalWallet, pair: PairSession, key: {
  qx: Hex; qy: Hex; rpIdHash: Hex; label: string; keyId: Hex;
}, database: boolean) {
  const fields = addKeyFields(pair.id, { ...key, exp: pair.exp, name: key.label });
  const checked = await api<Record<string, string>>("/api/link", { action: "inspect", id: pair.id });
  if (Object.entries(fields).some(([k, v]) => checked[k] !== v)) throw new Error("配對內容不同，請重新核對");
  if (database) {
    const proof = await approve(wallet, "security.add", fields);
    await api("/api/identity/keys", { action: "add", keyId: key.keyId, pair: pair.id, proof });
  }
}

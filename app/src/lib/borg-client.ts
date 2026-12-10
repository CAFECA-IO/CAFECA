"use client";

import type { Hex } from "viem";
import { api, type LocalWallet } from "./client";
import type { WebAuthnSig } from "./userop";
import { signWithPasskey } from "./webauthn";

/** 主人合約操作（ADR-15）：伺服器組好呼叫與摘要 → 以這台裝置的 Passkey 簽 → CAFECA 代送 */
export type BorgAction =
  | { kind: "fund"; drone: string; amount: string }
  | { kind: "reclaim"; drone: string; amount: string };

/** WebAuthnSig 的 challengeIndex／typeIndex 是 bigint，JSON 無法直接序列化，送出前轉成字串 */
const sigJson = (sig: WebAuthnSig) => ({ ...sig, challengeIndex: String(sig.challengeIndex), typeIndex: String(sig.typeIndex) });

/** 建立主人合約：以這台裝置的 Passkey 簽署伺服器的 challenge，簽署的這把金鑰成為主人合約的根 Passkey */
export async function borgEnableOwner(w: LocalWallet) {
  const { challenge } = await api<{ challenge: Hex }>("/api/borg/owner");
  const { keyId, sig } = await signWithPasskey(challenge, w.passkeys);
  const pk = w.passkeys.find((p) => p.keyId.toLowerCase() === keyId.toLowerCase());
  if (!pk) throw new Error("使用了未登記的 Passkey");
  return api("/api/borg/owner", { challenge, passkey: { keyId, qx: pk.qx, qy: pk.qy }, sig: sigJson(sig) });
}

export async function borgExecute(w: LocalWallet, action: BorgAction): Promise<{ tx: Hex; summary: string }> {
  const p = await api<{ id: string; digest: Hex; summary: string }>("/api/borg/execute/prepare", action);
  const { keyId, sig } = await signWithPasskey(p.digest, w.passkeys);
  const r = await api<{ tx: Hex }>("/api/borg/execute", { id: p.id, keyId, sig: sigJson(sig) });
  return { tx: r.tx, summary: p.summary };
}

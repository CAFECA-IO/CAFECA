"use client";

import type { Hex } from "viem";
import { api, type LocalWallet } from "./client";
import { signWithPasskey } from "./webauthn";

/** 主人合約操作（ADR-15）：伺服器組好呼叫與摘要 → 以這台裝置的 Passkey 簽 → CAFECA 代送 */
export type BorgAction =
  | { kind: "fund"; drone: string; amount: string }
  | { kind: "reclaim"; drone: string; amount: string };

export async function borgExecute(w: LocalWallet, action: BorgAction): Promise<{ tx: Hex; summary: string }> {
  const p = await api<{ id: string; digest: Hex; summary: string }>("/api/borg/execute/prepare", action);
  const { keyId, sig } = await signWithPasskey(p.digest, w.passkeys);
  const r = await api<{ tx: Hex }>("/api/borg/execute", { id: p.id, keyId, sig: { ...sig, challengeIndex: String(sig.challengeIndex), typeIndex: String(sig.typeIndex) } });
  return { tx: r.tx, summary: p.summary };
}

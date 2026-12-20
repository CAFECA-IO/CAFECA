"use client";

import type { Hex } from "viem";
import { api, type LocalWallet } from "./client";
import type { WebAuthnSig } from "./userop";
import { signWithPasskey } from "./webauthn";

/** Info: (20261210 - Luphia) 主人合約操作（ADR-15）：伺服器組好呼叫與摘要 → 以這台裝置的 Passkey 簽 → CAFECA 代送 */
export type BorgAction =
  | { kind: "fund"; drone: string; amount: string }
  | { kind: "reclaim"; drone: string; amount: string }
  | { kind: "add-passkey"; qx: string; qy: string; rpIdHash: string }
  | { kind: "remove-passkey"; keyId: string };

/** Info: (20261210 - Luphia) WebAuthnSig 的 challengeIndex／typeIndex 是 bigint，JSON 無法直接序列化，送出前轉成字串 */
const sigJson = (sig: WebAuthnSig) => ({ ...sig, challengeIndex: String(sig.challengeIndex), typeIndex: String(sig.typeIndex) });

/** Info: (20261210 - Luphia) 建立主人合約：以這台裝置的 Passkey 簽署伺服器的 challenge，簽署的這把金鑰成為主人合約的根 Passkey */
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

export type PairView = {
  pair: string;
  mode: "A" | "B";
  drone: string;
  label: string;
  chainId: number;
  createdAt: number;
  expiresAt: number;
  status: string;
  owner: string | null;
  digest: Hex | null;
  l2: boolean;
};

/**
 * Info: (20261211 - Luphia)
 * 同意區塊鏈智能代理的配對（Borg 配對規格第 2 版 §5.2）：以 Passkey 簽同意摘要。
 * 還沒有主人合約時，這台裝置只有一把 Passkey 就一次完成（簽署的 Passkey 成為主人合約的根 Passkey）；
 * 有多把時先建立主人合約、再簽同意（兩次確認）。
 */
export async function borgApprovePair(w: LocalWallet, v: PairView) {
  let digest = v.digest;
  let allow = w.passkeys;
  if (!digest) {
    if (w.passkeys.length === 1) {
      const pk = w.passkeys[0];
      digest = (await api<{ digest: Hex }>("/api/borg/pair", { action: "digest", pair: v.pair, passkey: { qx: pk.qx, qy: pk.qy, rpIdHash: pk.rpIdHash } })).digest;
      allow = [pk];
    } else {
      await borgEnableOwner(w);
      digest = (await api<PairView>("/api/borg/pair", { action: "open", pair: v.pair })).digest;
      if (!digest) throw new Error("主人合約尚未建立，請再試一次");
    }
  }
  const { keyId, sig } = await signWithPasskey(digest, allow);
  const pk = w.passkeys.find((p) => p.keyId.toLowerCase() === keyId.toLowerCase());
  if (!pk) throw new Error("使用了未登記的 Passkey");
  return api<{ drone: string; owner: string }>("/api/borg/pair", { action: "approve", pair: v.pair, passkey: { keyId, qx: pk.qx, qy: pk.qy }, sig: sigJson(sig) });
}

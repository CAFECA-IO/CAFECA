"use client";

import { approve } from "./approve";
import { approveDigest, ownerFields, checkPrepared, type OwnerTerms, type ExecAction, type ExecutionResult, type ExecutionScope, type PreparedExecution } from "./borg-execution";
import { getAddress, type Hex } from "viem";
import { api, type LocalWallet } from "./client";
import type { WebAuthnSig } from "./userop";
import { signWithPasskey } from "./webauthn";

/** Info: (20261210 - Luphia) 主人合約操作（ADR-15）：伺服器組好呼叫與摘要 → 以這台裝置的 Passkey 簽 → CAFECA 代送 */
export type BorgAction = ExecAction;

/** Info: (20261210 - Luphia) WebAuthnSig 的 challengeIndex／typeIndex 是 bigint，JSON 無法直接序列化，送出前轉成字串 */
const sigJson = (sig: WebAuthnSig) => ({ ...sig, challengeIndex: String(sig.challengeIndex), typeIndex: String(sig.typeIndex) });

export async function borgEnableOwner(w: LocalWallet, terms: OwnerTerms) {
  const proof = await approve(w, "borg.owner", ownerFields(terms));
  return api("/api/borg/owner", { proof });
}

export async function borgExecute(w: LocalWallet, scope: ExecutionScope, action: BorgAction): Promise<{ tx: Hex; summary: string }> {
  const p = await api<PreparedExecution>("/api/borg/execute/prepare", action);
  const { digest, summary } = checkPrepared(scope, action, p);
  const keys = w.passkeys.filter(k => k.keyId.toLowerCase() === p.keyId);
  if (!keys.length) throw new Error("請使用本次登入的 Passkey");
  const { keyId, sig } = await signWithPasskey(digest, keys);
  const r = await api<ExecutionResult>("/api/borg/execute", { id: p.id, keyId, sig: sigJson(sig) });
  if (r.status === "pending") throw new Error("交易待確認，請在最近一次操作查詢，勿重送");
  if (r.status !== "confirmed") throw new Error("交易未執行，請查看最近一次操作");
  return { tx: r.tx, summary };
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

// Info: (20261224 - Luphia) 配對只能使用本次登入的憑證，重算配對內容後再要求 Passkey。
export async function borgApprovePair(w: LocalWallet, v: PairView) {
  const terms = await api<OwnerTerms>("/api/borg/owner");
  const allow = w.passkeys.filter(p => p.keyId.toLowerCase() === terms.keyId);
  if (allow.length !== 1 || v.chainId !== terms.chainId) throw new Error("請重新核對網路和目前登入的裝置");
  const selected = allow[0];
  const prepared = v.owner ? v : await api<{ owner: string; digest: Hex }>("/api/borg/pair", {
    action: "digest", pair: v.pair, passkey: { qx: selected.qx, qy: selected.qy, rpIdHash: selected.rpIdHash },
  });
  if (!prepared.owner || v.expiresAt <= Date.now()) throw new Error("請重新核對配對");
  const digest = approveDigest(v.chainId, v.pair, getAddress(v.drone), getAddress(prepared.owner));
  if (prepared.digest !== digest) throw new Error("配對內容已變更");
  const { keyId, sig } = await signWithPasskey(digest, allow);
  const pk = w.passkeys.find((p) => p.keyId.toLowerCase() === keyId.toLowerCase());
  if (!pk) throw new Error("使用了未登記的 Passkey");
  return api<{ drone: string; owner: string }>("/api/borg/pair", { action: "approve", pair: v.pair, passkey: { keyId, qx: pk.qx, qy: pk.qy }, sig: sigJson(sig) });
}

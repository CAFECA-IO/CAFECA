"use client";

import type { Address, Hex } from "viem";
import { b64urlDecode, b64urlEncode, type PasskeyInfo } from "./webauthn";

export type LocalWallet = {
  address: Address;
  passkeys: PasskeyInfo[];
  kycLeaves?: { field: string; value: string; salt: Hex; hash: Hex }[];
  createdAt: number;
};

export const walletKey = "cafeca.wallet.v1";

export function loadWallet(): LocalWallet | null {
  try {
    const raw = localStorage.getItem(walletKey);
    return raw ? (JSON.parse(raw) as LocalWallet) : null;
  } catch {
    return null;
  }
}

// Info: (20261222 - Luphia) 只有使用者選擇本機錢包才用已存編號找非探索式 Passkey。快取僅供選擇，伺服器仍須驗證原帳戶及裝置。
export function localCredentialHints() {
  try {
    const w = loadWallet();
    if (!w || !/^0x[\da-f]{40}$/i.test(w.address) || !Array.isArray(w.passkeys)) return null;
    const allowCredentials = w.passkeys.flatMap(({ credentialId }) => {
      if (typeof credentialId !== "string" || !/^[\w-]{1,1400}$/.test(credentialId) || credentialId.length % 4 === 1) return [];
      const id = b64urlDecode(credentialId);
      return b64urlEncode(id) === credentialId ? [{ type: "public-key" as const, id: id as BufferSource }] : [];
    });
    return allowCredentials.length ? { selected: w.address, allowCredentials } : null;
  } catch {
    return null;
  }
}

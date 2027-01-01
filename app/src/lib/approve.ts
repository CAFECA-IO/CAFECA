"use client";

import { hashMessage } from "viem";
import { sign1271 } from "./keyring";
import { api, type LocalWallet } from "./client";
import { signWithPasskey } from "./webauthn";
import { actionDigest, contentDigest, ticketSubject, type Fields, type Proof, type Purpose, type Ticket } from "./authorization";

function activeDevice(wallet: LocalWallet, keyId: string) {
  const keys = wallet.passkeys.filter(k => k.keyId.toLowerCase() === keyId);
  if (!keys.length) throw new Error("目前登入的 Passkey 不在這台裝置，請重新登入");
  return keys;
}

// Info: (20261224 - Luphia) 條款及調閱保留原始簽章格式，只讓本次登入的憑證確認。
export async function approveAccountText(wallet: LocalWallet, message: string) {
  const { address, keyId } = await api<{ address: string | null; keyId?: string }>("/api/auth/me");
  if (!keyId || address?.toLowerCase() !== wallet.address.toLowerCase()) throw new Error("請先用這個身分登入");
  return sign1271({ address: wallet.address, passkeys: activeDevice(wallet, keyId) }, { hash: hashMessage(message) });
}

export async function approve(wallet: LocalWallet, purpose: Purpose, fields: Fields): Promise<Proof> {
  const ticket = await api<Ticket>("/api/identity/challenge", { purpose, fields });
  if (ticket.origin !== location.origin || ticket.purpose !== purpose || ticket.subject !== ticketSubject(wallet.address, ticket.id)
    || ticket.digest !== contentDigest(fields) || ticket.expiresAt <= Date.now() || ticket.expiresAt - ticket.issuedAt !== 180_000) {
    throw new Error("請求與已確認的內容不符，請重新開啟");
  }
  const keys = activeDevice(wallet, ticket.keyId);
  const { sig } = await signWithPasskey(actionDigest(ticket), keys);
  return { id: ticket.id, sig: { ...sig, challengeIndex: String(sig.challengeIndex), typeIndex: String(sig.typeIndex) } };
}

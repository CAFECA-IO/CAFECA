import { CHAIN_ID } from "./config";
import { api, type LocalWallet } from "./client";

import { recordSignIn } from "./signin-history";
import { claimsString, signInTypedData, type SignInMessage, type SignInResponse } from "./signin";
import { sign1271 } from "./keyring";

/**
 * Info: (20261208 - Luphia)
 * 啟用聊天：以 Passkey 簽署綁定 DropHere 網域的 Sign in with CAFECA 訊息，
 * 由 CAFECA 伺服器代為登入 DropHere 並建立這個帳戶的存取金鑰（之後聊天、通話、檔案都用這把金鑰）。
 */
export async function linkDropHere(w: LocalWallet, handle: string | null) {
  const r = await api<{ domain: string; uri: string; nonce: string; issuedAt: number; expiresAt: number }>("/api/drophere/link", {});
  const message: SignInMessage = {
    domain: r.domain,
    uri: r.uri,
    nonce: r.nonce,
    issuedAt: r.issuedAt,
    expiresAt: r.expiresAt,
    statement: "在 CAFECA 使用聊天、視訊通話與檔案分享（DropHere CAFECA Room）",
    claims: claimsString(handle ? ["handle"] : []),
    channel: "",
  };
  const { signature } = await sign1271(w, { typed: signInTypedData(w.address, CHAIN_ID, message) });
  const res: SignInResponse = {
    v: 1,
    type: "cafeca:auth",
    account: w.address,
    chainId: CHAIN_ID,
    message,
    signature,
    claims: handle ? { handle } : {},
  };
  await api("/api/drophere/link/complete", res);
  recordSignIn(w.address, r.domain, message.claims, "DropHere");
}

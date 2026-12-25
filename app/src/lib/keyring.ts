import { getAddress, type Address, type Hex, type TypedDataDefinition } from "viem";
import { CHAIN_ID, DEPLOYMENT } from "./config";
import { encode7739, personalSignHash, typedParts, typedSignHash } from "./erc7739";
import { encode1271 } from "./userop";
import { signWithPasskey, type PasskeyInfo } from "./webauthn";

/**
 * Info: (20261211 - Luphia)
 * 身分目前使用的 KeyringValidator（第一代，或 ERC-7739 的 keyring2）。
 * 由伺服器判斷（身分種類 v3、或鏈上已安裝 keyring2），每個身分快取在記憶體；遷移步驟完成後呼叫 forgetKeyring。
 */
const cache = new Map<string, Promise<Address>>();

export function keyringOf(account: Address): Promise<Address> {
  if (!DEPLOYMENT.deployed || !DEPLOYMENT.keyring)
    return Promise.reject(new Error("本站的錢包簽章模組尚未就緒。請稍後重新載入，無需重新註冊 Passkey。"));
  if (!DEPLOYMENT.keyring2) return Promise.resolve(DEPLOYMENT.keyring);
  const k = account.toLowerCase();
  let p = cache.get(k);
  if (!p) {
    p = fetch(`/api/identity/keyring?address=${account}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error("無法確認身分的簽章模組");
        return getAddress(((await r.json()) as { keyring: Address }).keyring);
      })
      .catch((e) => {
        cache.delete(k);
        throw e;
      });
    cache.set(k, p);
  }
  return p;
}

export function forgetKeyring(account: Address) {
  cache.delete(account.toLowerCase());
}

export const isKeyring2 = (a: Address) => !!DEPLOYMENT.keyring2 && getAddress(a) === getAddress(DEPLOYMENT.keyring2);

/**
 * Info: (20261211 - Luphia)
 * 以 Passkey 產生 ERC-1271 簽章（登入挑戰、signMessage、signTypedData、同意書等）。
 * - 第一代：直接簽 hash
 * - keyring2：ERC-7739 重雜湊；給 typed 時走 TypedDataSign（巢狀 EIP-712），否則 PersonalSign
 * hash 一律是驗證方會拿來呼叫 isValidSignature 的 hash（typed 時 = hashTypedData(typed)）。
 */
export async function sign1271(
  w: { address: Address; passkeys: PasskeyInfo[] },
  req: { hash: Hex; typed?: undefined } | { typed: TypedDataDefinition; hash?: undefined },
): Promise<{ signature: Hex; keyId: Hex }> {
  const keyring = await keyringOf(w.address);
  const parts = req.typed ? typedParts(req.typed) : null;
  const hash = parts ? parts.hash : req.hash!;
  if (!isKeyring2(keyring)) {
    const { keyId, sig } = await signWithPasskey(hash, w.passkeys);
    return { signature: encode1271(keyring, keyId, sig), keyId };
  }
  let signed: Hex;
  if (parts) {
    const h = typedSignHash(w.address, CHAIN_ID, hash, parts.appDomainSeparator, parts.contents, parts.contentsDescription);
    if (!h) throw new Error("這個簽署內容的結構名稱不符合 ERC-7739 規則，無法簽署");
    signed = h;
  } else {
    signed = personalSignHash(w.address, CHAIN_ID, hash);
  }
  const { keyId, sig } = await signWithPasskey(signed, w.passkeys);
  return { signature: encode7739(keyring, keyId, sig, parts ?? undefined), keyId };
}

/** Info: (20261211 - Luphia) 與 keyring 配對的 RecoveryValidator（第二代 keyring 用第二代 recovery） */
export const recoveryFor = (keyring: Address): Address => (isKeyring2(keyring) && DEPLOYMENT.recovery2 ? DEPLOYMENT.recovery2 : DEPLOYMENT.recovery);

"use client";

import { logsInRange } from "./logs";
import { createPublicClient, getAddress, http, parseAbiItem, sha256 as viemSha256, type Address, type Hex } from "viem";
import { cafecaChain, DEPLOYMENT, Req } from "./config";
import { keyringValidatorAbi } from "./contracts/abis";
import { encodeKeyringSignature, encodeSummaries, type TxSummary, type UserOp, type WebAuthnSig } from "./userop";
import { keyChangeHash } from "./key-change";
import { signWithPasskey, type PasskeyInfo } from "./webauthn";
import { keyringOf, sign1271 } from "./keyring";

export const publicClient = createPublicClient({ chain: cafecaChain, transport: http("/api/rpc") });

export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `HTTP ${res.status}`);
  return json as T;
}

// Info: (20260927 - Luphia) ───────────────────────── 本機錢包資料 ─────────────────────────

export type LocalWallet = {
  address: Address;
  passkeys: PasskeyInfo[];
  kycLeaves?: { field: string; value: string; salt: Hex; hash: Hex }[];
  createdAt: number;
};

const KEY = "cafeca.wallet.v1";

export function loadWallet(): LocalWallet | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as LocalWallet) : null;
  } catch {
    return null;
  }
}

export function saveWallet(w: LocalWallet) {
  try {
    localStorage.setItem(KEY, JSON.stringify(w));
  } catch {
    /* Info: (20260927 - Luphia) 無痕模式等 */
  }
  rememberIdentity(w.address);
  window.dispatchEvent(new Event("cafeca-wallet"));
}

/** Info: (20260927 - Luphia) 此瀏覽器曾使用過的身分（登出後保留，用來決定首頁預設顯示「登入」或「建立」） */
const KNOWN = "cafeca.known.v1";

export function rememberIdentity(address: Address) {
  try {
    const list = JSON.parse(localStorage.getItem(KNOWN) ?? "[]") as string[];
    if (!list.includes(address)) localStorage.setItem(KNOWN, JSON.stringify([address, ...list].slice(0, 5)));
  } catch {
    /* Info: (20260927 - Luphia) ignore */
  }
}

export function knownIdentities(): Address[] {
  try {
    return JSON.parse(localStorage.getItem(KNOWN) ?? "[]") as Address[];
  } catch {
    return [];
  }
}

export function clearWallet() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* Info: (20260927 - Luphia) ignore */
  }
  window.dispatchEvent(new Event("cafeca-wallet"));
}

// Info: (20260927 - Luphia) ───────────────────────── UserOp 送出 ─────────────────────────

export type Signer = (userOpHash: Hex, userOp: UserOp) => Promise<Hex>;

export type OpResult = { txHash: Hex; success: boolean; reason?: string };

export async function submitOp(p: {
  sender: Address;
  validator: Address;
  callData: Hex;
  initCode?: Hex;
  signer: Signer;
}): Promise<OpResult> {
  // Info: (20261207 - Luphia) 錢包合約還沒部署（身分先在資料庫登記）：第一次送出時一併部署
  const initCode = p.initCode ?? (await initCodeFor(p.sender));
  const { userOp, userOpHash } = await api<{ userOp: UserOp; userOpHash: Hex }>("/api/bundler/prepare", {
    sender: p.sender,
    validator: p.validator,
    callData: p.callData,
    initCode,
  });
  userOp.signature = await p.signer(userOpHash, userOp);
  const res = await api<OpResult>("/api/bundler/send", { userOp });
  if (!res.success) throw new Error(`交易已上鏈但執行失敗：${res.reason ?? "未知原因"}`);
  return res;
}

export function passkeySigner(keys: PasskeyInfo[]): Signer {
  return async (hash) => {
    const { keyId, sig } = await signWithPasskey(hash, keys);
    return encodeKeyringSignature(keyId, sig);
  };
}

export type Preview = { req: number; frozenOk: boolean; summaries: TxSummary[]; ctxd: Hex };

export async function preview(account: Address, callData: Hex): Promise<Preview> {
  const [req, frozenOk, summaries, ctxd] = await publicClient.readContract({
    address: await keyringOf(account),
    abi: keyringValidatorAbi,
    functionName: "previewAssessment",
    args: [account, callData],
  });
  return { req, frozenOk, summaries: summaries as TxSummary[], ctxd };
}

/** Info: (20260927 - Luphia) 卡片自己由顯示內容計算 ctxd（不信任 App 或 RPC 給的值） */
export function ctxdOf(summaries: readonly TxSummary[]): Hex {
  return viemSha256(encodeSummaries(summaries));
}

export type CardConfirm = (req: { summaries: TxSummary[]; challenge: Hex; title?: string }) => Promise<{
  keyId: Hex;
  sig: WebAuthnSig;
}>;

/**
 * Info: (20260927 - Luphia)
 * 依權限矩陣自動選擇簽署方式：DAILY → 手機 passkey；MASTER → 卡片（螢幕確認）
 */
export async function smartSigner(
  account: Address,
  callData: Hex,
  keys: PasskeyInfo[],
  confirmOnCard: CardConfirm,
): Promise<{ signer: Signer; needs: "passkey" | "card" }> {
  const pv = await preview(account, callData);
  if (pv.req === Req.REJECT) {
    throw new Error("目前不允許這個操作：可能超過額度（額度只能由 CAFECA 調整），或需要實體卡本身確認");
  }
  if (pv.req === Req.MASTER) {
    return {
      needs: "card",
      signer: async (hash) => {
        const { keyId, sig } = await confirmOnCard({ summaries: pv.summaries, challenge: hash });
        return encodeKeyringSignature(keyId, sig);
      },
    };
  }
  return { needs: "passkey", signer: passkeySigner(keys) };
}

/** Info: (20260927 - Luphia) 指定由卡片簽署（例如新裝置上還沒有任何已註冊的 passkey，只能用卡片把自己加入） */
export async function cardSigner(account: Address, callData: Hex, confirmOnCard: CardConfirm): Promise<Signer> {
  const pv = await preview(account, callData);
  if (pv.req === Req.REJECT) throw new Error("這個操作目前不被允許");
  return async (hash) => {
    const { keyId, sig } = await confirmOnCard({ summaries: pv.summaries, challenge: hash });
    return encodeKeyringSignature(keyId, sig);
  };
}

// Info: (20260927 - Luphia) ───────────────────────── 以此裝置既有的 Passkey 登入 ─────────────────────────

/**
 * Info: (20260927 - Luphia)
 * 使用可探索的 passkey 簽一次：
 * 1. userHandle 若是 20 bytes，即為身分帳戶地址（之後新增的裝置金鑰）
 * 2. 否則為身分根金鑰：由簽章還原兩個可能公鑰，地址 = factory.getAddress(公鑰)
 * 最後以鏈上 getKey 確認這把金鑰確實屬於該帳戶。
 */
/** Info: (20261207 - Luphia) 以此裝置的 Passkey 找身分的結果 */
export type DevicePasskeyLookup =
  | { kind: "found"; address: Address; passkey: PasskeyInfo }
  /**
   * Info: (20261207 - Luphia)
   * 這把 Passkey 在目前的網路上還沒有身分（例如 Boltchain 時期建立的 Passkey，身分沒有搬到 BorgChain）。
   * 已確認出唯一的公鑰，可以直接沿用這把 Passkey（同一把私鑰）在目前的網路建立身分。
   */
  | { kind: "orphan"; passkey: PasskeyInfo; legacy: { address: Address; data: string[] } | null };

type AssertionPayload = { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string };

/** Info: (20261207 - Luphia) 以伺服器的挑戰要求一次 Passkey 斷言（allow：限定同一把 Passkey） */
async function devicePasskeyAssertion(challenge: string, allow?: string): Promise<AssertionPayload | null> {
  const { b64urlDecode, b64urlEncode } = await import("./webauthn");
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: b64urlDecode(challenge) as BufferSource,
      rpId: window.location.hostname,
      userVerification: "required",
      ...(allow ? { allowCredentials: [{ type: "public-key" as const, id: b64urlDecode(allow) as BufferSource }] } : {}),
    },
  })) as PublicKeyCredential | null;
  if (!cred) return null;
  const res = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: b64urlEncode(new Uint8Array(cred.rawId)),
    authenticatorData: b64urlEncode(new Uint8Array(res.authenticatorData)),
    clientDataJSON: b64urlEncode(new Uint8Array(res.clientDataJSON)),
    signature: b64urlEncode(new Uint8Array(res.signature)),
  };
}

type PasskeyLoginResponse = {
  address?: Address;
  passkey?: Omit<PasskeyInfo, "label">;
  orphan?: Omit<PasskeyInfo, "label">;
  legacy?: { address: Address; data: string[] } | null;
  next?: "sign-again";
  challenge?: string;
};

/**
 * Info: (20261207 - Luphia)
 * 以此裝置的 Passkey 登入：由伺服器以資料庫（鏈下金鑰目錄）找身分並建立 session，不讀區塊鏈。
 * 伺服器無法從一次簽章確定公鑰時，會請使用者用同一把 Passkey 再簽一次（onSignAgain 先提示使用者）。
 */
export async function loginWithDevicePasskey(onSignAgain?: () => void): Promise<DevicePasskeyLookup | null> {
  const { challenge } = await api<{ challenge: string }>("/api/auth/passkey");
  const first = await devicePasskeyAssertion(challenge);
  if (!first) return null;
  let r = await api<PasskeyLoginResponse>("/api/auth/passkey", { assertion: first });
  if (r.next === "sign-again" && r.challenge) {
    onSignAgain?.();
    const second = await devicePasskeyAssertion(r.challenge, first.credentialId);
    if (!second) return null;
    r = await api<PasskeyLoginResponse>("/api/auth/passkey", { assertion: second });
  }
  if (r.address && r.passkey) return { kind: "found", address: r.address, passkey: { ...r.passkey, label: "此裝置" } };
  if (r.orphan) return { kind: "orphan", passkey: { ...r.orphan, label: "此裝置（沿用原有 Passkey）" }, legacy: r.legacy ?? null };
  return null;
}

/**
 * Info: (20261207 - Luphia)
 * 在資料庫登記身分（不需要區塊鏈）。持有金鑰的證明：
 * alreadyVerified＝剛以「以此裝置的 Passkey 登入」驗證過這把金鑰；否則請使用者用這把 Passkey 再簽一次。
 */
export async function registerIdentity(pk: PasskeyInfo, kind: "v2" | "legacy", opts: { alreadyVerified?: boolean } = {}): Promise<Address> {
  const passkey = { credentialId: pk.credentialId, qx: pk.qx, qy: pk.qy, rpIdHash: pk.rpIdHash, label: pk.label };
  if (opts.alreadyVerified) {
    try {
      return (await api<{ address: Address }>("/api/identity/register", { kind, passkey })).address;
    } catch {
      /* Info: (20261207 - Luphia) 驗證已過期：改為再簽一次 */
    }
  }
  const { challenge } = await api<{ challenge: string }>("/api/identity/register");
  const assertion = await devicePasskeyAssertion(challenge, pk.credentialId);
  if (!assertion) throw new Error("已取消");
  return (await api<{ address: Address }>("/api/identity/register", { kind, passkey, assertion })).address;
}

/** Info: (20261207 - Luphia) 錢包合約尚未部署時的 initCode（由資料庫的身分登記取得工廠與根金鑰；第 4 階段：第一次用到資產時才部署） */
async function initCodeFor(sender: Address): Promise<Hex | undefined> {
  const code = await publicClient.getCode({ address: sender }).catch(() => undefined);
  if (code && code !== "0x") return undefined;
  const me = await api<{ address: Address; factory: Address | null; root: { qx: Hex; qy: Hex; rpIdHash: Hex } | null }>("/api/identity/me");
  if (me.address.toLowerCase() !== sender.toLowerCase() || !me.factory || !me.root) {
    throw new Error("錢包合約尚未建立，請先登入這個身分");
  }
  const { encodeFunctionData, concat } = await import("viem");
  const { identityAccountFactoryAbi } = await import("./contracts/abis");
  return concat([me.factory, encodeFunctionData({ abi: identityAccountFactoryAbi, functionName: "createAccount", args: [me.root.qx, me.root.qy, me.root.rpIdHash] })]);
}

/**
 * Info: (20260929 - Luphia)
 * 找出曾加入這把金鑰的帳戶（呼叫端仍須以 getKey 確認目前有效）。
 * 先查伺服器索引；索引無法使用時才由瀏覽器分段掃描鏈上 KeyAdded 事件。
 */
export async function accountsOfKey(keyId: Hex): Promise<Address[]> {
  try {
    return (await api<{ accounts: Address[] }>(`/api/index/key-accounts?keyId=${keyId}`)).accounts;
  } catch (e) {
    console.warn("索引查詢失敗，改為直接查鏈", e);
  }
  const ev = parseAbiItem("event KeyAdded(address indexed account, bytes32 indexed keyId, uint8 keyClass)");
  const head = await publicClient.getBlockNumber({ cacheTime: 0 });
  const logs = await logsInRange(
    (lo, hi) =>
      publicClient.getLogs({ address: [DEPLOYMENT.keyring, ...(DEPLOYMENT.keyring2 ? [DEPLOYMENT.keyring2] : [])], event: ev, args: { keyId }, fromBlock: lo, toBlock: hi }),
    BigInt(DEPLOYMENT.startBlock),
    head,
  ).catch(() => []);
  return [...new Set(logs.map((l) => l.args.account!))];
}

// Info: (20261207 - Luphia) ───────────────────────── 身分與裝置金鑰（資料庫為準） ─────────────────────────

export type IdentityKeyRow = {
  keyId: Hex;
  qx: Hex;
  qy: Hex;
  rpIdHash: Hex;
  label: string | null;
  keyClass: number;
  addedAt: number;
  source: string;
  /** Info: (20261207 - Luphia) 錢包合約（鏈上 Keyring）上已有這把金鑰 */
  onChain: boolean;
};
export type IdentityMe = {
  address: Address;
  registered: boolean;
  factoryKind: "v2" | "legacy" | "v3" | null;
  keys: IdentityKeyRow[];
  pendingRemoval: { keyId: Hex; label: string | null; keyClass: number }[];
};

export const identityMe = () => api<IdentityMe>("/api/identity/me");

/**
 * Info: (20261207 - Luphia)
 * 以此裝置的 Passkey 同意新增或移除裝置（docs/identity-continuity-plan.md 第 3 階段）。
 * 伺服器鏈下驗證後立即更新資料庫：新裝置立刻能登入、被移除的裝置立刻失效；錢包合約之後再同步。
 */
export async function approveKeyChange(
  w: LocalWallet,
  action: "add" | "remove",
  keyId: Hex,
  key?: { qx: Hex; qy: Hex; rpIdHash: Hex; label?: string; credentialId?: string },
) {
  const signers = action === "remove" ? w.passkeys.filter((p) => p.keyId.toLowerCase() !== keyId.toLowerCase()) : w.passkeys;
  if (!signers.length) throw new Error("請用另一個裝置移除這個裝置");
  const expires = Math.floor(Date.now() / 1000) + 300;
  const hash = keyChangeHash({ identity: getAddress(w.address), action, keyId, expires });
  const { signature } = await sign1271({ address: w.address, passkeys: signers }, { hash });
  await api("/api/identity/keys", { action, keyId, expires, signature, key });
}

import "server-only";
import { requireMemberLevel } from "./qualification";
import { randomBytes } from "crypto";
import { encodeAbiParameters, encodeFunctionData, keccak256, formatEther, type Address, type Hex } from "viem";
import { checkReceipt, finishRelay, lastExecution, reserveRelay, unresolved, type RelayOperation } from "./executions";
import { cafecaBorgOwnerAbi, cafecaBorgOwnerFactoryAbi } from "@/lib/contracts/abis";
import { writeAudit } from "../audit";
import { websiteOnly } from "../activation/website-policy";
import { revision } from "./authority";
import { dispatchOwner } from "./dispatch";
import { reconcilePayments } from "./ledger";
import { finalized } from "../activation/contracts";
import { verifyArtifact } from "../activation/contract-policy";
import { protocol } from "../activation/program";
import { HttpError } from "../session";
import { read, update, type Store, type BorgOwner } from "../store";
import { chainError, borgPublic, borgRelayer } from "./chain";
import { requireBorg } from "./config";
import { kycOf, ownerOf, predictOwner, prepareOwner, type RootKey } from "./owner";
import { takeAction, verifyDeviceDigest } from "../authorization";
import { executionCall, executeDigest, ownerFields, type ExecAction, type OwnerTerms } from "@/lib/borg-execution";
import type { Proof } from "@/lib/authorization";
export { executeDigest, type ExecAction } from "@/lib/borg-execution";
import { accessVersion, usableKey, checkSession, type Actor } from "../access";
import { rootKeyIdOf } from "../passkey-auth/identities";
import type { WebAuthnSig } from "../passkey-auth/webauthn-verify";

/**
 * Info: (20261210 - Luphia)
 * 主人合約的部署與代送（ADR-15）。
 * - 部署：代送錢包呼叫工廠 deploy（地址事先已算出，冪等）。
 * - 執行：伺服器組好一個允許的呼叫與摘要 → 會員以 Passkey 簽摘要 → 伺服器先模擬、再代送 execute。
 *   合約本身限制呼叫對象與函式（只能撥給自己的 drone、收回到主人合約、管理 Passkey 與工作階段金鑰），
 *   這裡只是先擋下明顯不允許的請求並給出看得懂的錯誤。
 * - 每位會員每日代送上限 BORG_RELAY_PER_DAY（預設 20）。
 */

const lower = (a: string) => a.toLowerCase();
const DAY = 24 * 3600 * 1000;

async function checkQuota(account: string) {
  const cfg = await requireBorg();
  const n = ((await read()).borgRelays ?? []).filter((r) => r.account === lower(account) && r.at > Date.now() - DAY).length;
  if (n >= cfg.relayPerDay) throw new HttpError(429, `每天最多代送 ${cfg.relayPerDay} 筆鏈上操作，請明天再試`);
}

async function recordRelay(account: string, kind: "deploy" | "execute", tx: string) {
  await update((s) => {
    s.borgRelays ??= [];
    s.borgRelays = s.borgRelays.filter((r) => r.operation?.status === "pending" || r.at > Date.now() - 7 * DAY);
    s.borgRelays.push({ account: lower(account), kind, tx, at: Date.now() });
  });
}

async function isDeployed(owner: string) {
  const client = await borgPublic();
  const request = client.getCode({ address: owner as Address });
  const code = websiteOnly() ? await request : await request.catch(() => undefined);
  if (!code || code === "0x") return false;
  if (websiteOnly()) verifyArtifact("CafecaBorgOwner", code, { protocol });
  return true;
}

export async function ownerTerms(actor: Actor): Promise<OwnerTerms> {
  const cfg = await requireBorg();
  if (websiteOnly()) await requireMemberLevel(await read(), actor.address);
  return { chainId: cfg.chainId, factory: cfg.ownerFactory, protocol: cfg.protocol, keyId: actor.keyId };
}

export async function approveOwner(actor: Actor, origin: string, proof: Proof) {
  const terms = await ownerTerms(actor);
  const verified = await update(s => takeAction(s, actor, origin, "borg.owner", ownerFields(terms), proof));
  return enableOwner(actor, { keyId: actor.keyId, qx: verified.qx, qy: verified.qy, rpIdHash: verified.rpIdHash }, terms);
}

// Info: (20261224 - Luphia) 僅接受已核准的根憑證。初次建立與重試部署都必須固定工廠、網路與協定。
export async function enableOwner(actor: Actor, key: RootKey, terms: OwnerTerms): Promise<BorgOwner> {
  const account = actor.address;
  if (websiteOnly()) await requireMemberLevel(await read(), account);
  const rec = await prepareOwner(actor, key);
  const current = await ownerTerms(actor);
  checkSession(await read(), actor);
  if (rec.chainId !== terms.chainId || lower(rec.factory) !== lower(terms.factory) || terms.keyId !== actor.keyId ||
      current.chainId !== terms.chainId || lower(current.factory) !== lower(terms.factory) ||
      lower(current.protocol) !== lower(terms.protocol) || (!rec.deployedAt && lower(rec.keyId) !== lower(actor.keyId)))
    throw new HttpError(409, "主人合約的裝置、工廠或網路已變更，請重新核對");
  const managed = websiteOnly();
  if (managed && predictOwner(current.factory as Address, current.protocol as Address, rec.salt as Hex, rec.qx as Hex, rec.qy as Hex,
    rec.rpIdHash as Hex) !== rec.owner) throw new HttpError(409, "主人合約推導結果不符");
  if (rec.deployedAt) return rec;
  if (await isDeployed(rec.owner)) {
    return update((s) => {
      checkSession(s, actor);
      const r = s.borgOwners![lower(account)];
      if (r.owner !== rec.owner || !kycOf(s, account).l2) throw new HttpError(409, "主人合約或會員資格已變更");
      if (managed && s.borgOperations?.entries.some(e => e.kind === "deploy" && (e.status === "pending" || e.status === "review")))
        throw new HttpError(409, "請等待原主人合約的部署收據");
      r.deployedAt ??= Date.now();
      return r;
    });
  }
  await checkQuota(account);
  const state = await read();
  checkSession(state, actor);
  const hash = managed ? await dispatchOwner({ type: "deploy", owner: rec }, revision(state), (s, entry) => {
    checkSession(s, actor);
    const currentOwner = s.borgOwners?.[lower(account)];
    if (!currentOwner || currentOwner.owner !== rec.owner || currentOwner.deployedAt || !kycOf(s, account).l2 ||
        (s.borgRelays ?? []).filter(r => r.account === lower(account) && r.at > Date.now() - DAY).length >=
          (s.borgSettings?.relayPerDay ?? 20)) throw new HttpError(409, "主人合約或代送額度已變更");
    (s.borgRelays ??= []).push({ account: lower(account), kind: "deploy", tx: entry.tx, at: entry.at });
  }) : await (await borgRelayer())
    .writeContract({
      address: rec.factory as Address,
      abi: cafecaBorgOwnerFactoryAbi,
      functionName: "deploy",
      args: [rec.salt as Hex, rec.qx as Hex, rec.qy as Hex, rec.rpIdHash as Hex],
    })
    .catch((e) => {
      throw chainError(e, "啟用區塊鏈智能代理主人");
    });
  if (!managed) await recordRelay(account, "deploy", hash);
  const client = await borgPublic();
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (managed) {
    await reconcilePayments(client, await finalized(), current.chainId);
    const state = await read();
    const outcome = state.borgOperations?.entries.find(e => e.tx === hash);
    if (outcome?.status === "reverted") throw new HttpError(502, "主人合約部署已回復，請核對交易");
    if (outcome?.status !== "confirmed" || state.borgOwners?.[lower(account)]?.deployTx !== hash)
      throw new HttpError(409, "已送出，請等待主人合約收據。無須重複建立。");
  }
  if (receipt.status !== "success" || !(await isDeployed(rec.owner))) throw new HttpError(502, "主人合約部署失敗，請稍後再試");
  const out = await update((s) => {
    const r = s.borgOwners![lower(account)];
    r.deployedAt = Date.now();
    r.deployTx = hash;
    return r;
  });
  await writeAudit({ who: lower(account), action: "borg.owner.deploy", owner: out.owner, tx: hash });
  return out;
}

// Info: (20261210 - Luphia) ───────────────────────── 執行：組呼叫 → Passkey 簽 → 代送 ─────────────────────────

type Pending = { sid: string; origin: string; chainId: number; protocol: Address; version: number; account: string; owner: Address; target: Address; value: bigint; data: Hex; nonce: bigint; deadline: bigint; digest: Hex; action: ExecAction; exp: number };

const g = globalThis as unknown as { cafecaBorgPending?: Map<string, Pending> };
const pending = () => (g.cafecaBorgPending ??= new Map());

export async function prepareExecute(actor: Actor, origin: string, action: ExecAction) {
  const account = actor.address;
  const cfg = await requireBorg();
  const rec = await ownerOf(account);
  if (!rec?.deployedAt) throw new HttpError(409, "請先啟用主人合約");
  const owner = rec.owner as Address;
  if (rec.chainId !== cfg.chainId) throw new HttpError(409, "主人合約所屬網路不符");
  const scope = { chainId: cfg.chainId, owner, protocol: cfg.protocol };
  let call;
  try { call = executionCall(scope, action); }
  catch { throw new HttpError(400, "操作、地址、金額或裝置格式錯誤"); }
  const { target, value, data } = call;
  const state = await read();
  checkSession(state, actor);
  await requireMemberLevel(state, account);
  if (unresolved(state, account)) throw new HttpError(409, "前一筆交易待確認，請先查詢原交易");
  if (action.kind === "add-passkey") {
    const keyId = rootKeyIdOf(action.qx as Hex, action.qy as Hex);
    const k = usableKey(state, account, keyId);
    if (!k || k.keyClass !== 1 || lower(k.rpIdHash) !== lower(action.rpIdHash))
      throw new HttpError(403, "只能加入你帳號中有效的裝置 Passkey");
  }
  const pub = await borgPublic();
  const ok = await pub.readContract({ address: owner, abi: cafecaBorgOwnerAbi, functionName: "allowed", args: [target, value, data] });
  if (!ok) throw new HttpError(403, action.kind === "fund" || action.kind === "reclaim" ? "只能撥款給、或收回自己是主人的區塊鏈智能代理" : "主人合約不允許這個操作");
  if (value > 0n) {
    const bal = await pub.getBalance({ address: owner });
    if (bal < value) throw new HttpError(409, `主人合約餘額不足（目前 ${formatEther(bal)} BOLT）`);
  }
  const nonce = await pub.readContract({ address: owner, abi: cafecaBorgOwnerAbi, functionName: "nonce" });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const digest = executeDigest(cfg.chainId, owner, target, value, data, nonce, deadline);
  const id = randomBytes(12).toString("base64url");
  pending().set(id, { ...scope, sid: actor.sid, origin, version: accessVersion(state, account), account: lower(account), target, value, data, nonce, deadline, digest, action, exp: Date.now() + 10 * 60_000 });
  for (const [k, p] of pending()) if (p.exp < Date.now()) pending().delete(k);
  return { ...scope, id, digest, keyId: actor.keyId, nonce: nonce.toString(), deadline: deadline.toString() };
}

export type WebAuthnSigInput = { authenticatorData: Hex; clientDataJSON: string; challengeIndex: string | number; typeIndex: string | number; r: Hex; s: Hex };

/** Info: (20261210 - Luphia) 主人合約的 Passkey 簽章格式：abi.encode(uint8 1, abi.encode(bytes32 keyId, WebAuthnLib.Sig)) */
export function encodePasskeySig(keyId: Hex, sig: WebAuthnSigInput): Hex {
  const inner = encodeAbiParameters(
    [
      { type: "bytes32" },
      { type: "tuple", components: [{ type: "bytes" }, { type: "string" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }] },
    ],
    [keyId, [sig.authenticatorData, sig.clientDataJSON, BigInt(sig.challengeIndex), BigInt(sig.typeIndex), sig.r, sig.s]],
  );
  return encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [1, inner]);
}

export async function submitExecute(actor: Actor, origin: string, id: string, keyId: Hex, sig: WebAuthnSigInput) {
  const account = actor.address;
  const p = pending().get(id);
  if (!p || p.sid !== actor.sid || p.origin !== origin || actor.keyId !== lower(keyId) || p.account !== lower(account) || p.exp <= Date.now()) throw new HttpError(410, "這筆操作已過期，請重新開始");
  pending().delete(id);
  const signer = usableKey(await read(), account, keyId);
  if (!signer || signer.keyClass !== 1 || !verifyDeviceDigest(p.digest, origin, actor.keyId, signer, {
    ...sig, typeIndex: String(sig.typeIndex), challengeIndex: String(sig.challengeIndex),
  })) throw new HttpError(403, "請重新以本次登入的 Passkey 核准");
  await checkQuota(account);
  const signature = encodePasskeySig(keyId, sig);
  const pub = await borgPublic();
  const w = await borgRelayer();
  const args = [p.target, p.value, p.data, p.deadline, signature] as const;
  try {
    await pub.simulateContract({ address: p.owner, abi: cafecaBorgOwnerAbi, functionName: "execute", args, account: w.account });
  } catch (e) {
    const msg = (e as Error).message;
    throw new HttpError(400, /BadSignature/.test(msg) ? "簽章不被主人合約接受：請使用啟用區塊鏈智能代理主人時的裝置，或先把這台裝置加入主人合約" : "主人合約拒絕這筆操作，請檢查裝置權限及鏈上額度");
  }
  const cfg = await requireBorg();
  if (p.chainId !== cfg.chainId || lower(p.protocol) !== lower(cfg.protocol) || pub.chain.id !== p.chainId ||
    w.chain.id !== p.chainId || await pub.getChainId() !== p.chainId)
    throw new HttpError(409, "網路或主人合約已變更，請重新核對");
  const target = p.action.kind === "add-passkey" ? rootKeyIdOf(p.action.qx as Hex, p.action.qy as Hex) : null;
  const reserve = (current: Store, tx: Hex, relayerNonce: number) => {
    const op: RelayOperation = { tx, owner: p.owner, target: p.target, value: p.value.toString(), nonce: p.nonce.toString(),
      selector: p.data.slice(0, 10) as Hex, relayer: w.account.address, relayerNonce, chainId: p.chainId,
      deadline: Number(p.deadline) * 1000, status: "pending", summary: executionCall(p, p.action).summary };
    if (p.version !== accessVersion(current, account) || (target && !usableKey(current, account, target)))
      throw new HttpError(409, "裝置權限已變更，請重新確認");
    if (websiteOnly() && !kycOf(current, account).l2) throw new HttpError(403, "實名會員資格已變更");
    reserveRelay(current, actor, op, cfg.relayPerDay);
  };
  if (websiteOnly()) {
    const tx = await dispatchOwner({ type: "execute", account, owner: p.owner, args }, revision(await read()),
      (current, entry) => reserve(current, entry.tx, entry.nonce));
    return reconcileExecution(actor, tx, true);
  }
  const request = await w.prepareTransactionRequest({ to: p.owner,
    data: encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "execute", args }) });
  const raw = await w.signTransaction(request);
  const tx = keccak256(raw);
  await update(current => reserve(current, tx, request.nonce));
  // Info: (20261224 - Luphia) 節點未回覆時不能假定交易沒送出。只查原雜湊，不重送、不保存已簽交易內容。
  const sent = await pub.sendRawTransaction({ serializedTransaction: raw }).catch(() => null);
  if (sent !== tx) return lastExecution(await read(), account)!;
  return reconcileExecution(actor, tx, true);
}

export async function reconcileExecution(actor: Actor, tx: Hex, wait = false) {
  const snapshot = await read();
  checkSession(snapshot, actor);
  const account = actor.address;
  const op = unresolved(snapshot, account);
  const last = lastExecution(snapshot, account);
  if (!op || op.tx !== tx) {
    if (last && last.tx === tx) return last;
    throw new HttpError(404, "找不到這筆待確認交易");
  }
  const pub = await borgPublic();
  if (pub.chain.id !== op.chainId || await pub.getChainId().catch(() => null) !== op.chainId) return last!;
  const receipt = await (wait ? pub.waitForTransactionReceipt({ hash: tx, timeout: 12_000 }) :
    pub.getTransactionReceipt({ hash: tx })).catch(() => null);
  if (websiteOnly()) {
    if (receipt) await reconcilePayments(pub, await finalized(), op.chainId);
    return lastExecution(await read(), account)!;
  }
  let outcome: Pick<RelayOperation, "status" | "block" | "fee"> | null = receipt ? checkReceipt(op, receipt) : null;
  if (!receipt && Date.now() > op.deadline) {
    const block = await pub.getBlock({ blockTag: "latest" }).catch(() => null);
    if (block && block.timestamp * 1000n > BigInt(op.deadline)) {
      const nonce = await pub.readContract({ address: op.owner, abi: cafecaBorgOwnerAbi, functionName: "nonce",
        blockNumber: block.number }).catch(() => null);
      if (nonce?.toString() === op.nonce) outcome = { status: "expired", block: block.number.toString() };
    }
  }
  if (outcome && await update(s => finishRelay(s, account, tx, outcome))) {
    await writeAudit({ who: lower(account), action: "borg.execute." + outcome.status, owner: op.owner, tx,
      value: op.value, block: outcome.block, fee: outcome.fee });
  }
  return lastExecution(await read(), account)!;
}

/** Info: (20261210 - Luphia) 主人合約的 BOLT 餘額 */
export async function ownerBalance(owner: string) {
  return formatEther(await (await borgPublic()).getBalance({ address: owner as Address }));
}

// Info: (20261224 - Luphia) 保留配對規格的簽名格式，另核對實際登入、網站來源和本站已登記的公鑰。
export async function verifyAccountPasskey(actor: Actor, origin: string, digest: Hex,
  passkey: { keyId: Hex; qx: Hex; qy: Hex } | undefined, sig: WebAuthnSig | undefined): Promise<RootKey> {
  const s = await read();
  checkSession(s, actor);
  const key = usableKey(s, actor.address, actor.keyId);
  if (!key || key.keyClass !== 1 || !passkey || !sig || lower(passkey.keyId ?? "") !== actor.keyId ||
    lower(key.qx) !== lower(passkey.qx ?? "") || lower(key.qy) !== lower(passkey.qy ?? "") ||
    !verifyDeviceDigest(digest, origin, actor.keyId, key, { ...sig, typeIndex: String(sig.typeIndex), challengeIndex: String(sig.challengeIndex) }))
    throw new HttpError(403, "請重新以本次登入的 Passkey 確認配對");
  return { keyId: actor.keyId, qx: key.qx as Hex, qy: key.qy as Hex, rpIdHash: key.rpIdHash as Hex };
}

/**
 * Info: (20261211 - Luphia)
 * 可以管理主人合約的裝置：這個身分的裝置 Passkey（不含實體卡），標示哪些已在主人合約上。
 * 已加入的裝置可以在自己的 Passkey 確認後把其他裝置加入或移除（至少保留一把）。
 */
export async function ownerDevices(account: string) {
  const rec = await ownerOf(account);
  if (!rec?.deployedAt) return [];
  const s = await read();
  const keys = Object.entries(s.identityKeys?.[lower(account)] ?? {}).filter(([, k]) => k.keyClass === 1);
  const pub = await borgPublic();
  const out = [];
  for (const [keyId, k] of keys) {
    const p = await pub.readContract({ address: rec.owner as Address, abi: cafecaBorgOwnerAbi, functionName: "passkeys", args: [keyId as Hex] }).catch(() => null);
    const onContract = !!p && (BigInt(p[0]) !== 0n || BigInt(p[1]) !== 0n);
    out.push({ keyId, revoked: !!k.revokedAt, unknown: !p, label: k.label ?? null, addedAt: k.addedAt, qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, onContract, root: keyId === lower(rec.keyId) });
  }
  return out.sort((a, b) => Number(b.onContract) - Number(a.onContract) || a.addedAt - b.addedAt);
}

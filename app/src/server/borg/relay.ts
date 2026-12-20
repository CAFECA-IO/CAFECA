import "server-only";
import { randomBytes } from "crypto";
import { encodeAbiParameters, encodeFunctionData, getAddress, hexToBytes, isAddress, keccak256, parseEther, formatEther, type Address, type Hex } from "viem";
import { cafecaBorgOwnerAbi, cafecaBorgOwnerFactoryAbi } from "@/lib/contracts/abis";
import { writeAudit } from "../audit";
import { HttpError } from "../session";
import { read, update, type BorgOwner } from "../store";
import { chainError, borgPublic, borgRelayer } from "./chain";
import { requireBorg } from "./config";
import { ownerOf, prepareOwner, type RootKey } from "./owner";
import { directoryOf } from "../passkey-auth/key-directory";
import { isKeyRevoked, rootKeyIdOf, upsertKeyFromChain } from "../passkey-auth/identities";
import { verifyWebAuthn, type WebAuthnSig } from "../passkey-auth/webauthn-verify";
import { accountsOfKey } from "../indexer";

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

const PROTOCOL_ABI = [
  { type: "function", name: "fund", stateMutability: "payable", inputs: [{ name: "drone", type: "address" }], outputs: [] },
  { type: "function", name: "transferFrom", stateMutability: "nonpayable", inputs: [{ name: "drone", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

async function checkQuota(account: string) {
  const cfg = await requireBorg();
  const n = ((await read()).borgRelays ?? []).filter((r) => r.account === lower(account) && r.at > Date.now() - DAY).length;
  if (n >= cfg.relayPerDay) throw new HttpError(429, `每天最多代送 ${cfg.relayPerDay} 筆鏈上操作，請明天再試`);
}

async function recordRelay(account: string, kind: "deploy" | "execute", tx: string) {
  await update((s) => {
    s.borgRelays ??= [];
    s.borgRelays = s.borgRelays.filter((r) => r.at > Date.now() - 7 * DAY);
    s.borgRelays.push({ account: lower(account), kind, tx, at: Date.now() });
  });
}

async function isDeployed(owner: string) {
  const code = await (await borgPublic()).getCode({ address: owner as Address }).catch(() => undefined);
  return !!code && code !== "0x";
}

const ownerChallenges = () => ((globalThis as unknown as { cafecaBorgOwnerCh?: Map<string, { challenge: Hex; exp: number }> }).cafecaBorgOwnerCh ??= new Map());

/** Info: (20261210 - Luphia) 建立主人合約前的 challenge：會員以這台裝置的 Passkey 簽署，證明持有將成為根 Passkey 的金鑰 */
export async function ownerChallenge(account: string) {
  await requireBorg();
  const challenge = keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }, { type: "bytes32" }], ["cafeca-borg-owner-enable", getAddress(account), `0x${randomBytes(32).toString("hex")}`]));
  ownerChallenges().set(lower(account), { challenge, exp: Date.now() + 5 * 60_000 });
  return { challenge };
}

export type EnableProof = { challenge: Hex; passkey: { keyId: Hex; qx: Hex; qy: Hex }; sig: WebAuthnSig };

/**
 * Info: (20261210 - Luphia)
 * 建立（必要時部署）主人合約。根 Passkey＝會員剛簽署 challenge 的這把金鑰：
 * - 簽章以 WebAuthn 驗證，rpIdHash 取自簽章的 authenticatorData（不信任前端提供的值）；
 * - 這把金鑰必須屬於這個身分：資料庫的裝置金鑰、鏈下金鑰目錄或鏈上 Keyring 任一處有效即可（與登入的判斷相同），
 *   只在鏈上或目錄的金鑰會補進資料庫。
 */
export async function enableOwner(account: string, proof?: EnableProof, proven?: RootKey): Promise<BorgOwner> {
  const existing = await ownerOf(account);
  const rec = existing ?? (await prepareOwner(account, proven ?? (await provenRootKey(account, proof))));
  if (rec.deployedAt) return rec;
  if (await isDeployed(rec.owner)) {
    return update((s) => {
      const r = s.borgOwners![lower(account)];
      r.deployedAt ??= Date.now();
      return r;
    });
  }
  await checkQuota(account);
  const w = await borgRelayer();
  const hash = await w
    .writeContract({
      address: rec.factory as Address,
      abi: cafecaBorgOwnerFactoryAbi,
      functionName: "deploy",
      args: [rec.salt as Hex, rec.qx as Hex, rec.qy as Hex, rec.rpIdHash as Hex],
    })
    .catch((e) => {
      throw chainError(e, "啟用區塊鏈智能代理主人");
    });
  await recordRelay(account, "deploy", hash);
  const receipt = await (await borgPublic()).waitForTransactionReceipt({ hash, timeout: 60_000 });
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

export type ExecAction =
  | { kind: "fund"; drone: string; amount: string }
  | { kind: "reclaim"; drone: string; amount: string }
  | { kind: "add-passkey"; qx: string; qy: string; rpIdHash: string }
  | { kind: "remove-passkey"; keyId: string };

type Pending = { account: string; owner: Address; target: Address; value: bigint; data: Hex; nonce: bigint; deadline: bigint; digest: Hex; action: ExecAction; exp: number };

const g = globalThis as unknown as { cafecaBorgPending?: Map<string, Pending> };
const pending = () => (g.cafecaBorgPending ??= new Map());

export function executeDigest(chainId: number, owner: Address, target: Address, value: bigint, data: Hex, nonce: bigint, deadline: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint64" }],
      ["cafeca-borg-owner-execute", BigInt(chainId), owner, target, value, keccak256(data), nonce, deadline],
    ),
  );
}

function nanite(amount: string) {
  if (!/^\d+(\.\d{1,18})?$/.test(amount.trim())) throw new HttpError(400, "金額格式錯誤");
  const v = parseEther(amount.trim());
  if (v <= 0n) throw new HttpError(400, "金額需大於 0");
  return v;
}

export async function prepareExecute(account: string, action: ExecAction) {
  const cfg = await requireBorg();
  const rec = await ownerOf(account);
  if (!rec?.deployedAt) throw new HttpError(409, "請先啟用主人合約");
  const owner = rec.owner as Address;
  let target: Address = owner;
  let value = 0n;
  let data: Hex;
  let summary: string;
  switch (action.kind) {
    case "fund":
    case "reclaim": {
      if (!isAddress(action.drone)) throw new HttpError(400, "區塊鏈智能代理地址格式錯誤");
      const drone = getAddress(action.drone);
      const amount = nanite(action.amount);
      target = cfg.protocol;
      if (action.kind === "fund") {
        value = amount;
        data = encodeFunctionData({ abi: PROTOCOL_ABI, functionName: "fund", args: [drone] });
        summary = `撥 ${formatEther(amount)} nanite 給區塊鏈智能代理 ${drone}`;
      } else {
        data = encodeFunctionData({ abi: PROTOCOL_ABI, functionName: "transferFrom", args: [drone, owner, amount] });
        summary = `從區塊鏈智能代理 ${drone} 收回 ${formatEther(amount)} nanite 到主人合約`;
      }
      break;
    }
    case "add-passkey": {
      data = encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "addPasskey", args: [action.qx as Hex, action.qy as Hex, action.rpIdHash as Hex] });
      summary = "讓另一台裝置的 Passkey 也能管理主人合約";
      // Info: (20261211 - Luphia) 只能加入這個身分自己的裝置金鑰
      const keyId = rootKeyIdOf(action.qx as Hex, action.qy as Hex).toLowerCase();
      const k = (await read()).identityKeys?.[lower(account)]?.[keyId];
      if (!k || k.revokedAt || k.rpIdHash.toLowerCase() !== lower(action.rpIdHash)) throw new HttpError(403, "只能加入你帳號中的裝置 Passkey");
      break;
    }
    case "remove-passkey": {
      if (!/^0x[0-9a-fA-F]{64}$/.test(action.keyId)) throw new HttpError(400, "keyId 格式錯誤");
      data = encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "removePasskey", args: [action.keyId as Hex] });
      summary = "讓這台裝置的 Passkey 不能再管理主人合約";
      break;
    }
    default:
      throw new HttpError(400, "不支援的操作");
  }
  const pub = await borgPublic();
  const ok = await pub.readContract({ address: owner, abi: cafecaBorgOwnerAbi, functionName: "allowed", args: [target, value, data] });
  if (!ok) throw new HttpError(403, action.kind === "fund" || action.kind === "reclaim" ? "只能撥款給、或收回自己是主人的區塊鏈智能代理" : "主人合約不允許這個操作");
  if (value > 0n) {
    const bal = await pub.getBalance({ address: owner });
    if (bal < value) throw new HttpError(409, `主人合約餘額不足（目前 ${formatEther(bal)} nanite）`);
  }
  const nonce = await pub.readContract({ address: owner, abi: cafecaBorgOwnerAbi, functionName: "nonce" });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const digest = executeDigest(cfg.chainId, owner, target, value, data, nonce, deadline);
  const id = randomBytes(12).toString("base64url");
  pending().set(id, { account: lower(account), owner, target, value, data, nonce, deadline, digest, action, exp: Date.now() + 10 * 60_000 });
  for (const [k, p] of pending()) if (p.exp < Date.now()) pending().delete(k);
  return { id, digest, summary, rootKeyId: rec.keyId };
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

export async function submitExecute(account: string, id: string, keyId: Hex, sig: WebAuthnSigInput) {
  const p = pending().get(id);
  if (!p || p.account !== lower(account) || p.exp < Date.now()) throw new HttpError(410, "這筆操作已過期，請重新開始");
  pending().delete(id);
  await checkQuota(account);
  const signature = encodePasskeySig(keyId, sig);
  const pub = await borgPublic();
  const w = await borgRelayer();
  const args = [p.target, p.value, p.data, p.deadline, signature] as const;
  try {
    await pub.simulateContract({ address: p.owner, abi: cafecaBorgOwnerAbi, functionName: "execute", args, account: w.account });
  } catch (e) {
    const msg = (e as Error).message;
    throw new HttpError(400, /BadSignature/.test(msg) ? "簽章不被主人合約接受：請使用啟用區塊鏈智能代理主人時的裝置，或先把這台裝置加入主人合約" : `主人合約拒絕這筆操作：${msg.slice(0, 160)}`);
  }
  const hash = await w.writeContract({ address: p.owner, abi: cafecaBorgOwnerAbi, functionName: "execute", args }).catch((e) => {
    throw chainError(e, "送出操作");
  });
  await recordRelay(account, "execute", hash);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (receipt.status !== "success") throw new HttpError(502, "鏈上執行失敗");
  await writeAudit({ who: lower(account), action: `borg.execute.${p.action.kind}`, owner: p.owner, tx: hash, value: p.value.toString() });
  return { tx: hash };
}

/** Info: (20261210 - Luphia) 主人合約的 nanite 餘額 */
export async function ownerBalance(owner: string) {
  return formatEther(await (await borgPublic()).getBalance({ address: owner as Address }));
}

async function provenRootKey(account: string, proof?: EnableProof): Promise<RootKey> {
  if (!proof?.passkey || !proof.sig || !proof.challenge) throw new HttpError(400, "請以這台裝置的 Passkey 確認後再建立主人合約");
  const ch = ownerChallenges().get(lower(account));
  ownerChallenges().delete(lower(account));
  if (!ch || ch.exp < Date.now() || ch.challenge.toLowerCase() !== proof.challenge.toLowerCase()) throw new HttpError(409, "確認已逾時，請再按一次建立主人合約");
  return verifyAccountPasskey(account, proof.challenge, proof.passkey, proof.sig);
}

/**
 * Info: (20261211 - Luphia)
 * 驗證會員以 Passkey 簽了 digest：簽章以 WebAuthn 驗證（rpIdHash 取自 authenticatorData），
 * 這把金鑰屬於這個身分（資料庫、鏈下目錄或鏈上 Keyring 任一處有效；只在鏈上或目錄的補進資料庫）。
 * 回傳這把金鑰（可作為主人合約的根 Passkey）。
 */
export async function verifyAccountPasskey(account: string, digest: Hex, passkey: { keyId: Hex; qx: Hex; qy: Hex } | undefined, sig: WebAuthnSig | undefined): Promise<RootKey> {
  if (!passkey || !sig) throw new HttpError(400, "請以這台裝置的 Passkey 確認");
  const proof = { challenge: digest, passkey, sig };
  const { keyId, qx, qy } = proof.passkey;
  if (rootKeyIdOf(qx, qy).toLowerCase() !== keyId.toLowerCase()) throw new HttpError(400, "Passkey 公鑰與 keyId 不符");
  const ad = proof.sig.authenticatorData;
  if (!/^0x[0-9a-fA-F]{74,}$/.test(ad)) throw new HttpError(400, "Passkey 簽章格式錯誤");
  const rpIdHash = ad.slice(0, 66).toLowerCase() as Hex;
  if (!verifyWebAuthn(hexToBytes(proof.challenge), proof.sig, rpIdHash, qx, qy)) throw new HttpError(401, "Passkey 簽章驗證失敗，請再試一次");

  // Info: (20261210 - Luphia) 這把金鑰是否屬於這個身分（與登入相同的三個來源）
  const s = await read();
  const id = lower(account);
  const dbKey = s.identityKeys?.[id]?.[keyId.toLowerCase()];
  let known = !!dbKey && !dbKey.revokedAt && dbKey.qx.toLowerCase() === qx.toLowerCase() && dbKey.qy.toLowerCase() === qy.toLowerCase();
  if (!known && !dbKey?.revokedAt) {
    const dir = directoryOf(s)[id]?.[keyId.toLowerCase()];
    const inDir = !!dir && dir.qx.toLowerCase() === qx.toLowerCase() && dir.qy.toLowerCase() === qy.toLowerCase();
    const onChain = inDir || (await accountsOfKey(keyId).catch(() => [] as Address[])).some((a) => lower(a) === id);
    if (onChain && !(await isKeyRevoked(getAddress(account), keyId))) {
      await upsertKeyFromChain(getAddress(account), keyId, { qx, qy, rpIdHash, keyClass: dir?.keyClass ?? 1, addedAt: Math.floor(Date.now() / 1000) });
      known = true;
    }
  }
  if (!known) throw new HttpError(403, "這把 Passkey 不屬於目前登入的帳號，或已從帳號移除");
  return { keyId, qx, qy, rpIdHash };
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
  const keys = Object.entries(s.identityKeys?.[lower(account)] ?? {}).filter(([, k]) => !k.revokedAt && k.keyClass !== 2);
  const pub = await borgPublic();
  const out = [];
  for (const [keyId, k] of keys) {
    const p = await pub.readContract({ address: rec.owner as Address, abi: cafecaBorgOwnerAbi, functionName: "passkeys", args: [keyId as Hex] }).catch(() => null);
    const onContract = !!p && (BigInt(p[0]) !== 0n || BigInt(p[1]) !== 0n);
    out.push({ keyId, label: k.label ?? null, addedAt: k.addedAt, qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, onContract, root: keyId === lower(rec.keyId) });
  }
  return out.sort((a, b) => Number(b.onContract) - Number(a.onContract) || a.addedAt - b.addedAt);
}

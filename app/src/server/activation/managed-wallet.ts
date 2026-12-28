import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress, hexToBytes, isAddressEqual, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PILOT_CHAIN } from "@/lib/config";
import { signedRelease } from "./approval";
import { openCommission } from "./web-authority";
import { policyVault, readEntry, writeEntry } from "./web-files";
import { gate } from "./web-gate";
import { mandate } from "./web-mandate";
import { verifyVotes, type Votes } from "./web-votes";
import { planPin } from "./pilot";
import { dispatchDeadline, verifiedOrder, type WorkOrder } from "./deployment";
import { unsignedBatch, verifyRaw } from "./transactions";
import { certified, digestPattern, exact, hashOf, preapprovedKey, requireCondition, station, webDeployment, withinWindow } from "./trust";

export type Vault = { dir: string; anchor: string; role: "deploy" | "claim"; wrap: Buffer; chainId?: number };
const location = (v: Vault) => join(v.dir, "account.sealed");
const context = (v: Vault, address: Address) =>
  Buffer.from(JSON.stringify(["CAFECA/BORG/account/1", v.anchor, v.chainId ?? PILOT_CHAIN, v.role, address]));

export function privateDirectory(dir: string) {
  const st = lstatSync(dir);
  requireCondition(st.isDirectory() && st.uid === process.getuid?.() && !(st.mode & 0o077), "PRIVATE_VOLUME_REQUIRED");
}

// Info: (20261228 - Luphia) Runner 每次只掛入一個用途的唯讀包裝鑰。掛載錯誤時不得退回環境中的另一份鑰匙。
export function mountedWrap(dir: string, role: Vault["role"], provided?: string) {
  const path = (r: string) => join(dir, "cafeca-" + r + "-wrap");
  requireCondition(!lstatSync(path(role === "claim" ? "deploy" : "claim"), { throwIfNoEntry: false }), "WALLET_ISOLATION");
  if (!lstatSync(path(role), { throwIfNoEntry: false })) return provided;
  requireCondition(provided === undefined, "WALLET_ISOLATION");
  const fd = openSync(path(role), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    requireCondition(st.isFile() && st.uid === process.getuid?.() && st.nlink === 1 &&
      (st.mode & 0o777) === 0o400 && [32, 33, 64, 65].includes(st.size), "PROTECTED_WRAP_REQUIRED");
    const bytes = readFileSync(fd);
    try {
      requireCondition(bytes.length === st.size && bytes.every(b => b < 128), "PROTECTED_WRAP_REQUIRED");
      return bytes.toString("ascii").replace(/\n$/, "");
    } finally { bytes.fill(0); }
  } finally { closeSync(fd); }
}

export function createOnce(dir: string, name: string, value: unknown) {
  privateDirectory(dir);
  requireCondition(/^[a-z0-9.-]+$/.test(name) && !name.startsWith("."), "PRIVATE_FILE_REQUIRED");
  writeFileSync(join(dir, name), JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function check(v: Vault) {
  privateDirectory(v.dir);
  requireCondition(digestPattern.test(v.anchor) && (v.role === "deploy" || v.role === "claim") &&
    v.wrap.length === 32 && new Set(v.wrap).size >= 12, "ACCOUNT_BINDING");
}

// Info: (20261228 - Luphia) 每個職責只有獨立的空卷能初始化一次。啟動與復原模式絕不在遺失時自動補產。
export function provision(v: Vault) {
  check(v);
  requireCondition(readdirSync(v.dir).length === 0, "ACCOUNT_EXISTS");
  const bytes = Buffer.from(hexToBytes(generatePrivateKey()));
  try {
    const address = privateKeyToAccount(toHex(bytes)).address;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", v.wrap, iv);
    cipher.setAAD(context(v, address));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    createOnce(v.dir, "account.sealed", { v: 1, address, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"),
      ciphertext: ciphertext.toString("hex") });
    return walletIdentity(v, address);
  } finally { bytes.fill(0); }
}

function open(v: Vault, expected: Address) {
  check(v);
  const fd = openSync(location(v), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    requireCondition(st.isFile() && st.size < 512 && st.nlink === 1 && st.uid === process.getuid?.() &&
      !(st.mode & 0o077), "PRIVATE_FILE_REQUIRED");
    const box = JSON.parse(readFileSync(fd, "utf8"));
    exact(box, "v address iv tag ciphertext");
    requireCondition(box.v === 1 && box.address === getAddress(expected) && typeof box.iv === "string" &&
      /^[0-9a-f]{24}$/.test(box.iv) && typeof box.tag === "string" && /^[0-9a-f]{32}$/.test(box.tag) &&
      typeof box.ciphertext === "string" && /^[0-9a-f]{64}$/.test(box.ciphertext), "ACCOUNT_CHANGED");
    const decipher = createDecipheriv("aes-256-gcm", v.wrap, Buffer.from(box.iv, "hex"));
    decipher.setAAD(context(v, box.address));
    decipher.setAuthTag(Buffer.from(box.tag, "hex"));
    const key = decipher.update(Buffer.from(box.ciphertext, "hex"));
    try {
      requireCondition(!decipher.final().length && key.length === 32, "ACCOUNT_CHANGED");
      const account = privateKeyToAccount(toHex(key));
      requireCondition(account.address === box.address, "ACCOUNT_CHANGED");
      return account;
    } finally { key.fill(0); }
  } finally { closeSync(fd); }
}

export function walletIdentity(v: Vault, address: Address) {
  return { chainId: v.chainId ?? PILOT_CHAIN, anchor: v.anchor, role: v.role, address: open(v, address).address };
}

// Info: (20261228 - Luphia) 領款端只持有單獨的代付鑰。不能裝載部署卷或傳入任意交易目的地。
export async function signClaim(v: Vault, recipient: Address) {
  const { claimData, claimTransaction } = await import("./mining-transaction");
  const r = signedRelease(v.anchor);
  const m = r.pilot?.mining;
  requireCondition(v.role === "claim" && m && !m.claimed && Date.now() < m.until && isAddressEqual(m.sponsor, recipient), "CLAIM_REFUSED");
  return open(v, m.sponsor).signTransaction({ ...claimTransaction, data: claimData });
}

// Info: (20261228 - Luphia) 部署私鑰只在隔離簽署端使用。獨立核准端先對決議作證，未拿到治理簽章時也無法組出交易。
export async function signManagedOrder(v: Vault, input: unknown) {
  exact(input, "order authorization signatures");
  const r = signedRelease(v.anchor);
  requireCondition(!webDeployment() && v.role === "deploy" && r.pilot?.mining, "MANAGED_SIGNER_REQUIRED");
  const { built, b, d } = verifiedOrder(input.order as WorkOrder, r);
  const permit = certified<{ order: string; anchor: string; release: string; issued: number; expires: number }>("managed-sign", input.authorization,
    [preapprovedKey("WORKER"), ...station().custodians]);
  exact(permit, "order anchor release issued expires");
  requireCondition(permit.anchor === v.anchor && permit.release === d.release && permit.order === hashOf(input.order) &&
    permit.issued >= d.approved && permit.expires <= d.expires &&
    withinWindow(permit.issued, permit.expires, 300_000), "SIGNATURE_NOT_AUTHORIZED");
  return signSteps(v, built, b.completed.length, b.chainId, input.signatures as Record<string, Hex[]>, permit.expires);
}

async function signSteps(v: Vault, built: ReturnType<typeof verifiedOrder>["built"], offset: number,
  chainId: number, signatures: Record<string, Hex[]>, expires: number) {
  const txs = await unsignedBatch(built, offset, chainId, signatures);
  const account = open(v, built.plan.roles.deployer);
  const signed: Hex[] = [];
  for (const [i, tx] of txs.entries()) {
    requireCondition(Date.now() < expires, "SIGNATURE_EXPIRED");
    const raw = await account.signTransaction(tx);
    await verifyRaw(built, offset + i, chainId, raw);
    signed.push(raw);
  }
  return signed;
}

export const signedList = (plan: string, kind: string) => kind + "-" + plan + ".json";

// Info: (20261228 - Luphia) 先查限額、真實的兩次 WebAuthn 與已簽前綴，再打開治理封套。每份決議只消耗一次，原始交易只走程序管道。
export async function signWebOrder(v: Vault, order: WorkOrder, votes: Votes) {
  const r = signedRelease(v.anchor);
  const m = mandate(r);
  requireCondition(v.role === "deploy" && (v.chainId ?? PILOT_CHAIN) === m.plan.chainId, "WEB_VAULT");
  const { b, built } = verifiedOrder(order, r);
  gate(m, order);
  await verifyVotes(m, order, votes);
  gate(m, order);
  const id = hashOf(order);
  const expires = dispatchDeadline(order, r);
  const prefix = b.completed;
  const file = signedList(planPin(m.plan), b.plan.kind);
  const previous = readEntry<{ hashes: Hex[] }>(policyVault(), file);
  requireCondition(!prefix.length || (previous && prefix.every((h, i) => previous.hashes[i] === h)), "WEB_PREFIX");
  requireCondition(Date.now() < expires, "SIGNATURE_EXPIRED");
  // Info: (20261228 - Luphia) 以簽名挑戰包含的工單和提案識別碼防重放，不能靠改寫核准時間或 JSON 欄位順序重用證明。
  const once = hashOf([m.anchor, m.release, order.decision.candidate, order.decision.id]);
  writeEntry(policyVault(), "decision-" + once + ".json", { id, expires }, true);
  const authority = openCommission(v, r, m);
  const all = b.plan.kind === "wallet" ? await authority.governance() : {};
  const signatures: Record<string, Hex[]> = {};
  for (const { council } of built.steps.slice(prefix.length)) if (council) signatures[council.digest] = all[council.digest];
  const signed = await signSteps(v, built, prefix.length, b.chainId, signatures, expires);
  const hashes = await Promise.all(signed.map((raw, i) => verifyRaw(built, prefix.length + i, b.chainId, raw)));
  const list = { hashes: [...prefix, ...hashes] };
  if (previous === null) writeEntry(policyVault(), file, list, true);
  requireCondition(hashOf(previous ?? readEntry(policyVault(), file)) === hashOf(list), "WEB_SIGNATURE_CHANGED");
  gate(m, order);
  const authorization = authority.certify("dispatch", { order: id, anchor: r.anchor, release: m.release,
    issued: Date.now(), expires, hashes });
  requireCondition(Date.now() < expires, "SIGNATURE_EXPIRED");
  return { order, authorization, signed };
}

import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress, hexToBytes, isAddressEqual, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PILOT_CHAIN } from "@/lib/config";
import { signedRelease } from "./approval";
import { verifiedOrder, type WorkOrder } from "./deployment";
import { unsignedBatch, verifyRaw } from "./transactions";
import { certified, digestPattern, exact, hashOf, preapprovedKey, requireCondition, station, withinWindow } from "./trust";

export type Vault = { dir: string; anchor: string; role: "deploy" | "claim"; wrap: Buffer };
const location = (v: Vault) => join(v.dir, "account.sealed");
const context = (v: Vault, address: Address) =>
  Buffer.from(JSON.stringify(["CAFECA/BORG/account/1", v.anchor, PILOT_CHAIN, v.role, address]));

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
  return { chainId: PILOT_CHAIN, anchor: v.anchor, role: v.role, address: open(v, address).address };
}

// Info: (20261228 - Luphia) 領款端只持有單獨的代付鑰。不能裝載部署卷或傳入任意交易目的地。
export async function signClaim(v: Vault, recipient: Address) {
  const { claimData, claimTransaction } = await import("./mining-transaction");
  const r = signedRelease(v.anchor);
  const m = r.pilot?.mining;
  requireCondition(v.role === "claim" && m && Date.now() < m.until && isAddressEqual(m.sponsor, recipient), "CLAIM_REFUSED");
  return open(v, m.sponsor).signTransaction({ ...claimTransaction, data: claimData });
}

// Info: (20261228 - Luphia) 部署私鑰只在隔離簽署端使用。獨立核准端先對決議作證，未拿到治理簽章時也無法組出交易。
export async function signManagedOrder(v: Vault, input: unknown) {
  exact(input, "order authorization signatures");
  const r = signedRelease(v.anchor);
  requireCondition(v.role === "deploy" && r.pilot?.mining, "MANAGED_SIGNER_REQUIRED");
  const { built, b, d } = verifiedOrder(input.order as WorkOrder, r);
  const permit = certified<{ order: string; anchor: string; release: string; issued: number; expires: number }>("managed-sign", input.authorization,
    [preapprovedKey("WORKER"), ...station().custodians]);
  exact(permit, "order anchor release issued expires");
  requireCondition(permit.anchor === v.anchor && permit.release === d.release && permit.order === hashOf(input.order) &&
    permit.issued >= d.approved && permit.expires <= d.expires &&
    withinWindow(permit.issued, permit.expires, 300_000), "SIGNATURE_NOT_AUTHORIZED");
  const offset = b.completed.length;
  const txs = await unsignedBatch(built, offset, b.chainId, input.signatures as Record<string, Hex[]>);
  const account = open(v, r.pilot.wallet.roles.deployer);
  const signed: Hex[] = [];
  for (const [i, tx] of txs.entries()) {
    requireCondition(Date.now() < permit.expires, "SIGNATURE_EXPIRED");
    const raw = await account.signTransaction(tx);
    await verifyRaw(built, offset + i, b.chainId, raw);
    signed.push(raw);
  }
  return signed;
}

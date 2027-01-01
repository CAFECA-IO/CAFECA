import "server-only";
import { randomBytes } from "node:crypto";
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from "jose";
import { getAddress, parseAbi, type PublicClient } from "viem";
import { permitPurpose, type BorgCertificate, type BorgPackage, type BorgPermit, type PublicRequest } from "@/lib/borg-operations";
import { protocol } from "../activation/program";
import { canonicalKey, digestPattern, exact, hashOf, requireCondition as check, station } from "../activation/trust";
import type { Store } from "../store";
import { borgBinding, checkGrantKeys, grantPin, requirePermit } from "./authority";
import { provisionBorgKeys } from "./keys";
import { verifyPermit } from "./permit";
import { backendName } from "../keys";
import { productionMode } from "../mode";
import { HttpError } from "../session";

const algorithm = "ECDH-ES", encryption = "A256GCM", ttl = 30 * 60_000;
const slot = Symbol.for("CAFECA/borg/receivers/v1");
type Receiver = { privateKey: CryptoKey; expires: number };
const state = globalThis as typeof globalThis & { [slot]?: Map<string, Receiver> };
const receivers = state[slot] ??= new Map();
const issuerAbi = parseAbi(["function isIssuer(address) view returns (bool)"]);

export async function checkIssuer(client: PublicClient, p: BorgPermit, blockNumber: bigint) {
  if (p.agents) {
    check(p.issuer && await client.readContract({ address: protocol, abi: issuerAbi, functionName: "isIssuer",
      args: [p.issuer], blockNumber }), "BORG_ISSUER_UNKNOWN", 409);
  }
}

// Info: (20270102 - Luphia) 網站只匯出公鑰與既有地址。要求核對完整指紋，重啟或逾時即丟棄一次性收件鑰。
export async function newRequest(s: Store): Promise<PublicRequest> {
  check(backendName() === "local" && !productionMode(), "BORG_PILOT_KEYS_ONLY", 403);
  const binding = borgBinding(s);
  for (const [key, r] of receivers) if (r.expires <= Date.now()) receivers.delete(key);
  check(receivers.size < 16, "BORG_REQUEST_LIMIT", 429);
  const { publicKey, privateKey } = await generateKeyPair(algorithm, { crv: "X25519" });
  const { x } = await exportJWK(publicKey);
  canonicalKey(x);
  const refs = s.borgSettings?.keys;
  const request: PublicRequest = { v: 1, binding, previous: grantPin(s), custodians: station().custodians,
    key: x, expires: Date.now() + ttl, nonce: randomBytes(32).toString("hex"),
    payer: refs?.relayer?.address ? getAddress(refs.relayer.address) : null,
    issuer: refs?.issuer?.address ? getAddress(refs.issuer.address) : null };
  receivers.set(hashOf(request), { privateKey, expires: request.expires });
  return request;
}

function needsDelivery(request: PublicRequest, p: BorgPermit) {
  check((!request.payer || request.payer === p.payer) && (!p.issuer || !request.issuer || request.issuer === p.issuer),
    "BORG_KEY_CONFLICT", 409);
  return !request.payer || !!(p.issuer && !request.issuer);
}

export function validatePackage(s: Store, pkg: BorgPackage) {
  exact(pkg, "permit request encrypted");
  const { request, encrypted } = pkg;
  const receiver = receivers.get(hashOf(request));
  check(receiver && receiver.expires > Date.now(), "BORG_REQUEST_EXPIRED", 409);
  const p = verifyPermit(pkg.permit, station().custodians, borgBinding(s), grantPin(s));
  checkGrantKeys(s, p);
  check(request.previous === p.previous && hashOf(request.binding) === hashOf(p.binding) &&
    (needsDelivery(request, p) ? typeof encrypted === "string" && encrypted.length < 2048 &&
      /^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(encrypted) : encrypted === null), "BORG_PACKAGE_MISMATCH");
  return { receiver, p };
}

export type Material = { issuer: unknown; relayer: unknown };

// Info: (20270102 - Luphia) 這個函式只由站外工具使用。收件公鑰指紋要另行核對，避免把材料交給代換過的收件端。
export async function packBorgKeys(request: PublicRequest, fingerprint: string, permit: BorgCertificate,
  source: Material): Promise<BorgPackage> {
  check(request.v === 1 && digestPattern.test(fingerprint) && hashOf(request) === fingerprint &&
    request.expires > Date.now() && request.expires <= Date.now() + ttl && request.custodians.length === 2, "BORG_REQUEST_INVALID");
  canonicalKey(request.key);
  const p = verifyPermit(permit, request.custodians, request.binding, request.previous);
  exact(source, "issuer relayer");
  check((source.relayer !== null) === !request.payer && (source.issuer !== null) === !!(p.issuer && !request.issuer),
    "BORG_PACKAGE_MISMATCH");
  if (!needsDelivery(request, p)) return { request, permit, encrypted: null };
  const pub = await importJWK({ kty: "OKP", crv: "X25519", x: request.key }, algorithm);
  const bytes = Buffer.from(JSON.stringify(source));
  try {
    const encrypted = await new CompactEncrypt(bytes).setProtectedHeader({ alg: algorithm, enc: encryption,
      typ: permitPurpose, kid: hashOf([request, permit]) }).encrypt(pub);
    return { request, permit, encrypted };
  } finally { bytes.fill(0); }
}

export async function installPackage(s: Store, pkg: BorgPackage, by: string) {
  const { receiver, p } = validatePackage(s, pkg);
  const old = s.borgOperations;
  check(!old?.entries.some(row => row.status === "pending" || row.status === "review"), "BORG_PAYMENT_PENDING", 409);
  const { request, permit, encrypted } = pkg;
  receivers.delete(hashOf(request));
  try {
    const decrypted = encrypted && await compactDecrypt(encrypted, receiver.privateKey, {
      keyManagementAlgorithms: [algorithm], contentEncryptionAlgorithms: [encryption],
    });
    let source: Material = { issuer: null, relayer: null };
    if (decrypted) {
      const { plaintext, protectedHeader: header } = decrypted;
      try {
        exact(header, "alg enc typ kid epk");
        check(header.typ === permitPurpose && header.kid === hashOf([request, permit]), "BORG_PACKAGE_MISMATCH");
        source = JSON.parse(new TextDecoder().decode(plaintext));
        exact(source, "issuer relayer");
      } finally { plaintext.fill(0); }
    }
    const keys = provisionBorgKeys(s, p, source, by);
    check(receiver.expires > Date.now(), "BORG_REQUEST_EXPIRED");
    const priorityWei = String(BigInt(p.maxFeePerGasWei) < 10_000_000n ? 0n : 10_000_000n);
    s.borgOperations = {
      certificate: permit, keyPin: hashOf(keys), entries: old?.entries ?? [], index: old?.index, seen: old?.seen,
      settings: { intervalMinutes: 10, rules: [], maxFeePerGasWei: p.maxFeePerGasWei, priorityWei, dailyWei: p.maxDailyWei },
    };
    requirePermit(s, "admin");
  } catch {
    throw new HttpError(422, "BORG_PACKAGE_MISMATCH");
  }
}

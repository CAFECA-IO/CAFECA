import { ProofError, dec, enc, ensure, random, text, utf8 } from "./profile";

type Access = { mode: "passphrase"; salt: string } | { mode: "prf"; salt: string; id: string };
type Purpose = "holder" | "issuer";
export type Unlock = { mode: "prf" } | { mode: "passphrase"; password: string };
export type Locked = { access: Access; binding: CryptoKey; nonce: string; ciphertext: string };
type Lock = Pick<Locked, "access" | "binding"> & { key: CryptoKey; purpose: Purpose };
const aes = { name: "AES-GCM", length: 256 };

function getOutput(c: PublicKeyCredential) {
  const result = c.getClientExtensionResults().prf?.results?.first;
  if (!result) return;
  const bytes = ArrayBuffer.isView(result)
    ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
    : new Uint8Array(result);
  ensure(bytes.length === 32, "unlock");
  return new Uint8Array(bytes);
}

// Info: (20261229 - Luphia) 此密鑰只用於本機加密，不使用站台帳號與既有 Passkey。裝置不支援 PRF 時須由使用者另選保護方式。
async function evaluate(salt: string, purpose: Purpose, id?: string) {
  const extensions = { prf: { eval: { first: dec(salt) } } };
  if (!id) {
    const label = (purpose === "holder" ? "離線證明" : "離線簽發") + " · " + salt.slice(0, 6);
    const created = await navigator.credentials.create({ publicKey: {
      rp: { name: "CAFECA 離線工具" }, user: { id: random(), name: label, displayName: label },
      challenge: random(), pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      extensions, attestation: "none", timeout: 60000,
    } });
    ensure(created instanceof PublicKeyCredential, "unlock");
    const bytes = getOutput(created);
    if (bytes) return { id: created.id, bytes };
    ensure(created.getClientExtensionResults().prf?.enabled, "unlock");
    id = created.id;
  }
  const response = await navigator.credentials.get({ publicKey: {
    challenge: random(), userVerification: "required", extensions, timeout: 60000,
    allowCredentials: [{ type: "public-key", id: dec(id, 2048), transports: ["internal"] }],
  } });
  ensure(response instanceof PublicKeyCredential && response.id === id, "unlock");
  const bytes = getOutput(response);
  ensure(bytes, "unlock");
  return { id, bytes };
}

async function openLock(purpose: Purpose, unlock: Unlock, existing?: Locked): Promise<Lock> {
  const salt = existing?.access.salt ?? enc(random());
  ensure(!existing || unlock.mode === existing.access.mode, "unlock");
  let access: Access, key: CryptoKey;
  if (unlock.mode === "prf") {
    const { id, bytes } = await evaluate(salt, purpose, existing?.access.mode === "prf" ? existing.access.id : undefined);
    access = { mode: "prf", id, salt };
    const material = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
    bytes.fill(0);
    key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: dec(salt),
      info: utf8("cafeca-proof-1/" + purpose) }, material, aes, false, ["encrypt", "decrypt"]);
  } else {
    const password = unlock.password.normalize("NFC");
    ensure(password.trim().length >= 16 && password.length <= 256, "unlock");
    access = { mode: "passphrase", salt };
    const bytes = utf8(password);
    const material = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveKey"]);
    bytes.fill(0);
    key = await crypto.subtle.deriveKey({
      name: "PBKDF2", hash: "SHA-256", salt: dec(salt), iterations: 600_000,
    }, material, aes, false, ["encrypt", "decrypt"]);
  }
  const binding = existing?.binding ?? await crypto.subtle.generateKey(aes, false, ["encrypt", "decrypt"]);
  return { purpose, access, key, binding };
}

function parameters(lock: Lock, nonce: Uint8Array<ArrayBuffer>) {
  return { name: aes.name, iv: nonce, additionalData: utf8(JSON.stringify(["cafeca-proof-1", lock.purpose, lock.access])) };
}

export async function protect(lock: Lock, content: unknown): Promise<Locked> {
  const plain = utf8(JSON.stringify(content));
  try {
    ensure(plain.byteLength < 2_900_000, "storage");
    const inner = random(12), outer = random(12);
    const data = await crypto.subtle.encrypt(parameters(lock, inner), lock.key, plain);
    const packet = new Uint8Array(data.byteLength + 12);
    packet.set(inner);
    packet.set(new Uint8Array(data), 12);
    const ciphertext = await crypto.subtle.encrypt(parameters(lock, outer), lock.binding, packet);
    return { access: lock.access, binding: lock.binding, nonce: enc(outer), ciphertext: enc(new Uint8Array(ciphertext)) };
  } finally {
    plain.fill(0);
  }
}

export async function unlockLocal<T>(purpose: Purpose, unlock: Unlock, existing?: Locked) {
  try {
    const lock = await openLock(purpose, unlock, existing);
    if (!existing) return { lock, data: undefined };
    const packet = new Uint8Array(await crypto.subtle.decrypt(parameters(lock, dec(existing.nonce)),
      lock.binding, dec(existing.ciphertext, 4_000_000)));
    const bytes = new Uint8Array(await crypto.subtle.decrypt(parameters(lock, packet.slice(0, 12)), lock.key, packet.subarray(12)));
    try {
      return { lock, data: JSON.parse(text(bytes)) as T };
    } finally {
      bytes.fill(0);
    }
  } catch {
    throw new ProofError("unlock");
  }
}

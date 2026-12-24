import "server-only";
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { canonical, type Receipt, type Packet } from "@/lib/document";
import { insist } from "./authorization";
import { publicKeyId, verifyPacket } from "./document-evidence";
import type { DocumentCase, DocumentRecord } from "./documents";
import type { Store } from "./store";

export function storageKey(raw = process.env.CAFECA_DOCUMENT_STORAGE_KEY ?? "") {
  const key = Buffer.from(raw, "base64url");
  insist(key.length === 32 && !key.equals(Buffer.alloc(32)) && key.toString("base64url") === raw, "文件保管金鑰未就緒", 503);
  return key;
}

function signer() {
  try {
    const key = createPrivateKey({ key: Buffer.from(process.env.CAFECA_DOCUMENT_SIGNING_KEY ?? "", "base64url"),
      format: "der", type: "pkcs8" });
    if (key.asymmetricKeyType === "ed25519") return key;
  } catch {
    // Info: (20261224 - Luphia) 不回傳底層的金鑰解析資訊。
  }
  throw new Error("文件簽發金鑰未就緒");
}

export function documentsAvailable() {
  try { storageKey(); signer(); return true; } catch { return false; }
}

export function certify(r: Receipt): Packet {
  const key = signer(), pub = createPublicKey(key);
  const seal = { kid: publicKeyId(pub), signature: sign(null, Buffer.from(canonical(r)), key).toString("base64url") };
  const packet = { receipt: r, seal };
  insist(verifyPacket(packet, pub, r.site), "文件查驗失敗，未完成簽署", 409);
  return packet;
}

function aad(id: string, audience: string[]) {
  return Buffer.from(canonical(["CAFECA file v1", id, audience]));
}

export function saveDocument(s: Store, doc: DocumentCase, key: Buffer = storageKey()) {
  const id = doc.manifest.id;
  const audience = [doc.manifest.author];
  if (doc.signatures.length) {
    if (doc.manifest.company) audience.push(doc.manifest.company.representative);
    if (!doc.manifest.company || doc.signatures.length >= 2) audience.push(doc.manifest.counterparty);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(id, audience));
  const body = Buffer.concat([iv, cipher.update(canonical(doc), "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  (s.documents ??= {})[id] = { audience, body };
}

export function openDocument(id: string, record: DocumentRecord, key: Buffer = storageKey()): DocumentCase {
  try {
    const raw = Buffer.from(record.body, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    cipher.setAAD(aad(id, record.audience));
    cipher.setAuthTag(raw.subarray(-16));
    const doc = JSON.parse(Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString("utf8"));
    if (doc.manifest.id === id) return doc;
  } catch {
    // Info: (20261224 - Luphia) 失敗時不回傳文件內容或密鑰資訊。
  }
  insist(false, "文件無法解封，請聯絡管理者", 503);
}

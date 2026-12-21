import "server-only";
import { hkdfSync } from "node:crypto";
import {
  CompactEncrypt,
  compactDecrypt,
  exportPKCS8,
  exportSPKI,
  generateKeyPair,
  importPKCS8,
  importSPKI,
} from "jose";
import { check, origin, pairTag, production, project, sha, type Pair, type Side } from "./model";
import { message } from "./transport";

export type Descriptor = Pick<Pair, "operator" | "expires" | "id"> & { binding: string };
export function descriptor(p: Pair): Descriptor {
  return { id: p.id, expires: p.expires, operator: p.operator, binding: pairTag(p) };
}

// Info: (20261221 - Luphia) 平台變數只存這個公開指紋。知道指紋的人仍須持有維運私鑰及同一份配對。
export function fingerprint(d: Descriptor) {
  return sha(JSON.stringify(["rehearsal-v1", origin, project, production, d.id, d.expires, d.operator, d.binding]));
}

export type Scope = { pin: string; side: Side };
function localKey(scope: Scope, use: string, session: string | undefined) {
  check(session && session.length >= 24, "CONTROL_KEY_REQUIRED", 503);
  const kid = sha(JSON.stringify(["cafeca/rehearsal/1", project, origin, production, scope.side, scope.pin, use]));
  return { kid, key: new Uint8Array(hkdfSync("sha256", session, scope.pin, kid, 32)) };
}
export async function protect(scope: Scope, use: string, text: string, session: string | undefined) {
  const { kid, key } = localKey(scope, use, session);
  return new CompactEncrypt(Buffer.from(text)).setProtectedHeader({ alg: "dir", enc: "A256GCM", kid }).encrypt(key);
}
export async function reveal(scope: Scope, use: string, box: string, session: string | undefined) {
  const { kid, key } = localKey(scope, use, session);
  try {
    const result = await compactDecrypt(box, key, {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    check(result.protectedHeader.kid === kid, "INVALID_PACKAGE");
    return Buffer.from(result.plaintext).toString("utf8");
  } catch {
    check(false, "INVALID_PACKAGE", 403);
  }
}

// Info: (20261221 - Luphia) 每次傳輸產生新收件公鑰。私鑰只存在限時加密票證內，綁定站點、用途和作業，無須在卷上保存收件私鑰。
export async function recipient(scope: Scope, use: string, session: string | undefined) {
  const { publicKey, privateKey } = await generateKeyPair("ECDH-ES", { crv: "P-256", extractable: true });
  const text = JSON.stringify({ expires: Date.now() + 90_000, key: await exportPKCS8(privateKey) });
  const ticket = await protect(scope, "recipient/" + use, text, session);
  return { ticket, publicKey: await exportSPKI(publicKey) };
}

export async function deliver(to: Record<string, unknown>, text: string) {
  const { ticket, publicKey } = to;
  check(typeof ticket === "string" && typeof publicKey === "string", "INVALID_RECIPIENT");
  const key = await importSPKI(publicKey, "ECDH-ES");
  check(key.algorithm.name === "ECDH" && (key.algorithm as EcKeyAlgorithm).namedCurve === "P-256", "INVALID_RECIPIENT");
  const box = await new CompactEncrypt(Buffer.from(text))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM", kid: sha(ticket) })
    .encrypt(key);
  return { ticket, box };
}

export async function receiveSecret(
  scope: Scope,
  use: string,
  payload: Record<string, unknown>,
  session: string | undefined,
) {
  const { ticket, box } = payload;
  check(
    typeof ticket === "string" && typeof box === "string" && ticket.length <= 2048 && box.length <= 24576,
    "INVALID_PACKAGE",
  );
  const wrapped = message(await reveal(scope, "recipient/" + use, ticket, session));
  check(typeof wrapped.key === "string" && Number(wrapped.expires) > Date.now(), "RECIPIENT_EXPIRED", 403);
  try {
    const result = await compactDecrypt(box, await importPKCS8(wrapped.key, "ECDH-ES"), {
      keyManagementAlgorithms: ["ECDH-ES"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    check(result.protectedHeader.kid === sha(ticket), "INVALID_PACKAGE");
    return Buffer.from(result.plaintext).toString("utf8");
  } catch {
    check(false, "INVALID_PACKAGE", 403);
  }
}

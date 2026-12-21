import "server-only";
import { createPublicKey, verify } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import { check, derive, equal, mac, origin, production, sha, ticket, validId, type Pair, type Side } from "./model";

export async function seal(p: Pair, purpose: string, bytes: Uint8Array) {
  return new CompactEncrypt(bytes)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: p.id })
    .encrypt(derive(p, purpose));
}
export async function unseal(p: Pair, purpose: string, text: string, limit = 4 * 1024 ** 2) {
  check(text.length <= limit * 2 + 512, "SIZE_LIMIT", 413);
  try {
    const r = await compactDecrypt(text, derive(p, purpose), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    check(r.protectedHeader.kid === p.id && r.plaintext.byteLength <= limit, "INVALID_PACKAGE");
    return Buffer.from(r.plaintext);
  } catch {
    check(false, "INVALID_PACKAGE", 422);
  }
}

export async function bounded(stream: ReadableStream<Uint8Array> | null, limit: number) {
  check(stream, "EMPTY_MESSAGE", 400);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        check(false, "SIZE_LIMIT", 413);
      }
      parts.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts).toString("utf8");
}
export function message(text: string) {
  try {
    const obj = JSON.parse(text);
    check(obj && typeof obj === "object" && !Array.isArray(obj), "INVALID_MESSAGE", 400);
    return obj as Record<string, unknown>;
  } catch {
    check(false, "INVALID_MESSAGE", 400);
  }
}

export type Envelope = {
  id: string;
  side: Side;
  action: string;
  at: number;
  request: string;
  revision: number;
  payload: string;
};
export function envelope(
  p: Pick<Pair, "id" | "side">,
  action: string,
  revision: number,
  payload = "",
  at = Date.now(),
): Envelope {
  return { id: p.id, side: p.side, action, at, request: ticket(), revision, payload };
}
export function signed(p: Pair, request: Envelope) {
  const data = JSON.stringify(request);
  return { data, auth: mac(derive(p, "peer/" + request.side), data) };
}

type Operator = Pick<Pair, "id" | "side" | "expires" | "operator">;
export function authenticate(p: Operator, obj: Record<string, unknown>, operator: true, now?: number): Envelope;
export function authenticate(p: Pair, obj: Record<string, unknown>, operator: boolean, now?: number): Envelope;
export function authenticate(
  p: Pair | Operator,
  obj: Record<string, unknown>,
  operator: boolean,
  now = Date.now(),
): Envelope {
  const { data, auth } = obj;
  check(
    typeof data === "string" && typeof auth === "string" && data.length <= 32_768 && auth.length <= 128,
    "UNAUTHENTICATED",
    403,
  );
  if (operator) {
    const publicKey = createPublicKey({ key: Buffer.from(p.operator, "base64url"), format: "der", type: "spki" });
    check(
      publicKey.asymmetricKeyType === "ed25519" &&
        verify(null, Buffer.from(data), publicKey, Buffer.from(auth, "base64url")),
      "UNAUTHENTICATED",
      403,
    );
  } else check("key" in p && equal(auth, mac(derive(p, "peer/" + p.side), data)), "UNAUTHENTICATED", 403);
  const request = message(data) as unknown as Envelope;
  check(
    request.id === p.id &&
      request.side === p.side &&
      validId(request.request) &&
      p.expires > now &&
      Number.isSafeInteger(request.at) &&
      Math.abs(request.at - now) <= 60_000 &&
      Number.isSafeInteger(request.revision) &&
      typeof request.action === "string" &&
      typeof request.payload === "string",
    "INVALID_ENVELOPE",
    403,
  );
  return request;
}

// Info: (20261221 - Luphia) 固定兩個站的 HTTPS 入口。不跟隨重新導向、不轉發瀏覽器 cookie。回應綁定單次請求，避免重用舊的寫入權證明。
export async function peer(
  p: Pair,
  action: string,
  payload = "",
  revision = 0,
  limit = 32_768,
  request: typeof fetch = fetch,
) {
  const dest = p.side === "target" ? "source" : "target";
  const host = dest === "source" ? origin : production;
  const req = envelope({ id: p.id, side: dest }, action, revision, payload);
  const body = signed(p, req);
  const result = await request(host + "/api/migration/peer", {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!result.ok) {
    const code = await bounded(result.body, 512).catch(() => "");
    check(false, /^[A-Z_]{2,50}$/.test(code) ? code : "PEER_UNAVAILABLE", 503);
  }
  const encrypted = await bounded(result.body, limit * 2 + 512);
  return (await unseal(p, "response/" + sha(body.data), encrypted, limit)).toString("utf8");
}

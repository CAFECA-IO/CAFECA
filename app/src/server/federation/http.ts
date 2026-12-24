import "server-only";
import { HttpError } from "../http-error";
import { ensure, issuer } from "./vault";

export const headers = { "cache-control": "no-store", pragma: "no-cache", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

export async function response(fn: () => Promise<unknown>, status = 200) {
  try {
    return Response.json(await fn(), { status, headers });
  } catch (e) {
    const safe = e instanceof HttpError && /^[a-z_]{2,48}$/.test(e.message);
    const code = e instanceof HttpError ? e.status : 503;
    const error = safe ? e.message : code < 500 ? "invalid_request" : "temporarily_unavailable";
    return Response.json({ error }, { status: code, headers: {
      ...headers, ...(error === "invalid_client" && { "www-authenticate": 'Basic realm="CAFECA"' }),
    } });
  }
}

export async function browserBody(req: Request) {
  ensure(req.headers.get("origin") === issuer() && (!req.headers.has("sec-fetch-site") ||
    req.headers.get("sec-fetch-site") === "same-origin"), "invalid_origin", 403);
  ensure(req.headers.get("content-type")?.split(";")[0] === "application/json", "invalid_request", 415);
  const raw = await bounded(req.body, 16_384);
  try {
    const o = JSON.parse(raw);
    ensure(o && typeof o === "object" && !Array.isArray(o));
    return o;
  } catch {
    ensure(false);
  }
}

export async function backendBody(req: Request) {
  ensure(!req.headers.has("origin") && !req.headers.has("cookie") && !new URL(req.url).search, "invalid_client", 401);
  ensure(req.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded", "invalid_request", 415);
  const header = req.headers.get("authorization") ?? "";
  ensure(/^Basic [A-Za-z0-9+/=]{1,192}$/.test(header), "invalid_client", 401);
  const credentials = Buffer.from(header.slice(6), "base64").toString("utf8").match(/^(cl_[\w-]{43}):([\w-]{43})$/);
  ensure(credentials, "invalid_client", 401);
  const p = new URLSearchParams(await bounded(req.body, 4096));
  return { auth: { id: credentials[1], secret: credentials[2] }, p };
}

export async function bounded(stream: ReadableStream<Uint8Array> | null, limit: number) {
  ensure(stream, "invalid_request", 400);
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
        ensure(false, "size_limit", 413);
      }
      parts.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts).toString("utf8");
}

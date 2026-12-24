import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { clientIp } from "@/server/ratelimit";
import { handle, HttpError, requireActor, secureCookies } from "@/server/session";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { read, update } from "@/server/store";
import type { Proof } from "@/lib/authorization";
import {
  cancelEnrollment, enrollmentStatus, inspectEnrollment, lifetime, requestEnrollment, verifyEnrollment,
} from "@/server/passkey-auth/enrollment";

const perIp = new Map<string, { day: number; n: number }>();
const cookie = "cafeca_link_device";
const headers = { "cache-control": "no-store" };

// Info: (20261224 - Luphia) QR 只傳遞配對識別及公開資訊。只有最初申請的瀏覽器可以完成新憑證驗證及取得結果。
export const POST = handle(async (req: Request) => {
  const b = await actionBody(req, 16384);
  const origin = actionOrigin(req);
  if (b.action === "inspect") {
    insist(typeof b.id === "string", "缺少配對編號");
    const actor = await requireActor();
    const { fields } = inspectEnrollment(await read(), actor, origin, b.id);
    return Response.json(fields, { headers });
  }
  const jar = await cookies();
  const token = jar.get(cookie)?.value;
  if (b.action === "verify" || b.action === "cancel") {
    const id = b.id;
    insist(typeof id === "string", "缺少配對編號");
    await update(s => b.action === "cancel" ? cancelEnrollment(s, id, token)
      : verifyEnrollment(s, origin, id, token, b.sig as Proof["sig"]));
    return Response.json({ ok: true }, { headers });
  }
  insist(b.action === "request", "未知配對操作");
  const ip = clientIp(req);
  const day = Math.floor(Date.now() / 86_400_000);
  const c = perIp.get(ip);
  const n = c && c.day === day ? c.n + 1 : 1;
  if (n > 50) throw new HttpError(429, "配對請求過於頻繁，請稍後再試");
  perIp.set(ip, { day, n });
  const next = randomBytes(32).toString("base64url");
  const session = await update(s => {
    const prior = token && createHash("sha256").update(token).digest("hex");
    if (prior) for (const [id, p] of Object.entries(s.pairings)) if (!p.address && p.pollHash === prior) delete s.pairings[id];
    return requestEnrollment(s, origin, b, next);
  });
  jar.set(cookie, next, { httpOnly: true, secure: secureCookies(), sameSite: "strict", path: "/api/link", maxAge: lifetime });
  return Response.json(session, { headers });
});

export const GET = handle(async (req: Request) => {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  return Response.json(enrollmentStatus(await read(), id, (await cookies()).get(cookie)?.value), { headers });
});

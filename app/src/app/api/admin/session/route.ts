import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { cookies } from "next/headers";
import { beginEnrollment, checkRegistration, finishEnrollment, retryConfirmation, throttle } from "@/server/activation/enrollment";
import { newProof, siteOrigin, takeProof, type Assertion } from "@/server/activation/passkey";
import { actionBody } from "@/server/authorization";
import { currentStaff, publicStaff, staffLogin, staffLogout, staffStatus, startStaffSession } from "@/server/kyc-review";
import { clientIp } from "@/server/ratelimit";
import { handle, HttpError } from "@/server/session";

const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "private, no-store" } });
const pending = "cafeca_staff_pending";

export const GET = handle(async () => {
  const st = await currentStaff();
  return json({ staff: st ? publicStaff(st) : null, ...(await staffStatus()) });
});

// Info: (20261225 - Luphia) 原碼只經過首次預檢。註冊與試登入每步換發瀏覽器綁定值，重送舊步驟會被拒絕。
export const POST = handle(async (req: Request) => {
  const origin = siteOrigin(req);
  const b = await actionBody(req, 65_536);
  const jar = await cookies();
  const nonce = jar.get(pending)?.value ?? "";
  const rotate = (item: { nonce: string; publicOptions: { expiresAt: number; challenge: string } }) => {
    jar.set(pending, item.nonce, { httpOnly: true, sameSite: "strict", secure: origin.startsWith("https:"),
      path: "/api/admin/session", maxAge: Math.min(300, Math.ceil((item.publicOptions.expiresAt - Date.now()) / 1000)) });
    return json(item.publicOptions);
  };
  throttle(clientIp(req), b.action === "begin-first" || b.action === "begin-invite" ? "enroll" : "login");
  switch (b.action) {
    case "begin-first":
    case "begin-invite":
      return rotate(await beginEnrollment(b.action === "begin-first" ? "first" : "invite", b.token as string, origin, b.name as string));
    case "register":
      return rotate(await checkRegistration(nonce, origin, b.registration as RegistrationResponseJSON));
    case "retry":
      return rotate(retryConfirmation(nonce, origin));
    case "challenge": {
      const p = newProof(origin, "login");
      return rotate({ nonce: p.nonce, publicOptions: { challenge: p.challenge, expiresAt: Date.now() + 300_000 } });
    }
    case "login":
    case "confirm": {
      jar.set(pending, "", { path: "/api/admin/session", maxAge: 0 });
      const proof = b as Assertion;
      const staff = b.action === "login"
        ? await staffLogin(origin, takeProof(nonce, origin, "login"), proof)
        : await startStaffSession(await finishEnrollment(nonce, origin, proof), origin, proof.credentialId);
      return json({ staff });
    }
    case "logout":
      await staffLogout();
      jar.set(pending, "", { path: "/api/admin/session", maxAge: 0 });
      return json({ ok: true });
    default:
      throw new HttpError(400, "不支援這項操作");
  }
});

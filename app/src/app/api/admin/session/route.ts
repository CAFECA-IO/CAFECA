import { bootstrapAdmin, checkBootstrap, currentStaff, loginChallenge, publicStaff, staffLogin, staffLogout, staffStatus, type PasskeyReg } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20260929 - Luphia)
 * 管理後台登入（Passkey）
 * GET → 目前登入的人員與首次設定狀態，只有可建立第一位管理員時 bootstrap = true
 * POST { action: "challenge" } → 登入挑戰
 * POST { action: "login", credentialId, authenticatorData, clientDataJSON, signature } → 驗證並登入
 * POST { action: "check-bootstrap", token } → 建立裝置金鑰前先核對註冊碼
 * POST { action: "bootstrap", token, name, passkey } → 再次驗證註冊碼並建立第一位管理員
 * POST { action: "logout" }
 */
const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "private, no-store" } });

export const GET = handle(async () => {
  const st = await currentStaff();
  return json({ staff: st ? publicStaff(st) : null, ...(await staffStatus()) });
});

export const POST = handle(async (req: Request) => {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw new HttpError(415, "只接受 JSON");
  const origin = req.headers.get("origin");
  const site = process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  if (req.headers.get("sec-fetch-site") === "cross-site" || (site && origin && origin !== site)) throw new HttpError(403, "請從本站管理後台操作");
  const b = (await req.json().catch(() => ({}))) as { action?: string; token?: string; name?: string; passkey?: PasskeyReg; credentialId?: string; authenticatorData?: string; clientDataJSON?: string; signature?: string };
  if (!b || typeof b !== "object") throw new HttpError(400, "缺少操作內容");
  if (b.action === "challenge") return json(await loginChallenge());
  if (b.action === "login") return json({ staff: await staffLogin(req, b) });
  if (b.action === "bootstrap" || b.action === "check-bootstrap") {
    if (typeof b.token !== "string" || !b.token.trim() || b.token.length > 1024) throw new HttpError(400, "請填寫註冊碼");
    if (b.action === "check-bootstrap") return json(await checkBootstrap(b.token));
    if (typeof b.name !== "string") throw new HttpError(400, "請填寫姓名");
    return json({ staff: await bootstrapAdmin(b.token, b.name, b.passkey as PasskeyReg) });
  }
  if (b.action === "logout") {
    await staffLogout();
    return json({ ok: true });
  }
  throw new HttpError(400, "action 錯誤");
});

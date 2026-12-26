import { randomBytes } from "node:crypto";
import { exerciseInstitution, type Runner } from "../../sdk/acceptance";
import type { Institution } from "../../sdk/cafeca-private";

const cookie = "__Host-cafecaPilot";
const token = () => randomBytes(32).toString("base64url");
type Sample = Awaited<ReturnType<typeof exerciseInstitution>>;
type Step = { url: string; state: string; until: number; complete: (value: string) => void; sent?: boolean };
const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "content-type": "text/html; charset=utf-8" };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("PILOT_SESSION_INVALID");
}

// Info: (20261226 - Luphia) 每家機構在自己的 HTTPS 反向代理後運行一次，限定測試人員。只在記憶體保留一個瀏覽器與一次回呼。
export function pilotSite(c: Institution, run: string, save: (result: Sample) => void) {
  const origin = new URL(c.redirect).origin;
  check(/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.caloud\.tw$/.test(c.issuer) && origin !== c.issuer &&
    /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(origin) && origin + "/callback" === c.redirect &&
    /^cl_[\w-]{43}$/.test(c.clientId) && /^[\w-]{43}$/.test(c.secret) && /^[\w-]{43}$/.test(run));
  let sid = "", csrf = "", phase = "start", message = "準備驗收專用 Passkey A、B、C。只申請 openid。";
  let until = 0, step: Step | undefined;
  let ready: () => void;
  const next = () => new Promise<void>(resolve => { ready = resolve; });
  const authorize: Runner["authorize"] = async (url, label, allow, attempt) => {
    check(phase === "waiting" && new URL(url).origin === c.issuer && attempt.scope === "openid" && !step);
    const reply = new Promise<string>(complete => {
      step = { url, complete, state: attempt.state, until: Math.min(attempt.expires, Date.now() + 240_000) };
    });
    message = allow ? "請選擇驗收身分 " + label + " 並同意登入。" : "最後一步，請在 CAFECA 取消登入。";
    phase = "prepared";
    ready();
    return reply;
  };
  function rotate(location: string) {
    sid = token();
    csrf = token();
    until = Date.now() + 300_000;
    return new Response(null, { status: 303, headers: { ...headers, location,
      "set-cookie": cookie + "=" + sid + "; Secure; HttpOnly; SameSite=Lax; Max-Age=300; Path=/" } });
  }
  const invalid = () => new Response("驗收連線已失效，請聯絡測試人員。", { status: 403, headers });
  return async (req: Request) => {
    const u = new URL(req.url);
    const values = (req.headers.get("cookie") ?? "").split(/;\s*/).filter(k => k.startsWith(cookie + "="));
    const own = sid && values.length === 1 && values[0] === cookie + "=" + sid && until > Date.now();
    try {
      check(u.origin === origin && !u.username && !u.password && !u.hash);
      if (req.method === "GET" && u.pathname === "/callback") {
        check(own && phase === "sent" && step?.sent && step.until > Date.now() && u.searchParams.size === 3 &&
          u.searchParams.get("state") === step.state && u.searchParams.get("iss") === c.issuer);
        const completed = step;
        phase = "waiting";
        step = undefined;
        const moved = next();
        completed.complete(u.href);
        await moved;
        return rotate("/");
      }
      check(phase !== "waiting");
      if (req.method === "GET" && u.href === origin + "/") {
        if (phase === "start" && (!sid || until <= Date.now())) return rotate("/");
        check(own && phase !== "sent");
        const action = phase === "start" || phase === "prepared" ?
          '<form method="post" action="/next"><input type="hidden" name="csrf" value="' + csrf +
          '"><button>前往 CAFECA</button></form>' : "";
        return new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<title>CAFECA 機構驗收</title><main><h1>CAFECA 機構驗收</h1><p>' + message + "</p>" + action + "</main></html>",
        { headers: { ...headers, "referrer-policy": "same-origin" } });
      }
      check(own && req.method === "POST" && u.href === origin + "/next" && req.headers.get("origin") === origin &&
        (req.headers.get("sec-fetch-site") ?? "same-origin") === "same-origin" &&
        req.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded" &&
        Number(req.headers.get("content-length") ?? "0") <= 128);
      const data = await req.text();
      check(data === "csrf=" + csrf && until > Date.now() && (phase === "start" || phase === "prepared"));
      csrf = "";
      if (phase === "start") {
        phase = "waiting";
        const moved = next();
        exerciseInstitution({ institution: c, authorize }, "openid", run).then(sample => {
          save(sample);
          message = "驗收已完成，請由機構後端交付本輪比對摘要。";
          phase = "done";
        }).catch(() => {
          message = "驗收未通過，請由機構人員重新啟動本輪測試。";
          phase = "failed";
        }).finally(() => ready());
        await moved;
        return rotate("/");
      }
      check(step && !step.sent && step.until > Date.now());
      phase = "sent";
      step.sent = true;
      return rotate(step.url);
    } catch {
      if (u.pathname === "/callback") return new Response(null, { status: 303, headers: { ...headers, location: "/invalid" } });
      return invalid();
    }
  };
}

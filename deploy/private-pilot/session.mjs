import { createHash } from "node:crypto";
import { privateStore, unlock, token, opaque, requireOk } from "./vault.mjs";
import { page, privacy } from "./view.mjs";

const cookie = "__Host-cafecaRP";
const sessionMs = 15 * 60_000;
const exact = (o, names) => o && typeof o === "object" && !Array.isArray(o) &&
  Object.keys(o).length === names.length && names.every(n => Object.hasOwn(o, n));
const clientValid = c => exact(c, ["clientId", "secret"]) && /^cl_[\w-]{43}$/.test(c.clientId) && opaque(c.secret);
const plain = (status, text) => new Response(text, {
  status, headers: { ...privacy, "content-type": "text/plain; charset=utf-8" },
});
const back = (location = "/", headers = {}) => new Response(null, {
  status: 303, headers: { ...privacy, location, ...headers },
});
const denied = () => new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>回到機構驗收</title>' +
  '<main><h1>這個步驟已失效</h1><a href="/">回本站首頁確認進度</a></main></html>',
  { status: 403, headers: { ...privacy, "content-type": "text/html; charset=utf-8" } });
const expired = () => plain(410, "本次試辦已結束。");
const bad = () => plain(503, "暫時無法安全讀取設定，請聯絡驗收人員。");
const header = id => cookie + "=" + id + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + (id ? sessionMs / 1000 : 0);
const expected = (obj, names) => names.length === obj.size && names.every(k => obj.getAll(k).length === 1);
const authorized = (req, id) => {
  const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/).filter(k => k.startsWith(cookie + "="));
  return cookies.length === 1 && cookies[0] === cookie + "=" + id;
};

// Info: (20261229 - Luphia) 只匯出與本輪、簽發站及回呼綁定的摘要。未知欄位不能混入可下載的交付檔。
function packetValid(p, s, policy) {
  const source = createHash("sha256").update(JSON.stringify(["cafeca/private-pilot/1", s.run, "source",
    [policy.issuer, s.client.clientId, "https://" + policy.host + "/callback"]])).digest("hex");
  return exact(p, ["version", "run", "scope", "source", "kid", "tags"]) && p.version === "private-a/2" &&
    p.run === s.run && p.scope === "openid" && p.source === source && opaque(p.kid) &&
    Array.isArray(p.tags) && p.tags.length === 4 && p.tags.every(t => exact(t, ["sub"]) && opaque(t.sub)) &&
    p.tags[0].sub === p.tags[3].sub && new Set(p.tags.map(t => t.sub)).size === 3;
}

function callbackValid(u, state, allow, issuer) {
  const fields = u.searchParams;
  return expected(fields, ["state", "iss", allow ? "code" : "error"]) &&
    fields.get("state") === state && fields.get("iss") === issuer &&
    (allow ? opaque(fields.get("code")) : fields.get("error") === "access_denied");
}

function formData(req, origin) {
  requireOk(req.headers.get("origin") === origin &&
    [null, "same-origin"].includes(req.headers.get("sec-fetch-site")) &&
    req.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded" &&
    !req.headers.has("content-encoding") && Number(req.headers.get("content-length") ?? "0") <= 512);
  return req.text().then(body => {
    requireOk(Buffer.byteLength(body) <= 512);
    return new URLSearchParams(body);
  });
}

function waitForStep(s) {
  s.busy = true;
  return new Promise(resolve => { s.resume = () => { s.busy = false; resolve(); }; });
}

// Info: (20261229 - Luphia) 一站僅供一位指定測試人員操作。登入狀態、授權請求與 PKCE 只在當前程序存活。
export function portal(policy, folder, exercise, now = Date.now) {
  const store = privateStore(folder, policy);
  const origin = "https://" + policy.host;
  const redirect = origin + "/callback";
  const failures = [];
  let session = null;
  const live = s => s && s === session && s.until > now() && policy.expires > now();
  function end() {
    const s = session;
    session = null;
    if (s) {
      s.key.fill(0);
      s.step?.abort();
      s.resume?.();
      s.client = s.step = null;
    }
  }
  function sweep() {
    if (!live(session)) end();
    else if (session.step && session.step.until <= now()) session.step.abort();
  }
  function rotate(s, to = "/") {
    requireOk(live(s));
    s.sid = token();
    s.csrf = token();
    s.until = Math.min(now() + sessionMs, policy.expires);
    return back(to, { "set-cookie": header(s.sid) });
  }
  function access(code) {
    while (failures.length && failures[0] <= now() - 60_000) failures.shift();
    if (failures.length >= 10) return plain(429, "請稍候一分鐘再試。");
    const key = unlock(policy, code);
    if (!key) {
      failures.push(now());
      return page(policy, null, "進入碼無法使用，請核對站名與進入碼。");
    }
    if (session) {
      key.fill(0);
      return plain(409, "本站已有使用中的驗收頁。請回到原瀏覽器，或等候工作階段到期。");
    }
    try {
      const client = store.read("institution", key);
      const run = store.read("run", key);
      const packet = store.read("packet", key);
      const s = { key, until: now() + sessionMs, client, run, packet };
      requireOk((client === null || clientValid(client)) && (run === null || (client && opaque(run))) &&
        (packet === null || (run && packetValid(packet, s, policy))));
      session = s;
      return rotate(s);
    } catch {
      key.fill(0);
      return bad();
    }
  }

  async function start(s, run) {
    let index = 0;
    const institution = { ...s.client, issuer: policy.issuer, redirect };
    const authorize = async (url, label, allow, attempt) => {
      const u = new URL(url);
      requireOk(live(s) && s.busy && !s.step && attempt.scope === "openid" && opaque(attempt.state) &&
        attempt.redirect === redirect && attempt.issuer === policy.issuer && attempt.clientId === s.client.clientId &&
        u.origin === policy.issuer && !u.username && !u.password && !u.hash && u.pathname === "/authorize" &&
        expected(u.searchParams, ["client_id", "request_uri"]) && u.searchParams.get("client_id") === s.client.clientId &&
        /^urn:ietf:params:oauth:request_uri:[\w-]{43}$/.test(u.searchParams.get("request_uri")) &&
        label === ["A", "B", "C", "A", "A"][index] && allow === (index < 4));
      if (!s.run) {
        store.write("run", run, s.key);
        s.run = run;
      }
      const until = Math.min(attempt.expires, now() + 235_000, policy.expires);
      requireOk(until > now());
      const answer = new Promise((done, fail) => {
        s.step = { label, allow, index: index++, url, state: attempt.state, until,
          done, abort: () => fail(new Error("CANCELLED")) };
      });
      s.resume();
      return answer;
    };
    try {
      const result = await exercise({ institution, authorize }, "openid", run);
      requireOk(live(s) && index === 5 && s.busy && !s.step && packetValid(result, s, policy));
      store.write("packet", result, s.key);
      s.packet = result;
    } catch {
      s.failed = true;
      s.step = null;
    } finally {
      s.resume();
    }
  }

  async function request(req) {
    sweep();
    const u = new URL(req.url);
    if (u.origin !== origin || u.hash || u.username || u.password) return denied();
    const callback = u.pathname === "/callback";
    const s = session;
    const own = live(s) && authorized(req, s.sid);
    // Info: (20261229 - Luphia) 含查詢參數的回呼一律先導回乾淨路徑，錯誤分支也不反射 code、state 或網址。
    if (callback) {
      if (!own || req.method !== "GET" || !s.step?.sent || s.step.until <= now() || s.busy ||
          !callbackValid(u, s.step.state, s.step.allow, policy.issuer)) return back("/invalid");
      const step = s.step;
      s.step = null;
      const moved = waitForStep(s);
      step.done(u.href);
      await moved;
      return live(s) ? rotate(s) : back("/invalid");
    }
    if (policy.expires <= now()) return expired();
    if (u.search) return denied();
    if (req.method === "GET") {
      if (u.pathname === "/invalid") return denied();
      if (u.pathname !== "/") return plain(404, "找不到頁面");
      return page(policy, own ? s : null);
    }
    if (req.method !== "POST") return denied();
    let form;
    try { form = await formData(req, origin); } catch { return denied(); }
    if (policy.expires <= now()) return expired();
    if (u.pathname === "/access" && expected(form, ["code"])) return access(form.get("code"));
    if (!own || !live(s) || !authorized(req, s.sid) || s.busy || !s.csrf || form.get("csrf") !== s.csrf) return denied();
    const fields = names => expected(form, ["csrf", ...names]);
    if (u.pathname === "/logout" && fields([])) {
      end();
      return back("/", { "set-cookie": header("") });
    }
    if (u.pathname === "/enroll" && !s.client && fields(["client", "secret"])) {
      const client = { clientId: form.get("client"), secret: form.get("secret") };
      if (!clientValid(client)) return page(policy, s, "請確認 Client ID 和機構密鑰的格式。");
      store.write("institution", client, s.key);
      s.client = client;
      return rotate(s);
    }
    if (u.pathname === "/download" && s.packet && fields([])) {
      requireOk(packetValid(s.packet, s, policy));
      const filename = "station-" + (policy.label === "甲" ? "a" : "b") + ".json";
      return new Response(JSON.stringify(s.packet), { headers: { ...privacy, "content-type": "application/json",
        "content-disposition": 'attachment; filename="' + filename + '"' } });
    }
    if (!s.client || s.packet) return denied();
    // Info: (20261229 - Luphia) 返回鍵或關閉登入分頁時，先結束舊請求。不能重送原 PAR，也不能將遲到的回呼交給新一輪。
    if (u.pathname === "/abandon" && fields([]) && s.step?.sent) {
      const step = s.step;
      s.step = null;
      const stopped = waitForStep(s);
      step.abort();
      await stopped;
      if (!live(s)) return expired();
      s.failed = false;
      return rotate(s);
    }
    if (u.pathname === "/retry" && fields([]) && s.failed) {
      s.failed = false;
      return rotate(s);
    }
    if (u.pathname === "/start" && !s.step && !s.failed && fields(s.run ? [] : ["run"])) {
      const run = s.run ?? form.get("run");
      if (!opaque(run)) return page(policy, s, "請確認本輪代號。");
      const moved = waitForStep(s);
      void start(s, run);
      await moved;
      return live(s) ? rotate(s) : expired();
    }
    if (u.pathname === "/next" && fields([]) && s.step && !s.step.sent && s.step.until > now()) {
      s.step.sent = true;
      return rotate(s, s.step.url);
    }
    return denied();
  }
  return { async handle(req) {
    try { return await request(req); }
    catch {
      end();
      return new URL(req.url).pathname === "/callback" ? back("/invalid") : bad();
    }
  }, sweep, end };
}

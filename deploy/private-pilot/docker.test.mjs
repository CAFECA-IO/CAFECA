import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { gateDigest, hosts, token } from "./vault.mjs";

// Info: (20261229 - Luphia) 只傳入當次組裝的純程式目錄。所有容器都無外網、無主機目錄、不對外開埠。
const stage = resolve(process.env.PILOT_TEST_BUILD);
const docker = (args, input, env = {}) => {
  const result = execFileSync("docker", args, { cwd: stage, input, env: { ...process.env, ...env },
    encoding: "utf8", timeout: 90000, stdio: ["pipe", "pipe", "pipe"] });
  return result.trim();
};

// Info: (20261229 - Luphia) 這個探針在受測容器內執行，只可查詢自己的 HTTP 回環介面。
async function inside(data) {
  const { default: ok } = await import("node:assert/strict");
  const { request } = await import("node:http");
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { setTimeout: pause } = await import("node:timers/promises");
  const { host, code, wrongCode, client, secret, session, mode } = data;
  const folder = "/srv/records";
  ok.equal(process.getuid(), 1000);
  ok.equal(statSync(folder).mode & 0o777, 0o700);
  ok.equal(statSync(folder).uid, 1000);
  const post = "https://" + host;
  let cookie = session || "";
  let csrf = "";
  const send = (path, fields) => new Promise((resolve, reject) => {
    const body = fields && new URLSearchParams(fields).toString();
    const req = request({ hostname: "127.0.0.1", port: 10003, path, method: body ? "POST" : "GET",
      headers: { host, cookie, "x-forwarded-host": host, "x-forwarded-proto": "https",
        ...(body && { origin: post, "content-length": Buffer.byteLength(body),
          "content-type": "application/x-www-form-urlencoded" }) } }, res => {
      let html = "";
      res.setEncoding("utf8");
      res.on("data", c => { html += c; });
      res.on("end", () => {
        if (res.headers["set-cookie"]) cookie = res.headers["set-cookie"][0].split(";")[0];
        csrf = html.match(/name="csrf" value="([\w-]+)"/)?.[1] || "";
        resolve({ html, status: res.statusCode });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
  let ready = false;
  for (let n = 0; n < 35; n++) {
    if (await send("/health").then(r => r.html === "OK", () => false)) { ready = true; break; }
    await pause(100);
  }
  ok.ok(ready);
  if (mode === "verify") {
    ok.equal((await send("/")).html, "OK");
    ok.equal((await send("/access", { code })).status, 404);
    ok.equal(readdirSync(folder).length, 1);
    return { active: false };
  }
  ok.match((await send("/")).html, /輸入本站進入碼/);
  ok.equal((await send("/access", { code: wrongCode })).status, 400);
  const r = await send("/access", { code });
  if (mode === "wrongWrap") {
    ok.equal(r.status, 503);
    return { refused: true };
  }
  ok.equal(r.status, 303);
  if (mode === "enroll") {
    ok.match((await send("/")).html, /連結這家機構/);
    ok.equal((await send("/enroll", { csrf, client, secret })).status, 303);
  }
  ok.match((await send("/")).html, /準備三個驗收身分/);
  ok.deepEqual(readdirSync(folder).sort(), [".scope", "institution.sealed"]);
  const stored = readFileSync(folder + "/institution.sealed");
  for (const value of [code, client, secret, process.env.RP_WRAP]) ok.ok(!stored.includes(value));
  return { cookie, sealed: true };
}

test("兩個 Linux 無網路容器分卷、重啟復原、錯誤包裝鑰、無敏感日誌與驗證環境關閉", { timeout: 240_000 }, () => {
  assert.deepEqual(readdirSync(stage).sort(), [".caloud", ".dockerignore", "Dockerfile", "LICENSE-jose.md",
    "manifest.json", "portal.test.mjs", "runtime.mjs"]);
  for (const file of ["Dockerfile", ".dockerignore"]) {
    assert.ok(readFileSync(resolve(stage, file)).equals(readFileSync(resolve(import.meta.dirname, "template", file))));
  }
  const prefix = "cafeca-rp-fixture-" + randomBytes(10).toString("hex");
  const image = prefix + ":test";
  const resources = [], volumes = [];
  const material = hosts.map((host, i) => ({
    host, code: token(), client: "cl_" + token(), secret: token(), wrap: randomBytes(16).toString("hex"), volume: prefix + "-v" + i,
  }));
  let built = false;
  const probe = (id, body) => {
    const input = "const fn=" + inside.toString() + ";\nconsole.log(JSON.stringify(await fn(" + JSON.stringify(body) + ")));";
    try { return JSON.parse(docker(["exec", "-i", id, "node", "--input-type=module", "-"], input)); }
    catch (e) {
      const line = String(e.stderr).match(/at inside .*?:(\d+):\d+/)?.[1];
      throw new Error("PROBE_" + body.mode + "_" + (line || "UNAVAILABLE"));
    }
  };
  const start = (m, phase = "production", replacement = m.wrap) => {
    const env = { CALOUD_ENV: phase, RP_WRAP: replacement, RP_HOST: m.host, RP_GATE_DIGEST: gateDigest(m.host, m.code) };
    const id = docker(["run", "--detach", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
      "--security-opt=no-new-privileges", "--pids-limit=64", "--memory=128m", "--label", "fixture=" + prefix,
      ...Object.keys(env).flatMap(key => ["--env", key]), ...(phase === "production" ?
        ["--mount", "type=volume,src=" + m.volume + ",dst=/srv/records"] : []), image], "", env);
    assert.match(id, /^[a-f0-9]{64}$/);
    resources.push(id);
    return id;
  };
  try {
    docker(["build", "--network=none", "--pull=false", "--quiet", "-t", image, "."]);
    built = true;
    const isolated = start(material[0], "verify");
    assert.equal(probe(isolated, { ...material[0], mode: "verify" }).active, false);
    const running = [];
    for (const m of material) {
      assert.equal(docker(["volume", "create", "--label", "fixture=" + prefix, m.volume]), m.volume);
      volumes.push(m.volume);
      running.push(start(m));
    }
    for (const [i, id] of running.entries()) {
      const data = { ...material[i], wrongCode: material[1 - i].code };
      const cold = probe(id, { ...data, mode: "enroll" });
      assert.ok(cold.sealed);
      docker(["restart", "--time", "3", id]);
      const warm = probe(id, { ...data, session: cold.cookie, mode: "reopen" });
      assert.ok(warm.sealed && warm.cookie !== cold.cookie);
      docker(["stop", "--time", "3", id]);
      const invalid = start(material[i], "production", material[1 - i].wrap);
      assert.ok(probe(invalid, { ...data, mode: "wrongWrap" }).refused);
    }
    for (const id of resources) {
      const logs = spawnSync("docker", ["logs", id], { stdio: ["ignore", "pipe", "pipe"], timeout: 12000 });
      assert.equal(logs.status, 0);
      assert.equal(logs.stdout.length + logs.stderr.length, 0);
    }
  } finally {
    for (const id of resources) docker(["container", "rm", "--force", id]);
    for (const v of volumes) docker(["volume", "rm", v]);
    if (built) docker(["image", "rm", image]);
  }
});

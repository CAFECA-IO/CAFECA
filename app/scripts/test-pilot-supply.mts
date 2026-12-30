import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { read, update } from "../src/server/store";
import { verifyAudit } from "../src/server/audit";
import { startPilotSupply } from "../src/server/activation/pilot-supply";
import { hashOf } from "../src/server/activation/trust";
import { syntheticPlans } from "../src/test/pilot";
import { previous, randomWrapper, sealedFixture } from "../src/test/pilot-supply";
import { encode, type device } from "../src/test/station";
import { program } from "../src/server/activation/program";

const base = resolve(import.meta.dirname, "..");
const image = join(base, ".next/standalone");
const host = "127.0.0.1";
const empty: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" };

// Info: (20261227 - Luphia) 以臨時卷啟動實際的 standalone 與網站監督程序。所有測試只對回環位址發送 HTTP，停用節點、背景任務及對外回呼。
async function launch(state: "off" | "locked" | "ready" | "review", environment: NodeJS.ProcessEnv,
  login?: ReturnType<typeof device>) {
  const listener = createServer();
  listener.listen(0, host);
  await once(listener, "listening");
  const address = listener.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  listener.close();
  await once(listener, "close");
  // Info: (20261229 - Luphia) 網頁部署的監督程序必須持有正式證據卷。此處直接驗證相同的 Next.js 子程序，保持背景工作關閉。
  const web = environment.CAFECA_DEPLOYMENT_MODE === "web-v1";
  const child = spawn(process.execPath, [web ? "./server.js" : join(base, "scripts/serve.mjs")], { env: {
    ...environment, ...empty, HOSTNAME: host, PORT: String(port), CAFECA_BACKGROUND_JOBS: "off", BORG_BOOTNODE: environment.CAFECA_BORG_PROFILE ? "" : "disabled",
    ...(web ? { CAFECA_SUPERVISED: "1" } : {}),
  }, stdio: ["ignore", "pipe", "pipe"] });
  const stopped = once(child, "exit");
  let logs = "";
  child.stdout.on("data", data => { logs += data; });
  child.stderr.on("data", data => { logs += data; });
  const get = (path: string) => fetch("http://" + host + ":" + port + path, { redirect: "error", signal: AbortSignal.timeout(5000) });
  try {
    let response: Response | undefined;
    for (let i = 0; i < 120 && child.exitCode === null; i++) {
      try { response = await get("/.well-known/cafeca-configuration"); break; }
      catch { await wait(100); }
    }
    assert(response, "STANDALONE_START_FAILED");
    assert.equal(response.status, state === "locked" ? 503 : 200);
    const data = await response.json();
    const keys = await get("/api/federation/jwks");
    const metadata = await get("/.well-known/openid-configuration");
    if (state === "locked") {
      assert.equal(keys.status, 503);
      assert.equal(metadata.status, 503);
      assert(logs.includes("STATION_RECOVERY_REQUIRED"));
    } else {
      assert.equal(data.enabled, state === "ready");
      assert.equal(keys.status, state === "ready" ? 200 : 503);
      assert.equal(metadata.status, keys.status);
    }
    if (state === "review") {
      assert.deepEqual(data, { protocol: "cafeca-private", enabled: false, versions: [], status: "awaiting-chain-review" });
      assert(logs.includes("CHAIN_REVIEW_PENDING"));
      for (const path of ["/", "/api/admin/session", "/admin/activation"]) assert.equal((await get(path)).status, 503);
      for (const path of ["index.html", "portable.html", "sw.js", "manifest.webmanifest", "mark-192.png", "mark-512.png"])
        assert.equal((await get("/present/" + path)).status, 200);
    }
    const text = await keys.text();
    if (state === "ready") {
      assert.equal((await metadata.json()).issuer, environment.PUBLIC_ORIGIN);
      assert.equal(JSON.parse(text).keys.length, 1);
      if (login) {
        assert.equal((await get("/")).status, 200);
        const session = (body: object, cookie = "") => fetch("http://" + host + ":" + port + "/api/admin/session", {
          redirect: "error", method: "POST", headers: { "content-type": "application/json", origin: environment.PUBLIC_ORIGIN!, cookie },
          body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
        });
        const challenge = await session({ action: "challenge" });
        assert.equal(challenge.status, 200);
        const pending = challenge.headers.get("set-cookie")!.split(";")[0];
        const result = await session({ action: "login", ...login.prove((await challenge.json()).challenge) }, pending);
        assert.equal(result.status, 200);
        assert.deepEqual((await result.json()).staff.roles, ["admin"]);
      }
    }
    assert(!logs.includes(environment.CAFECA_PILOT_WRAP_KEY!));
    return text;
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await stopped;
  }
}

test("實際交付的 CLI 與全新網站程序可跨重啟核對登入公鑰，復原不會覆寫站台", { timeout: 155_000 }, async t => {
  assert(!Object.keys(process.env).some(k => /^(CAFECA_|CALOUD_|BORG_|PKCS11_|SESSION_SECRET$|LOGIN_SIGNING_KEY$)/.test(k)));
  // Info: (20261227 - Luphia) 另開一個沒有 node_modules 的目錄執行工具，避免誤用上層開發套件。
  const isolated = mkdtempSync(join(tmpdir(), "cafeca-standalone-cli-"));
  t.after(() => rmSync(isolated, { recursive: true, force: true }));
  const cli = join(isolated, "pilot-supply.cjs");
  copyFileSync(join(image, "scripts/pilot-supply.cjs"), cli);
  const f = await sealedFixture();
  copyFileSync(join(image, "server.js"), "server.js");
  for (const name of [".next", "node_modules"]) symlinkSync(join(image, name), name, "dir");
  symlinkSync(join(base, "public"), "public", "dir");
  const command = (name: string, input?: unknown, env: NodeJS.ProcessEnv = process.env, ok = true) => {
    const result = spawnSync(process.execPath, [cli, name], {
      encoding: "utf8", timeout: 20_000, input: input === undefined ? "" : JSON.stringify(input) + "\n", env: { ...env, ...empty },
    });
    assert.equal(result.status, ok ? 0 : 2, "CLI_" + name.toUpperCase() + "_FAILED");
    for (const secret of [f.wrapper, ...Object.values(f.values)]) assert(![result.stderr, result.stdout].join("").includes(secret));
    if (!ok) {
      assert.match(result.stderr, /^HOLD [A-Z_0-9]+\n$/);
      assert.equal(result.stdout, "");
    }
    return name === "seal" && ok ? result.stdout.trim() : JSON.parse(result.stdout || "{}");
  };
  const exchange = async (action: "provision" | "recover") => {
    const child = spawn(process.execPath, [cli, action], { env: { ...process.env, ...empty }, timeout: 25_000 });
    const done = once(child, "exit");
    try {
      child.stdin.write(JSON.stringify(f.request()) + "\n");
      const response = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const next = async () => {
        const reply = await response.next();
        assert(!reply.done, "CLI_RESPONSE_REQUIRED");
        return JSON.parse(reply.value);
      };
      const request = await next();
      const input = { ...request, expected: f.delivery(action), materials: f.values };
      const sealed = command("seal", input, empty);
      child.stdin.end(sealed + "\n");
      assert.equal((await next()).status, "SEALED");
      assert.equal((await done)[0], 0);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  };
  assert.equal(command("status").status, "ABSENT");
  command("roster", undefined, process.env, false);
  assert.deepEqual(command("roster", undefined, { ...process.env, CAFECA_MAINTENANCE_REVIEW: "1" }), f.f.roster);
  assert.deepEqual(command("digest", { version: f.version, materials: f.values }, empty), { version: f.version, keys: f.keys });
  command("seal", { materials: f.values }, process.env, false);
  command("grant", { materials: f.values }, process.env, false);
  command("status", undefined, { ...process.env, CALOUD_ENV: "staging" }, false);
  assert.equal(command("grant", { previous: null, release: f.release }).status, "GRANT_STAGED");
  await launch("off", process.env);
  assert.equal(await startPilotSupply(), "waiting");
  await f.f.approve("directory", { keys: f.keys });
  f.reset();
  await exchange("provision");
  const checked = command("check");
  assert.equal(checked.status, "MATERIAL_CHECKED");
  assert(!checked.armed && !checked.installed);
  assert.equal(checked.previous, previous());
  await launch("off", process.env);
  const before = await read();
  const arm = { previous: previous(), ticket: await f.ticket() };
  const publicOnly = { ...process.env };
  delete publicOnly.CAFECA_PILOT_WRAP_KEY;
  assert.equal(command("arm", arm, publicOnly).status, "TICKET_STAGED");
  assert.equal(command("check").armed, true);
  assert.deepEqual(await read(), before);
  const keys = await launch("ready", process.env);
  const installed = await read(), audit = await verifyAudit();
  assert(!!installed.federation && installed.activation?.directory?.installed);
  assert.deepEqual(installed.staff, before.staff);
  assert.equal(command("status").armed, false);
  assert.equal(command("check").installed, true);
  assert.equal(await launch("ready", process.env), keys);
  f.reset(randomWrapper());
  command("check", undefined, process.env, false);
  await launch("locked", process.env);
  assert.deepEqual(await read(), installed);
  await exchange("recover");
  assert.equal(await launch("ready", process.env), keys);
  assert.deepEqual(await read(), installed);
  assert.deepEqual(await verifyAudit(), audit);

  // Info: (20261228 - Luphia) 不重做認領和交接。只有同站台核准的新版可以重新封裝已安裝的目錄。
  const pin = previous();
  assert(pin);
  const next = { ...process.env, CALOUD_COMMIT: "a".repeat(40), BORG_CHAIN_ID: "13303498",
    CAFECA_BORG_PROFILE: "dedicated-v1", CAFECA_PREVIOUS_SUPPLY: pin };
  const genesis = "0x" + "31".repeat(32);
  const review = { ...next, CAFECA_MAINTENANCE_REVIEW: "1", CAFECA_BORG_GENESIS: genesis };
  const roster = command("roster", undefined, review);
  assert.equal(command("status", undefined, review).status, "REVIEW_REQUIRED");
  assert.notEqual(roster.trust, f.policy.trust);
  assert.deepEqual(roster.operators, f.policy.operators);
  await launch("locked", { ...next, CAFECA_PREVIOUS_SUPPLY: "b".repeat(64) });
  await launch("review", next);
  const issued = Date.now();
  const policy = { ...f.policy, issued, expires: issued + 7 * 86_400_000, commit: next.CALOUD_COMMIT, trust: roster.trust,
    pilot: { ...f.f.body.pilot, chainId: 0xcafeca, genesis } };
  const grant = { release: f.certify(policy), previous: pin };
  command("grant", grant, { ...review, CAFECA_BORG_GENESIS: "0x" + "32".repeat(32) }, false);
  command("grant", { ...grant, release: f.certify({ ...policy, expires: policy.expires + 1 }) }, review, false);
  command("grant", grant, { ...review, CAFECA_PILOT_WRAP_KEY: randomWrapper() }, false);
  assert.equal(previous(), pin);
  assert.equal(command("grant", grant, review).status, "SEALED");
  assert.notEqual(previous(), pin);
  command("grant", grant, review, false);
  assert.equal(command("check", undefined, review).keys, f.keys);
  assert.equal(await launch("ready", next), keys);
  assert.equal(await launch("ready", next), keys);
  // Info: (20261228 - Luphia) 第一次專用鏈仍無工單。只有完整核對前版、創世及目錄才能切到零餘額的新部署者。
  const old = previous();
  assert(old);
  const reset = { ...next, CALOUD_COMMIT: "b".repeat(40), CAFECA_PREVIOUS_COMMIT: next.CALOUD_COMMIT,
    CAFECA_PREVIOUS_SUPPLY: old, CAFECA_PREVIOUS_GENESIS: genesis };
  const replacement = "0x" + "32".repeat(32);
  const proof = { ...reset, CAFECA_MAINTENANCE_REVIEW: "1", CAFECA_BORG_GENESIS: replacement };
  await launch("locked", { ...reset, CAFECA_PREVIOUS_GENESIS: replacement });
  await launch("locked", { ...reset, CAFECA_PREVIOUS_COMMIT: "c".repeat(40) });
  await launch("review", reset);
  const fresh = syntheticPlans(), now = Date.now();
  const managed = { ...policy, commit: reset.CALOUD_COMMIT, issued: now, expires: now + 7 * 86_400_000,
    pilot: { ...policy.pilot, genesis: replacement, wallet: fresh.wallet.plan, owner: fresh.owner.plan,
      mining: { seat: 1, owner: "0x" + "42".repeat(20), sponsor: "0x" + "47".repeat(20), until: now + 86_400_000, feeWei: "3600000000000" } } };
  const apply = { previous: old, release: f.certify(managed) };
  command("grant", apply, { ...proof, CAFECA_PREVIOUS_SUPPLY: pin }, false);
  command("grant", { previous: old, release: f.certify({ ...managed, pilot: { ...policy.pilot, genesis: replacement } }) }, proof, false);
  command("grant", { previous: old, release: f.certify({ ...managed, pilot: { ...managed.pilot,
    wallet: policy.pilot.wallet, owner: policy.pilot.owner } }) }, proof, false);
  command("grant", { previous: old, release: f.certify({ ...managed, pilot: { ...managed.pilot, callbacks: [] } }) }, proof, false);
  assert.equal(previous(), old);
  assert.equal(command("grant", apply, proof).status, "SEALED");
  assert.equal(command("check", undefined, proof).keys, f.keys);
  assert.equal(await launch("ready", reset), keys);
  command("grant", apply, proof, false);
  assert.deepEqual(await read(), installed);
  assert.deepEqual(await verifyAudit(), audit);

  // Info: (20261229 - Luphia) 模擬已領獎的網站，核對原目錄後再換一次程式版本。新雙簽載入前不能取得登入公鑰。
  const web = { ...reset, CALOUD_COMMIT: "c".repeat(40), CAFECA_PREVIOUS_COMMIT: reset.CALOUD_COMMIT,
    CAFECA_PREVIOUS_SUPPLY: previous()!, CAFECA_PREVIOUS_GENESIS: replacement, CAFECA_DEPLOYMENT_MODE: "web-v1" };
  const webProof = { ...web, CAFECA_MAINTENANCE_REVIEW: "1", CAFECA_BORG_GENESIS: replacement };
  const webRoster = command("roster", undefined, webProof);
  const hosted = { ...managed, commit: web.CALOUD_COMMIT, trust: webRoster.trust, issued: Date.now(),
    pilot: { ...managed.pilot, mining: { ...managed.pilot.mining, claimed: "0x" + "78".repeat(32) } } };
  await launch("review", web);
  command("grant", { previous: previous(), release: f.certify(hosted) }, webProof);
  assert.equal(await launch("ready", web), keys);
  const prior = previous()!;
  const renewal = { ...web, CALOUD_COMMIT: "d".repeat(40), CAFECA_PREVIOUS_COMMIT: web.CALOUD_COMMIT, CAFECA_PREVIOUS_SUPPLY: prior };
  const reviewRenewal = { ...renewal, CAFECA_MAINTENANCE_REVIEW: "1", CAFECA_BORG_GENESIS: replacement };
  await update(s => { s.activation!.pilotClients = hashOf([...f.f.body.pilot!.callbacks].sort()); });
  const snapshot = await read();
  await launch("review", renewal);
  // Info: (20261229 - Luphia) 只組出停寫判斷需要的欄位，未完成的第二批工單、不同發布的匯入都必須維持錯誤狀態。
  const release = hashOf(hosted);
  const approved = Date.now();
  await update(s => {
    Object.assign(s.activation!, {
      order: { request: { body: { plan: hosted.pilot.owner } }, decision: { release, approved } },
      contracts: { current: { confirmed: { release } } },
    });
  });
  await launch("locked", renewal);
  await update(s => { Object.assign(s.activation!, { owner: { decision: { release: hashOf("other"), approved } } }); });
  await launch("locked", renewal);
  await update(s => { s.activation!.owner!.decision.release = release; });
  await launch("review", renewal);
  await update(s => { s.activation = structuredClone(snapshot.activation); });
  for (const change of [{ CAFECA_PREVIOUS_COMMIT: reset.CALOUD_COMMIT }, { CAFECA_PREVIOUS_SUPPLY: old },
    { CAFECA_PREVIOUS_GENESIS: genesis }, { CAFECA_WORKER_SIGNER: process.env.CAFECA_CONTRACT_SIGNER }]) {
    await launch("locked", { ...renewal, ...change });
  }
  assert.equal(previous(), prior);
  assert.deepEqual(await read(), snapshot);
  const renewed = { ...hosted, commit: renewal.CALOUD_COMMIT, issued: Date.now() };
  const changed = { ...renewed, pilot: { ...renewed.pilot, genesis } };
  command("grant", { previous: prior, release: f.certify(changed) }, { ...reviewRenewal, CAFECA_BORG_GENESIS: genesis }, false);
  assert.equal(previous(), prior);
  assert.equal(command("grant", { previous: prior, release: f.certify(renewed) }, reviewRenewal).status, "SEALED");
  assert.equal(await launch("ready", renewal), keys);
  assert.equal(command("check", undefined, reviewRenewal).keys, f.keys);
  assert.deepEqual(await read(), snapshot);
  assert.deepEqual(await verifyAudit(), audit);

  // Info: (20261230 - Luphia) 已完成部署後，連續兩次發布沿用同一份目錄政策。分別使用原兩把合成憑證登入。
  const wallet = program(renewed.pilot.wallet, 0xcafeca), owner = program(renewed.pilot.owner, 0xcafeca);
  const digest = previous()!;
  const consent = { v: 1, scope: "existing-directory", branch: "main", station: hashOf(f.f.profile),
    anchor: f.f.site.anchor, supply: digest, source: hashOf(renewed), genesis: replacement, trust: renewed.trust,
    issued: Date.now(), expires: null };
  const website: NodeJS.ProcessEnv = { ...renewal, CALOUD_BRANCH: "main",
    CAFECA_WEBSITE_POLICY: encode(f.f.site.certificate("caloud-website-v1", consent)) };
  for (const key of ["CAFECA_PREVIOUS_COMMIT", "CAFECA_PREVIOUS_SUPPLY", "CAFECA_PREVIOUS_GENESIS"]) delete website[key];
  await update(s => {
    const deployment = { ...wallet.wallet, chainId: 0xcafeca, genesisHash: replacement, startBlock: 1 };
    const decision = { release, approved };
    const current = { revision: 1, deployment, confirmed: { block: 2, release }, decision,
      manifest: { body: { roles: renewed.pilot.wallet.roles } } };
    Object.assign(s.activation!, { contracts: { current, previous: [] }, owner: { factory: owner.ownerFactory, decision },
      order: { request: { body: { plan: renewed.pilot.owner } }, decision } });
  });
  for (const [index, device] of [f.f.first, f.f.backup].entries()) {
    website.CALOUD_COMMIT = String(index + 4).repeat(40);
    await launch("locked", website);
    writeFileSync(".cafeca-build-commit", website.CALOUD_COMMIT);
    await launch("locked", { ...website, CALOUD_BRANCH: "pr/1" });
    assert.equal(await launch("ready", website, device), keys);
    assert.equal(previous(), digest);
  }
  assert.equal((await verifyAudit()).count, audit.count + 2);
});

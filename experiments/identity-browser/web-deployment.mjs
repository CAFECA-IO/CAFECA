// Info: (20261228 - Luphia) 只從 test-wallet-mining 的拋棄環境呼叫。給網站的資料、站外保管人和兩個瀏覽器裝置都是這次新建。
import assert from "node:assert/strict";
import { constants, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createHmac, randomBytes, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { localPort, runServer } from "./browser-fixtures.mjs";
import { supervised } from "./web-jobs.mjs";
import { activationSteps } from "./activation-steps.mjs";
import { hashOf, signedBytes } from "../../app/src/server/activation/trust.ts";

const hex = (n = 32) => randomBytes(n).toString("hex");
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const grant = (keys, purpose, body) => ({ body, proofs: keys.slice(0, 2).map(key =>
  sign(null, signedBytes(purpose, body), key.privateKey).toString("base64url")) });
const local = { recursive: true, mode: constants.COPYFILE_FICLONE,
  filter: path => !/^(\.env.*|data|data-next|migration-control|deployments|wallet-vault|deployment-(inbox|outbox|authority|ledger)|funding-ledger)$/.test(basename(path)) };

async function asStation(root, settings, action) {
  const before = process.cwd(), old = { ...process.env };
  try {
    process.chdir(root);
    for (const name of Object.keys(process.env)) if (/^(BORG_|CAFECA_|CALOUD_)/.test(name)) delete process.env[name];
    Object.assign(process.env, settings, { CAFECA_MAINTENANCE_REVIEW: "1" });
    return await action();
  } finally {
    process.chdir(before);
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
    Object.assign(process.env, old);
  }
}

export async function enrollWebsite({ app, scratch, site, keys, fixture, output }) {
  assert.equal(site.origin, "https://testsite.caloud.tw");
  const root = join(scratch, "site");
  cpSync(join(app, ".next/standalone"), root, local);
  for (const path of [".next/static", "public"]) cpSync(join(app, path), join(root, path), local);
  for (const dir of ["data", "deployments", "deployment-inbox", "deployment-outbox", "borg-evidence"])
    mkdirSync(join(root, dir), { mode: 0o700 });
  const port = await localPort();
  const settings = { ...fixture, HOME: scratch, TMPDIR: scratch, PORT: port, HOSTNAME: "127.0.0.1", NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1", CAFECA_BACKGROUND_JOBS: "off", SESSION_SECRET: hex(), KEY_BACKEND: "local", BORG_ENABLED: "0" };
  delete settings.CAFECA_WORKER_ANCHOR;
  delete settings.CAFECA_DEPLOY_WORKER;
  // Info: (20261231 - Luphia) 模擬 Caloud 原卷。認領前即須具備用途標記，首次換版時補寫會改變站台識別。
  assert.equal(site.volume, "app-data-v2");
  const marker = createHmac("sha256", settings.SESSION_SECRET).update("CAFECA/synthetic-verification").digest("hex");
  writeFileSync(join(root, "data/.cafeca-initialized"), marker, { mode: 0o600, flag: "wx" });
  const block = join(scratch, "offline.cjs");
  writeFileSync(block, "globalThis.fetch = async () => { throw Error('TEST_NETWORK_OFF') }", { flag: "wx" });
  const opening = { ...settings, CAFECA_BORG_PROFILE: "", BORG_CHAIN_ID: "28222", NODE_OPTIONS: "--require " + block };
  const steps = activationSteps(site.origin);
  const { api, isolated, session, enroll, invite, login } = steps;
  await runServer(root, { ...opening, CAFECA_PREPARE_STATION: "1" }, async () => {
    const s = await (await fetch("http://127.0.0.1:" + port + api)).json();
    assert.equal(s.setup, "missing");
  });
  const { anchor } = JSON.parse(readFileSync(join(root, "deployments/.cafeca-control"), "utf8")).value;
  const issued = Date.now() - 1000, code = randomBytes(24).toString("base64url");
  const claim = { anchor, serial: hex(16), previous: "", issued, expires: issued + 3600_000,
    restore: hashOf("local synthetic"), verified: "empty-site-restored" };
  const digest = hashOf(["cafeca-admin-v2", ...Object.values(claim), code]);
  opening.CAFECA_ADMIN_SETUP = "v2." + encode(grant(keys, "claim", { ...claim, digest }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  const leaks = [], close = async () => browser.close();
  try {
    const one = await isolated(browser, port, 1360, leaks);
    const backup = process.env.WEB_SAME_PAGE === "1" ? one : await isolated(browser, port, 390, leaks);
    const blank = () => Promise.all([...new Set([one, backup])].map(p => p.goto("about:blank")));
    await runServer(root, opening, async () => {
      const first = await enroll(one, code, "單人開站測試");
      const code2 = await invite(one);
      if (backup === one) await one.context().clearCookies();
      const next = await enroll(backup, code2);
      assert.equal(next.id, first.id);
      assert.equal(next.passkeys.length, 2);
      if (backup !== one) {
        assert.equal((await session(one)).staff, null);
        await login(one);
      }
      await blank();
    });
    output({ stage: "WEB_CREDENTIALS", staff: 1, passkeys: 2, samePage: backup === one });
    settings.CAFECA_PILOT_SUPPLY = "sealed-v1";
    settings.CAFECA_PILOT_WRAP_KEY = hex(16);
    const roster = async genesis => {
      const { supplyRoster } = await import("../../app/src/server/activation/pilot-provision.ts");
      return asStation(root, { ...settings, CAFECA_BORG_GENESIS: genesis }, () => supplyRoster());
    };
    const run = async cfg => {
      const context = { ...cfg, root, port, settings, steps, one, backup, blank, leaks, block };
      const old = await installDirectory(context);
      await upgradeAndDeploy(context, old);
    };
    return { anchor, run, close, roster };
  } catch (error) {
    await close();
    throw error;
  }
}

async function installDirectory({ root, settings, steps, one, backup, blank, block, keys, body, genesis, output }) {
  const { offlineDigest, provisionPilot } = await import("../../app/src/server/activation/pilot-provision.ts");
  const { readSupply } = await import("../../app/src/server/activation/pilot-file.ts");
  const { read } = await import("../../app/src/server/store.ts");
  const { verifyAudit } = await import("../../app/src/server/audit.ts");
  const { sealTransfer } = await import("../../app/src/server/activation/pilot-transfer.ts");
  const { materialNames } = await import("../../app/src/server/activation/directory-material.ts");
  const { anchor } = body;
  const prior = grant(keys, "pilot-release", body);
  assert.equal(encode(prior), process.env.CAFECA_RELEASE);
  const release = encode(prior);
  const materials = Object.fromEntries(materialNames.map(k => [k, hex()]));
  const version = "local-v1";
  const { keys: pin } = await offlineDigest({ materials, version });
  const local = action => asStation(root, { ...settings, CAFECA_BORG_GENESIS: genesis }, action);
  const previous = () => readSupply().previous;
  const state = await local(() => provisionPilot("grant", { previous: null, release }));
  assert.equal(state.status, "GRANT_STAGED");
  const offline = { ...settings, NODE_OPTIONS: "--require " + block };
  await runServer(root, offline, async () => {
    assert.equal(await steps.approve(one, pin), false);
    assert.equal(await steps.approve(backup, pin), true);
    await blank();
  });
  await local(async () => {
    const expected = { action: "provision", anchor, release: hashOf(body), keys: pin, version };
    const created = await provisionPilot("provision", { previous: previous(), release, version, keys: pin },
      (challenge, fingerprint) => sealTransfer({ expected, challenge, fingerprint, materials }));
    assert.equal(created.status, "SEALED");
    const s = await read(), now = Date.now();
    const ticket = encode(grant(keys, "directory", { anchor, operation: s.activation.directory.decision.id,
      snapshot: hashOf(s), audit: (await verifyAudit()).head, restore: hashOf("synthetic"), keys: pin,
      issued: now, expires: now + 60_000, verified: "stopped-and-restored" }));
    assert.equal((await provisionPilot("arm", { previous: previous(), ticket })).status, "TICKET_STAGED");
  });
  await runServer(root, offline, async () => {
    await steps.go(one, "/admin/activation");
    const d = await steps.status(one);
    assert(d.directory.installed && d.audit.ok);
    await blank();
  });
  output({ stage: "WEB_DIRECTORY", installed: true, callbacks: 0 });
  return { prior, pin, previous: await local(previous) };
}

async function upgradeAndDeploy(context, { prior, pin, previous }) {
  const { webPilot } = await import("../../app/src/server/activation/pilot-tools.ts");
  const { supplyRoster, provisionPilot, supplyStatus } = await import("../../app/src/server/activation/pilot-provision.ts");
  const { root, settings, genesis, keys, harvest, reader, sponsor, latest, ledger, full, body, output, site } = context;
  let reward;
  const begin = Date.now();
  do {
    assert(Date.now() - begin < (full ? 1350_000 : 140_000), "REWARD_TIMEOUT");
    reward = await harvest(reader.client, sponsor, ledger, latest);
    if (reward.status === "MINING") await delay(full ? 10_000 : 1000);
  } while (reward.status === "MINING");
  assert.equal(reward.status, "CLAIM_CONFIRMED");
  output({ stage: "SYNTHETIC_REWARD", confirmed: true });
  Object.assign(settings, { CAFECA_DEPLOYMENT_MODE: "web-v1", CAFECA_PREVIOUS_COMMIT: body.commit,
    CAFECA_PREVIOUS_GENESIS: genesis, CAFECA_PREVIOUS_SUPPLY: previous, CALOUD_COMMIT: hex(20) });
  const contextNext = await asStation(root, { ...settings, CAFECA_BORG_GENESIS: genesis }, async () => {
    const roster = await supplyRoster(), device = await supplyRoster(true);
    const evidence = { image: hex(), compose: hex(), runner: hex(), restore: hex(), expires: Date.now() + 7_200_000, claimed: reward.hash };
    assert.throws(() => webPilot(site, prior, { ...roster, credentials: [hex(), hex()] }, evidence), /WEB_UPGRADE/);
    const next = webPilot(site, prior, roster, evidence);
    const changed = structuredClone(next);
    changed.pilot.wallet.roles.anchor = "0x" + hex(20);
    await assert.rejects(provisionPilot("grant", { previous, release: encode(grant(keys, "pilot-release", changed)) }));
    const release = grant(keys, "pilot-release", next);
    const activated = await provisionPilot("grant", { previous, release: encode(release) });
    assert(activated.installed && activated.status === "SEALED");
    const readback = await supplyStatus();
    assert(readback.installed && readback.keys === pin && !readback.armed);
    return { device, release };
  });
  output({ stage: "WEB_UPGRADED", samePlan: true, sameDirectory: true, sameGenesis: true });
  await supervised({ ...context, ...contextNext }, async (alive, arm) => {
    const { steps, one, reader, deploy } = context;
    await steps.go(one, "/admin/activation");
    const initial = await steps.status(one);
    assert(initial.directory?.installed && initial.contracts.automatic && initial.pilot.active);
    assert.equal(initial.directory.keys, pin);
    assert.equal(initial.web?.confirmed, 0);
    assert.equal(initial.roster.length, 1);
    const start = Date.now();
    let last = -1;
    for (;;) {
      alive();
      const s = await steps.status(one);
      const minute = Math.floor(s.stable.seconds / 60);
      if (minute !== last || s.stable.ready) {
        output({ stage: "WEB_STABILITY", seconds: s.stable.seconds, status: s.node.status, issue: s.web.issue });
        last = minute;
      }
      if (s.stable.ready) break;
      assert(Date.now() - start < 480_000, "SYNCHRONIZATION_FAILED");
      await delay(6000);
    }
    assert.equal(await reader.client.getTransactionCount({ address: deploy.address }), 0);
    const { rehearse, operate } = await import("./web-browser-flow.mjs");
    await rehearse(context);
    await arm();
    await operate(context, alive);
  });
  if (full) {
    const { verifyRegistration } = await import("./web-registration.mjs");
    await verifyRegistration({ ...context, ...contextNext, grant, asStation });
  }
}

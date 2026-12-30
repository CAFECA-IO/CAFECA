import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import type { Deployment } from "@/lib/config";
import type { ManagedVersion } from "./contracts";
import type { WebsitePolicy } from "./website-policy";
import { addr } from "@/test/sandbox";

// Info: (20261230 - Luphia) 用合成資料走過實際的認領、Passkey、安裝及冷啟動。保留卷，連續換兩個映像。
test("Caloud main 可連續發布網站，原封裝、目錄和權限不變，原交易授權不會延長", async t => {
  const e = process.env;
  const genesis = "0x" + "7".repeat(64);
  const chainId = 0xcafeca;
  Object.assign(e, { CAFECA_BORG_PROFILE: "dedicated-v1", CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: String(chainId),
    CAFECA_BORG_GENESIS: genesis, PUBLIC_ORIGIN: "https://isolated-activation.caloud.tw" });
  const { sealedFixture, previous } = await import("@/test/pilot-supply");
  const { encode } = await import("@/test/station");
  const { fakeNode } = await import("@/test/borg-node");
  const { read, update } = await import("../store");
  const { hashOf } = await import("./trust");
  const { claimBudget, plans } = await import("./pilot");
  const { trustDigest, release, signedRelease } = await import("./approval");
  const { pilotGenesis } = await import("./chain-profile");
  const { startPilotSupply, wrap } = await import("./pilot-supply");
  const { saveSupply } = await import("./pilot-file");
  const { directoryValue } = await import("./directory-material");
  const { keyVersion } = await import("./directory");
  const { activationStatus } = await import("./console");
  const { registrationMode, restrictRegistration } = await import("./private");
  const { verifyAudit } = await import("../audit");
  t.mock.method(globalThis, "fetch", fakeNode({ chainId: "0xcafeca", metrics: { chain_id: chainId, base: 0 } }));
  const f = await sealedFixture();
  const health = JSON.parse(readFileSync("node.health", "utf8"));
  writeFileSync("node.health", JSON.stringify({ ...health, chainId, genesisHash: genesis }));
  await f.install();
  f.reset();
  const signer = f.f.site;
  const build = ".cafeca-build-commit";
  delete e.CAFECA_BORG_GENESIS;
  Object.assign(e, { CAFECA_SUPERVISED: "1", CAFECA_DEPLOYMENT_MODE: "web-v1", CALOUD_BRANCH: "main" });
  const now = Date.now(), day = 86_400_000;
  const mining = { seat: 1 as const, owner: addr(90001), sponsor: addr(90002), feeWei: String(claimBudget),
    until: now - 2 * day, claimed: "0x" + "c".repeat(64) };
  const source = { ...f.policy, issued: now - 3 * day, expires: now - day,
    trust: trustDigest(), pilot: { ...f.policy.pilot, mining } };
  const original = f.certify(source);
  const packet = { v: 1 as const, release: original, ticket: null,
    box: wrap(f.wrapper, signer.anchor, original, f.version, f.keys, f.values) };
  const supply = saveSupply(packet, previous());
  const { wallet, owner } = plans(source.pilot);
  await update(s => {
    const a = s.activation!, decision = a.directory!.decision;
    const deployment = { ...wallet.wallet, chainId, genesisHash: genesis, startBlock: 1 } as Deployment;
    const current = { deployment, revision: 1, decision, manifest: { body: { roles: source.pilot.wallet.roles } },
      confirmed: { release: decision.release, at: now, block: 2 } } as ManagedVersion;
    a.contracts = { current, previous: [] };
    a.owner = { factory: owner.ownerFactory!, code: "0x1234", decision };
  });
  const state = await read(), audit = await verifyAudit();
  const policy: WebsitePolicy = { v: 1, scope: "existing-directory", branch: "main", station: hashOf(f.f.profile),
    anchor: signer.anchor, supply, source: hashOf(source), genesis, trust: source.trust, issued: now, expires: null };
  const sign = (input: unknown) => encode(signer.certificate("caloud-website-v1", input));
  const token = sign(policy);
  const start = (revision: string) => {
    f.reset();
    e.CALOUD_COMMIT = revision;
    writeFileSync(build, revision);
    e.CAFECA_WEBSITE_POLICY = token;
  };
  for (const revision of ["2".repeat(40), "3".repeat(40)]) {
    start(revision);
    assert.equal(pilotGenesis(), genesis);
    assert.equal(await startPilotSupply(), "website");
    assert.equal(previous(), supply);
    assert.deepEqual(await read(), state);
    assert.equal((await verifyAudit()).head, audit.head);
    assert.equal(await keyVersion(), f.keys);
    const admin = await activationStatus(f.f.staff);
    assert.equal(admin.websiteOnly, true);
    assert.equal(admin.directory.installed, true);
    assert.equal(admin.contracts.revision, 1);
    assert.equal(admin.web, null);
    assert.equal(admin.pilot.request, null);
    assert.equal(admin.release, null);
    assert.equal(admin.order, null);
    assert.deepEqual(admin.deliveries, {});
    assert.equal(await registrationMode(state), "closed");
    assert.throws(() => restrictRegistration(state, addr(100)), /僅開放指定驗收身分/);
    assert.equal(e.CAFECA_FEDERATION, "private");
    assert.equal(e.CAFECA_PILOT_WRAP_KEY, undefined);
    assert.equal(e.CAFECA_RELEASE, undefined);
    assert.throws(release, /WEBSITE_ONLY/);
    assert.throws(() => signedRelease(signer.anchor, f.certify({ ...source, commit: revision, expires: now + day })), /WEBSITE_ONLY/);
    e.CALOUD_BRANCH = "other";
    assert.throws(() => directoryValue("LOGIN_SIGNING_KEY"), /PILOT_SUPPLY_UNAVAILABLE/);
    e.CALOUD_BRANCH = "main";
    delete e.CAFECA_WEBSITE_POLICY;
    assert.throws(() => directoryValue("LOGIN_SIGNING_KEY"), /PILOT_SUPPLY_UNAVAILABLE/);
  }
  start("4".repeat(40));
  const expires = now + 30 * day;
  e.CAFECA_WEBSITE_POLICY = sign({ ...policy, expires });
  assert.equal(await startPilotSupply(), "website");
  const clock = t.mock.method(Date, "now", () => expires - 1);
  assert.equal(await keyVersion(), f.keys);
  clock.mock.mockImplementation(() => expires);
  assert.throws(() => directoryValue("LOGIN_SIGNING_KEY"), /PILOT_SUPPLY_UNAVAILABLE/);
  clock.mock.restore();
  for (const changes of [{ branch: "dev" }, { scope: "deploy" }, { anchor: hashOf("other") }, { station: hashOf("other") },
    { source: hashOf("other") }, { genesis: "0x" + "e".repeat(64) }, { supply: hashOf("other") }, { trust: hashOf("other") },
    { issued: now + day }, { issued: now - day, expires: now - 1 }, { expires: now + 31 * day }, { extra: true }]) {
    start("4".repeat(40));
    e.CAFECA_WEBSITE_POLICY = sign({ ...policy, ...changes });
    await assert.rejects(startPilotSupply);
    assert.equal(e.CAFECA_STORAGE_LOCKED, "1");
    assert.equal(directoryValue("LOGIN_SIGNING_KEY"), undefined);
    assert.equal(e.CAFECA_PILOT_WRAP_KEY, undefined);
  }
  for (const [key, value] of Object.entries({ CALOUD_BRANCH: "topic", CALOUD_ENV: "staging", CALOUD_ORIGIN: "https://other.caloud.tw",
    CALOUD_COMMIT: "5".repeat(40), CAFECA_WEBSITE_POLICY: f.certify(policy), CAFECA_RELEASE: original,
    CAFECA_PREVIOUS_SUPPLY: supply, CAFECA_WORKER_SIGNER: e.CAFECA_ACCEPTANCE_SIGNER!,
    CAFECA_DEPLOY_WORKER: "1", CAFECA_PILOT_WRAP_KEY: "f".repeat(32) })) {
    start("4".repeat(40));
    const old = e[key];
    e[key] = value;
    await assert.rejects(startPilotSupply);
    assert.equal(e.CAFECA_STORAGE_LOCKED, "1");
    if (old === undefined) delete e[key];
    else e[key] = old;
  }
  start("4".repeat(40));
  delete e.CAFECA_WEBSITE_POLICY;
  assert.equal(pilotGenesis(), "0x");
  await assert.rejects(startPilotSupply);
  start("4".repeat(40));
  await update(s => { s.staff![f.f.staff.id].passkeys.pop(); });
  await assert.rejects(startPilotSupply);
  assert.equal(previous(), supply);
});

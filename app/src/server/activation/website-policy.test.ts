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
  const { encode, device } = await import("@/test/station");
  const { registerIdentity } = await import("../passkey-auth/identities");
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
  const { registrationVersion, requireLiveContracts } = await import("./contracts");
  const { components } = await import("./contract-policy");
  const { deploymentTag } = await import("@/lib/config");
  const { loadContractSettings } = await import("../contract-settings");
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
    const a = s.activation!, directory = a.directory!.decision;
    const deployment = { ...wallet.wallet, chainId, genesisHash: genesis, startBlock: 1 } as Deployment;
    const blockHash = ("0x" + "a".repeat(64)) as `0x${string}`;
    const hashes = Array.from({ length: wallet.steps.length }, (_, i) => `0x${hashOf(i)}` as const);
    const body = { anchor: signer.anchor, release: directory.release, revision: 0, block: 1, blockHash,
      issued: directory.issued, expires: directory.expires, deployment, roles: source.pilot.wallet.roles,
      code: Object.fromEntries(components(deployment).map(k => [k, blockHash])), events: hashOf("events"),
      walletVector: addr(200), receipts: { first: 1, last: 1, hashes, feeWei: "1" } };
    const manifest = { body, proofs: [f.f.contract.sign("web-v1/contracts", body)] };
    const decision = { ...directory, topic: "import" as const, candidate: hashOf(manifest) };
    decision.digest = hashOf([decision.release, decision.topic, decision.base, decision.reason, decision.summary, manifest.body, manifest]);
    const current: ManagedVersion = { deployment, revision: 1, decision, manifest, who: decision.approver, at: now,
      reason: decision.reason, confirmed: { release: decision.release, at: now, block: 2 } };
    a.contracts = { current, previous: [] };
    a.owner = { factory: owner.ownerFactory!, code: blockHash, decision: { ...decision, topic: "borg" } };
    s.borgSettings = { ownerFactory: a.owner.factory };
    s.keyDirectoryDeployment = deploymentTag(deployment);
    s.keyDirectorySync = { lastBlock: 42, at: now };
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
    assert.equal(admin.registration, "closed");
    assert.equal(admin.directory.installed, true);
    assert.equal(admin.contracts.revision, 1);
    assert.equal(admin.web, null);
    assert.equal(admin.pilot.request, null);
    assert.equal(admin.release, null);
    assert.equal(admin.order, null);
    assert.deepEqual(admin.deliveries, {});
    assert.equal(await registrationMode(state), "closed");
    assert.throws(() => registrationVersion(state), /暫停試辦註冊/);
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
  await t.test("網站政策不授權代理或領獎，限時雙簽只交付本站一次，撤銷後不能再用", async () => {
    const { getAddress } = await import("viem");
    const { generatePrivateKey, privateKeyToAddress } = await import("viem/accounts");
    const { borgBinding, requirePermit, revision } = await import("../borg/authority");
    const { newRequest, packBorgKeys, validatePackage, installPackage } = await import("../borg/provision");
    const { reservePayment, spent } = await import("../borg/ledger");
    const { permitPurpose } = await import("@/lib/borg-operations");
    start("8".repeat(40));
    assert.equal(await startPilotSupply(), "website");
    const sample = structuredClone(state);
    assert.throws(() => requirePermit(sample, "agents"), /PERMIT_REQUIRED/);
    const request = await newRequest(sample);
    assert.equal(request.payer, null);
    const issuer = generatePrivateKey(), relayer = generatePrivateKey();
    const permit = { v: 1 as const, binding: request.binding, issued: now, expires: now + day, previous: null, agents: true,
      issuer: privateKeyToAddress(issuer), payer: privateKeyToAddress(relayer), seats: [1 as const],
      recipients: [getAddress(addr(90001))], maxFeePerGasWei: "30000000", maxDailyWei: "3600000000000",
      maxTotalWei: "7200000000000" };
    const certificate = { body: permit, proofs: signer.certificate(permitPurpose, permit).proofs };
    const keys = { issuer, relayer };
    await assert.rejects(packBorgKeys(request, hashOf("wrong"), certificate, keys), /REQUEST_INVALID/);
    await assert.rejects(packBorgKeys(request, hashOf(request), { body: permit,
      proofs: signer.certificate("caloud-website-v1", permit).proofs }, keys), /SIGNATURE_REQUIRED/);
    const msg = await packBorgKeys(request, hashOf(request), certificate, keys);
    for (const key of [issuer, relayer]) assert(!JSON.stringify(msg).includes(key.slice(2)));
    assert.throws(() => validatePackage(sample, { ...msg, permit: { ...certificate, body: { ...permit, seats: [2] } } }));
    const moved = structuredClone(sample);
    moved.activation!.owner!.code = `0x${"0".repeat(64)}`;
    assert.throws(() => borgBinding(moved));
    await installPackage(sample, msg, signer.anchor);
    assert.throws(() => validatePackage(sample, msg), /REQUEST_EXPIRED/);
    assert.equal(requirePermit(sample, "agents").issuer, permit.issuer);
    assert.equal(requirePermit(sample, "income").payer, permit.payer);
    assert.equal(sample.borgSettings?.enabled, false);
    assert.equal(sample.borgOperations?.settings?.rules.length, 0);
    assert.throws(release, /WEBSITE_ONLY/);
    const base = revision(sample);
    const entry = { kind: "claim" as const, permit: hashOf(permit), tx: "0x01" as const, payer: permit.payer, nonce: 0,
      limitWei: permit.maxDailyWei, gas: "120000", maxFeePerGasWei: permit.maxFeePerGasWei, status: "pending" as const,
      priorityWei: "10000000", to: addr(12), dataHash: "0x11" as const, at: Date.now() };
    reservePayment(sample, base, entry);
    assert.throws(() => reservePayment(sample, base, entry), /PAYMENT_CHANGED/);
    assert.throws(() => reservePayment(sample, base, { ...entry, nonce: 1, tx: "0x02" }), /PAYMENT_PENDING/);
    assert.equal(spent(sample.borgOperations!.entries, entry.permit).daily, 3600000000000n);
    sample.borgOperations!.entries.length = 0;
    const renew = await newRequest(sample);
    assert.equal(renew.previous, hashOf(permit));
    assert.equal(renew.payer, permit.payer);
    const renewed = { ...permit, previous: renew.previous, issuer: null, agents: false };
    const replacement = await packBorgKeys(renew, hashOf(renew), { body: renewed,
      proofs: signer.certificate(permitPurpose, renewed).proofs }, { issuer: null, relayer: null });
    assert.equal(replacement.encrypted, null);
    await installPackage(sample, replacement, signer.anchor);
    assert.throws(() => requirePermit(sample, "agents"), /SCOPE_DENIED/);
    assert.equal(requirePermit(sample, "income").issuer, null);
    const swapped = structuredClone(sample);
    delete swapped.borgSettings?.keys?.secret;
    assert.throws(() => requirePermit(swapped, "income"), /KEYS_CHANGED/);
    sample.borgOperations!.revoked = true;
    assert.throws(() => requirePermit(sample, "income"), /PERMIT_REQUIRED/);
    assert.equal(await registrationMode(sample), "closed");
    assert.deepEqual(await read(), state);
  });
  await t.test("試辦訪客須另簽範圍。合約、名冊或同步異動時拒絕登記，原交易授權仍停用", async () => {
    const opened = { ...policy, scope: "pilot-registration" };
    start("4".repeat(40));
    e.CAFECA_WEBSITE_POLICY = encode({ ...signer.certificate("caloud-website-v1", policy), body: opened });
    await assert.rejects(startPilotSupply);
    start("4".repeat(40));
    e.CAFECA_WEBSITE_POLICY = sign(opened);
    assert.equal(await startPilotSupply(), "website");
    await loadContractSettings();
    assert.equal(registrationVersion(state).revision, 1);
    assert.equal(await registrationMode(state), "public-pilot");
    restrictRegistration(state, addr(100));
    const summary = await activationStatus(f.f.staff);
    assert.equal(summary.registration, "public-pilot");
    assert.equal(summary.web, null);
    assert.equal(summary.release, null);
    assert.equal(summary.order, null);
    assert.deepEqual(summary.deliveries, {});
    await assert.rejects(requireLiveContracts(state), /WEBSITE_ONLY/);
    assert.equal(await registrationMode({ ...state, keyDirectoryDeployment: "previous" }), "syncing");
    assert.equal(await registrationMode({ ...state, keyDirectorySync: { lastBlock: 38, at: now } }), "syncing");
    const modified = structuredClone(state);
    modified.activation!.contracts!.current.decision.digest = hashOf("different");
    assert.equal(await registrationMode(modified), "closed");
    assert.throws(() => registrationVersion(modified));
    const removed = structuredClone(state);
    removed.staff![f.f.staff.id].passkeys.pop();
    assert.equal(await registrationMode(removed), "closed");
    assert.throws(() => restrictRegistration(removed, addr(100)));
    e.CALOUD_BRANCH = "other";
    assert.equal(await registrationMode(state), "closed");
    assert.throws(() => registrationVersion(state));
    e.CALOUD_BRANCH = "main";
    const credential = device();
    const checked = { height: 42, evidence: state.activation!.contracts!.current.decision.digest };
    const enrollment = { kind: "v3" as const, revision: 1, checked, credentialId: credential.credentialId,
      qx: credential.coordinates.qx as `0x${string}`, qy: credential.coordinates.qy as `0x${string}`,
      rpIdHash: `0x${hashOf("rp")}` as const };
    for (const changes of [{ revision: 0 }, { checked: null }, { checked: { ...checked, height: 46 } },
      { checked: { ...checked, height: NaN } }, { checked: { ...checked, evidence: hashOf("stale") } },
      { kind: "v2" as const }, { credentialId: f.f.staff.passkeys[0].credentialId }]) {
      await assert.rejects(registerIdentity({ ...enrollment, ...changes }));
    }
    assert.deepEqual(await read(), state);
    const account = await registerIdentity(enrollment);
    const saved = await read();
    assert.equal(saved.identities![account.toLowerCase()].registration, "public-pilot");
    assert.deepEqual(saved.staff, state.staff);
    assert.deepEqual(saved.activation, state.activation);
    await assert.rejects(registerIdentity(enrollment), /已有身分/);
    assert.deepEqual(await read(), saved);
    assert.equal(previous(), supply);
  });
  start("4".repeat(40));
  const expires = now + 30 * day;
  e.CAFECA_WEBSITE_POLICY = sign({ ...policy, scope: "pilot-registration", expires });
  assert.equal(await startPilotSupply(), "website");
  const clock = t.mock.method(Date, "now", () => expires - 1);
  assert.equal(await keyVersion(), f.keys);
  clock.mock.mockImplementation(() => expires);
  assert.throws(() => directoryValue("LOGIN_SIGNING_KEY"), /PILOT_SUPPLY_UNAVAILABLE/);
  assert.equal(await registrationMode(state), "closed");
  assert.throws(() => registrationVersion(state), /PILOT_SUPPLY_UNAVAILABLE/);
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

import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { p256 } from "@noble/curves/p256";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { checkpoint, localChain, reconstruct } from "./chain.mjs";
import { bind, rpIdHash, setup, syntheticAssertion, testKey, verifier, walletInput } from "./proof.mjs";

const hex = () => randomBytes(32).toString("hex");
const digest = (...data) => createHash("sha256").update(Buffer.concat(data)).digest();
const enc = (v) => Buffer.from(v).toString("base64url");
const issuer = "https://cafeca.io";
const origins = ["https://alpha.example", "https://beta.example:8443"];
const percentile = (values, p) => Math.round([...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1] * 100) / 100;

// Info: (20261222 - Luphia) 使用相同的兩台本機合成鏈、機構、帳戶、裝置和既有代號。兩個模式皆無對外網路服務。
test("兩次簽發者輪替後，以相同帳戶、L2 與兩組機構代號核對 A 和 B，撤銷後停止", async (t) => {
  const root = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "cafeca-identity-combined-"));
  t.after(() => { process.chdir(root); rmSync(dir, { recursive: true, force: true }); });
  const start = Math.floor(Date.now() / 1000) - 30;
  const chains = await Promise.all([localChain(t, start), localChain(t, start)]);
  const [chain] = chains;
  if (chain.fetch) t.mock.method(globalThis, "fetch", chain.fetch);
  const both = (fn) => Promise.all(chains.map(fn));
  const source = privateKeyToAccount(generatePrivateKey());
  const next = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  const genesis = (await chain.node.getBlock({ blockNumber: 0n })).hash;
  const deployment = {
    deployed: true, startBlock: 0, genesisHash: genesis, chainId: 31337, factory3: chain.factory.address,
    keyring2: chain.keyring.address, recovery2: chain.recovery.address, recovery: chain.recovery.address,
    attestation: chain.att.address, identityRegistry: chain.registry.address,
  };
  for (const k of Object.keys(process.env)) {
    if (/^(CAFECA_|BORG_|NEXT_|DISCLOSURE_|LOGIN_|KYC_|PKCS11_|CALOUD_|KEY_BACKEND|NODE_ENV|RPC_URL)/.test(k)) delete process.env[k];
  }
  Object.assign(process.env, {
    CAFECA_DEPLOYMENT: JSON.stringify(deployment), NEXT_PUBLIC_CAFECA_NETWORK: JSON.stringify({ chainId: 31337, rpc: chain.url }),
    RPC_URL: chain.url, KEY_BACKEND: "local", PUBLIC_ORIGIN: issuer, SESSION_SECRET: hex(), CAFECA_FEDERATION: "private",
    CAFECA_IDENTITY_VAULT_KEY: hex(), CAFECA_RECORD_SECRET: hex(), KYC_PAIRWISE_KEY: hex(), LOGIN_SIGNING_KEY: hex(),
  });
  const { read, update } = await import("../../app/src/server/store.ts");
  const { vaultKey, initialize, opaque, hash } = await import("../../app/src/server/federation/vault.ts");
  const { rootKeyIdOf } = await import("../../app/src/server/passkey-auth/identities.ts");
  const { kycIdHash } = await import("../../app/src/server/kyc.ts");
  const { claimsRootOf } = await import("../../app/src/server/identity.ts");
  const { pairwiseMac } = await import("../../app/src/server/keys.ts");
  const { planHandoff, reissueArgs, readKycRow } = await import("../../app/src/server/migration/kyc-handoff.ts");
  const client = await import("../../app/src/server/federation/clients.ts");
  const { pushRequest, preview, consent, redeem, uriPrefix, status } = await import("../../app/src/server/federation/grants.ts");
  const { qualificationAt, checkProduction } = await import("../../app/src/server/federation/eligibility.ts");
  const { jwks } = await import("../../app/src/server/federation/tokens.ts");
  const { verifyLogin } = await import("../../app/sdk/cafeca-private.ts");
  const rotation = await import("../../app/src/server/migration/identity-rotation.ts");
  process.chdir(dir);
  const documents = [];
  const users = [];
  await both(async (c) => { await c.signer(source.address, 2); await c.legacy(source.address, true); });
  for (let i = 0; i < 6; i++) {
    const device = testKey();
    const [account, twin] = await both((c) => c.add(device));
    assert.equal(account, twin);
    const document = "sample-" + i;
    const index = kycIdHash(document);
    documents.push(document);
    const evidence = { id: "sample-" + i, createdAt: Date.now(), purpose: "onboard", status: "approved", decidedBy: "reviewer",
      hashes: { front: hex(), back: hex(), face: hex() }, fields: { idNumberHash: index, nationality: "TW" } };
    const keyId = rootKeyIdOf(device.x, device.y);
    const credentialId = opaque();
    await both((c) => c.attest(account, source, 1n, start + 3600, 0, claimsRootOf(evidence)));
    users.push({ account, device, keyId, credentialId, index, evidence });
  }
  await update(async (s) => {
    s.identities = {};
    s.identityKeys = {};
    for (const { account, device, keyId, credentialId, index, evidence } of users) {
      s.kyc[account] = { ts: Date.now(), level: 2, idHash: index, cases: [evidence] };
      s.identities[account] = { id: account, rootKeyId: keyId, factoryKind: "v3", createdAt: 1, source: "register" };
      s.identityKeys[account] = { [keyId]: { qx: device.x, qy: device.y, rpIdHash, keyClass: 1, credentialId, addedAt: 1, source: "register" } };
    }
    await initialize(s, "private");
  });
  const sites = [];
  for (const origin of origins) {
    const redirect = origin + "/cb";
    const p = client.domainChallenge("admin", { name: "測試機構", redirect, login: "A", history: "existing", evidence: "case-1234" });
    const auth = await client.confirmClient("admin", p.proof, async () => [[p.value]]);
    sites.push({ auth, origin, redirect });
  }
  const alice = users[0];
  const check = async (s, who) => {
    const head = await chain.node.getBlock();
    return qualificationAt(s, who, head.number, head.hash);
  };
  await assert.rejects(checkProduction(await read(), alice), /temporarily_unavailable/);
  async function login({ auth, origin, redirect }) {
    const begin = performance.now();
    const nonce = opaque(), state = opaque(), verifier = opaque();
    const scope = "openid l2 pairwise_id";
    const form = new URLSearchParams({ state, nonce, mode: "A", action: "login", scope, redirect_uri: redirect,
      response_type: "code", code_challenge_method: "S256", code_challenge: enc(Buffer.from(hash(verifier), "hex")) });
    const out = await pushRequest(auth, form);
    const ref = out.request_uri.slice(uriPrefix.length);
    const { challenge } = await preview(ref, auth.id);
    const data = Buffer.concat([Buffer.from(rpIdHash.slice(2), "hex"), Buffer.of(5, 0, 0, 0, 0)]);
    const raw = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: issuer, crossOrigin: false }));
    const sig = p256.Signature.fromCompact(alice.device.sign(digest(data, digest(raw))));
    const assertion = { authenticatorData: enc(data), clientDataJSON: enc(raw), signature: enc(sig.toDERRawBytes()), credentialId: alice.credentialId };
    const ret = new URL((await consent({ ref, clientId: auth.id, scope, approve: true, assertion })).redirect);
    const args = new URLSearchParams({ grant_type: "authorization_code", code_verifier: verifier,
      redirect_uri: redirect, code: ret.searchParams.get("code") });
    const token = await redeem(auth, args, check);
    const before = performance.now();
    const claims = await verifyLogin(token.id_token, token.access_token,
      { issuer, clientId: auth.id, redirect, scope, nonce, state, expires: Date.now() + 5000 }, await jwks());
    const end = performance.now();
    assert.equal(claims.l2, true);
    assert(claims.pairwise_id);
    for (const secret of [alice.account, alice.keyId, alice.device.x, alice.credentialId, alice.index]) {
      assert(!JSON.stringify(claims).includes(secret));
    }
    return { scope: { client: auth.id, audience: origin, sub: claims.sub, pairwise: claims.pairwise_id, revision: 1 },
      access: token.access_token, ms: end - begin, verify: end - before, bytes: Buffer.byteLength(JSON.stringify(token)) };
  }
  const initial = [await login(sites[0]), await login(sites[1])];
  assert.notEqual(initial[0].scope.sub, initial[1].scope.sub);
  assert.notEqual(initial[0].scope.pairwise, initial[1].scope.pairwise);
  t.diagnostic(JSON.stringify({ mode: "A", first_ms: initial[0].ms, response_bytes: initial[0].bytes }));
  let current = source;
  for (const target of next) {
    const s = await read();
    const plan = await planHandoff(s, current.address, target.address);
    assert.deepEqual(plan.summary.blocked, {});
    assert.equal(plan.todo.length, 6);
    await both(async (c) => { await c.signer(target.address, 2); await c.legacy(target.address, true); });
    for (const item of plan.todo) {
      const args = reissueArgs(item, await readKycRow(chain.registry.address, item.account), Math.floor(Date.now() / 1000));
      await both((c) => c.attest(item.account, target, args[6], args[3], args[1], args[4]));
    }
    await both(async (c) => { await c.signer(current.address, 0); await c.legacy(current.address, false); });
    const complete = await planHandoff(s, current.address, target.address);
    assert.deepEqual(complete.summary.blocked, {});
    assert.equal(complete.done.length, 6);
    const back = await planHandoff(s, target.address, current.address);
    assert.ok(back.summary.blocked.INVALID_SIGNER_HISTORY);
    const old = { vault: vaultKey(), session: process.env.SESSION_SECRET, record: process.env.CAFECA_RECORD_SECRET };
    const keys = rotation.temporaryKeys();
    const converted = await rotation.rotateIdentityData(s, { source: old, target: keys, legacy: pairwiseMac(), documents, origins });
    const packet = rotation.rotationPacket(s, converted.projection, keys);
    await update((store) => Object.assign(store, rotation.verifyRotationPacket(store, packet, keys)));
    Object.assign(process.env, { CAFECA_IDENTITY_VAULT_KEY: keys.vault.toString("hex"), SESSION_SECRET: keys.session,
      CAFECA_RECORD_SECRET: keys.record, LOGIN_SIGNING_KEY: hex() });
    delete process.env.KYC_PAIRWISE_KEY;
    current = target;
    for (const i of [0, 1]) assert.deepEqual((await login(sites[i])).scope, initial[i].scope);
  }
  const samples = [], verifies = [];
  let last;
  const count = process.env.PILOT_BENCH === "1" ? 20 : 2;
  for (let i = 0; i < count; i++) {
    last = await login(sites[i % 2]);
    assert.deepEqual(last.scope, initial[i % 2].scope);
    samples.push(last.ms);
    verifies.push(last.verify);
  }
  t.diagnostic(JSON.stringify({ mode: "A", n: count, p50_ms: percentile(samples, .5), p95_ms: percentile(samples, .95),
    verify_p50_ms: percentile(verifies, .5), verify_p95_ms: percentile(verifies, .95), rss_KiB: process.resourceUsage().maxRSS }));
  const pin = await checkpoint(chains);
  const [a, b] = await both((c, i) => reconstruct(c, i ? "Attested" : "AccountCreated", pin));
  assert.equal(a.id, b.id);
  assert.equal(a.size, 6);
  const snapshots = [a, b];
  const toolkit = await (async () => {
    process.chdir(import.meta.dirname);
    try { return await setup(); } finally { process.chdir(dir); }
  })();
  t.after(toolkit.close);
  assert.equal(toolkit.engine.keyHash, "0x89449a4cd9f70593ec097e11b207499f18a845dafd20fc67585a70733c41be8f");
  const bindingKey = testKey();
  const pub = { x: bindingKey.x, y: bindingKey.y };
  const costs = [], checks = [];
  for (let i = 0; i < count; i++) {
    const startMs = performance.now();
    const approved = { ...initial[i % 2].scope, until: a.timestamp + 180 };
    const rp = verifier(toolkit.engine, pub, approved, "login", a, b, a.timestamp);
    const link = bind(bindingKey, approved, alice.account);
    const proof = await toolkit.prove(walletInput(pub, approved, rp.request, a, alice.account, link,
      syntheticAssertion(pub, approved, rp.request, a, alice.device)));
    const verifyStart = performance.now();
    await rp.accept(proof, approved, ...snapshots, a.timestamp + 5);
    const end = performance.now();
    costs.push(end - startMs);
    checks.push(end - verifyStart);
    if (!i) t.diagnostic(JSON.stringify({ mode: "B", first_ms: end - startMs, proof_bytes: proof.length }));
  }
  t.diagnostic(JSON.stringify({ mode: "B", n: count, p50_ms: percentile(costs, .5), p95_ms: percentile(costs, .95),
    verify_p50_ms: percentile(checks, .5), verify_p95_ms: percentile(checks, .95), rss_KiB: process.resourceUsage().maxRSS }));
  const since = Math.floor(Date.now() / 1000) - a.timestamp;
  if (since > 0) await both((c) => c.advance(since));
  assert.equal((await status(sites[1].auth, last.scope.sub, last.access, check)).active, true);
  const prior = await readKycRow(chain.registry.address, alice.account);
  await both((c) => c.change("revoke", alice.account, prior[7] + 1n));
  const latest = await readKycRow(chain.registry.address, alice.account);
  assert.throws(() => reissueArgs({ account: alice.account, row: prior }, latest, start), /KYC_STATE_CHANGED/);
  const after = await status(sites[1].auth, last.scope.sub, last.access, check);
  assert.deepEqual(after, { active: false });
  const finalPin = await checkpoint(chains);
  const revoked = await both((c, i) => reconstruct(c, i ? "Attested" : "AccountCreated", finalPin));
  assert.equal(revoked[0].id, revoked[1].id);
  assert.throws(() => revoked[0].witness(alice.account), /NOT_QUALIFIED/);
});

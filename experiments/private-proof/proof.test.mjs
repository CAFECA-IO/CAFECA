import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { checkpoint, localChain, reconstruct } from "./chain.mjs";
import { bind, setup, snapshot, syntheticAssertion, testKey, verifier, walletInput } from "./proof.mjs";

const opaque = () => randomBytes(32).toString("base64url");
const institution = (site, until) => ({
  client: "cl_" + opaque(), audience: "https://" + site + ".example", sub: opaque(),
  pairwise: "0x" + randomBytes(32).toString("hex"), revision: 1, until,
});

test("固定大小的共同清單拒絕重複裝置、過少成員與超量截斷", () => {
  assert.throws(() => snapshot({}, []), /COHORT_SIZE/);
  assert.throws(() => snapshot({}, Array(9).fill({})), /COHORT_SIZE/);
  assert.throws(() => snapshot({}, Array.from({ length: 4 }, (_, account) => ({ account, qx: "a", qy: "b" }))), /DUPLICATE/);
});

test("兩個本機節點從不同事件重建資格，以同一隱藏帳戶驗證正式 L2、機構綁定及目前持有的裝置", async (t) => {
  const chains = await Promise.all([localChain(t), localChain(t)]);
  const both = (fn) => Promise.all(chains.map(fn));
  const sync = async () => {
    const start = performance.now();
    const pinned = await checkpoint(chains);
    const views = await both((chain, i) => reconstruct(chain, i ? "Attested" : "AccountCreated", pinned));
    assert.equal(views[0].id, views[1].id);
    t.diagnostic("members=" + views[0].size + " rebuild_ms=" + Math.round(performance.now() - start));
    return views;
  };
  const signer = privateKeyToAccount(generatePrivateKey());
  const prototype = privateKeyToAccount(generatePrivateKey());
  await both((c) => c.signer(signer.address, 2));
  await both((c) => c.signer(prototype.address, 1));
  const users = [];
  for (let i = 0; i < 8; i++) {
    const device = testKey();
    const [account, other] = await both((c) => c.add(device));
    assert.equal(account, other);
    users.push({ account, device });
    await both((c) => c.attest(account, i === 6 ? prototype : signer, 1n, i === 5 ? 1790000060 : undefined, i === 7 ? 1 : 0));
  }
  const [a, b] = await sync();
  assert.equal(a.size, 6);
  for (const u of users.slice(6)) assert.throws(() => a.witness(u.account), /NOT_QUALIFIED/);
  const now = a.timestamp;
  const alice = users[0], bob = users[1];
  const issuer = testKey();
  const key = { x: issuer.x, y: issuer.y };
  const bank = institution("alpha", now + 300);
  const shop = institution("beta", now + 300);
  const toolkit = await setup();
  t.after(toolkit.close);
  assert.equal(toolkit.engine.keyHash, "0x89449a4cd9f70593ec097e11b207499f18a845dafd20fc67585a70733c41be8f");
  const challenge = (scope = bank, action = "confirm") => verifier(toolkit.engine, key, scope, action, a, b, now);
  const rp = challenge();
  const sign = (who, flags) => syntheticAssertion(key, bank, rp.request, a, who.device, flags);
  const link = bind(issuer, bank, alice.account);
  const input = walletInput(key, bank, rp.request, a, alice.account, link, sign(alice));
  const began = performance.now();
  const proof = await toolkit.prove(input);
  const produced = performance.now();
  await rp.accept(proof, bank, a, b, now + 1);
  const end = performance.now();
  t.diagnostic(JSON.stringify({ proof_bytes: proof.length, prove_ms: Math.round(produced - began),
    verify_ms: Math.round(end - produced), process_peak_rss_KiB: process.resourceUsage().maxRSS }));
  for (const v of [alice.account, alice.device.x, alice.device.y]) {
    assert.equal(Buffer.from(proof).includes(Buffer.from(v.slice(2), "hex")), false);
  }
  await assert.rejects(rp.accept(proof, bank, a, b, now), /REPLAY/);
  await assert.rejects(challenge(shop).accept(proof, shop, a, b, now), /INVALID_PROOF/);
  await assert.rejects(challenge(bank, "another").accept(proof, bank, a, b, now), /INVALID_PROOF/);
  await assert.rejects(challenge().accept(proof, bank, a, b, now), /INVALID_PROOF/);
  await assert.rejects(challenge().accept(proof, bank, a, b, now + 31), /STALE/);
  await assert.rejects(challenge().accept(proof, bank, a, b, a.validUntil), /STALE/);
  await assert.rejects(challenge().accept(proof, null, a, b, now), /REVOKED/);
  await assert.rejects(challenge().accept(proof, { ...bank, revision: 2 }, a, b, now), /REVOKED/);
  for (const invalid of [
    { ...input, ...sign(bob) },
    { ...input, ...sign(alice, 1) },
    { ...input, binding: [...bind(issuer, shop, alice.account)] },
    { ...input, binding: [...bind(issuer, bank, bob.account)] },
    { ...input, path: a.witness(bob.account).path },
    walletInput(key, bank, rp.request, a, bob.account, link, sign(bob)),
  ]) await assert.rejects(toolkit.execute(invalid));
  const next = challenge(shop);
  const second = walletInput(key, shop, next.request, b, alice.account, bind(issuer, shop, alice.account),
    syntheticAssertion(key, shop, next.request, b, alice.device));
  const otherProof = await toolkit.prove(second);
  await next.accept(otherProof, shop, a, b, now + 1);
  assert.notDeepEqual(otherProof, proof);
  const changed = challenge();
  const invalidProof = await toolkit.prove(walletInput(key, bank, changed.request, a, alice.account, link,
    syntheticAssertion(key, bank, changed.request, a, alice.device)));
  invalidProof[1] ^= 1;
  await assert.rejects(changed.accept(invalidProof, bank, a, b, now));

  if (process.env.PILOT_BENCH === "1") {
    const results = [];
    for (let i = 0; i < 20; i++) {
      const scope = i % 2 ? bank : shop;
      const prompt = challenge(scope);
      const data = walletInput(key, scope, prompt.request, a, alice.account, bind(issuer, scope, alice.account),
        syntheticAssertion(key, scope, prompt.request, a, alice.device));
      const start = performance.now();
      const response = await toolkit.prove(data);
      const mid = performance.now();
      await prompt.accept(response, scope, a, b, now + 1);
      results.push([mid - start, performance.now() - mid]);
    }
    for (const [col, name] of ["prove_ms", "verify_ms"].entries()) {
      const sorted = results.map((r) => r[col]).sort((x, y) => x - y);
      t.diagnostic(JSON.stringify({ name, samples: sorted.length, p50: sorted[9], p95: sorted[18] }));
    }
    t.diagnostic("process_peak_rss_KiB=" + process.resourceUsage().maxRSS);
  }

  const pinned = await checkpoint(chains);
  await chains[0].change("revoke", alice.account, 2n);
  await assert.rejects(checkpoint(chains), /INCONSISTENT/);
  await assert.rejects(reconstruct(chains[0], "AccountCreated", pinned), /CHAIN_CHANGED/);
  await chains[1].change("revoke", alice.account, 2n);
  const revoked = await sync();
  assert.throws(() => verifier(toolkit.engine, key, bank, "confirm", revoked[0], b, now), /INCONSISTENT/);
  assert.equal(revoked[0].size, 5);
  assert.throws(() => revoked[0].witness(alice.account), /NOT_QUALIFIED/);
  await assert.rejects(challenge().accept(proof, bank, ...revoked, now + 1), /CHANGED_SNAPSHOT/);
  await both((c) => c.change("suspend", bob.account, 2n));
  assert.equal((await sync())[0].size, 4);
  await both((c) => c.attest(bob.account, signer, 3n));
  await both((c) => c.advance(50));
  const expired = await sync();
  assert.equal(expired[0].size, 4);
  assert.throws(() => expired[0].witness(users[5].account), /NOT_QUALIFIED/);
  await both((c) => c.signer(signer.address, 0));
  const retired = await checkpoint(chains);
  await both((chain, i) => assert.rejects(reconstruct(chain, i ? "Attested" : "AccountCreated", retired), /COHORT_SIZE/));
});

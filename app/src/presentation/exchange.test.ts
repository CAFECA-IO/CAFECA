import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decode, encode, Tagged } from "cborg";
import { DeviceEngagement } from "@owf/mdoc";
import { CompactEncrypt } from "jose";
import { independentReader } from "../../examples/offline-verifier/reader.mjs";
import { acceptGrant, type DocumentSlot, verifySlot } from "./credential";
import { applyForProof, openGrant, sealGrant, validateApplication } from "./enrollment";
import { beginShowing, beginChecking, type Credentials, type Time } from "./exchange";
import { createAuthority, issue, publish, revoke } from "./issuer";
import { type Fact, DAY, FIELD, ProofError, WINDOW_MS, dec, enc, fingerprint, localSigner, point, random, text, utf8 } from "./profile";
import { protect, unlockLocal } from "./protection";
import { blank, clockWatermark, transition } from "./storage";
import { type Anchor, inspectBulletin, checkUpdate } from "./trust";
import { inspectCredential } from "./wire";

const start = Date.parse("2026-12-29T06:00:00Z");
function timer() {
  let epoch = start, tick = 0;
  return {
    now: () => epoch, elapsed: () => tick,
    advance: (ms: number) => { epoch += ms; tick += ms; },
    change: (ms: number) => { epoch += ms; },
  };
}
function reason(error: string) {
  return (e: unknown) => e instanceof ProofError && e.reason === error;
}
async function fixture(fact: Fact = "age_over_18", count = 1, sample = false) {
  const author = await createAuthority(sample ? "獨立演練" : "測試簽發單位", sample, start);
  const source = await inspectBulletin(await publish(author, start), start);
  const { pin } = source;
  const request = await applyForProof(pin, fact, count, start);
  const pending = { ...request, keys: request.keys.map(pair => pair.publicKey) };
  const result = await issue(author, request.application, fact === "age_over_18" ? { age_over_18: true } : { verified_name: "測試姓名" }, start);
  const anchor: Anchor = { bulletin: source.bulletin, allowed: [fact] };
  const slots = await acceptGrant(result.grant, pending, anchor, start);
  const items: Credentials[] = slots.map((slot, i) => ({ slot, jwk: request.keys[i].jwk }));
  return { ...result, anchor, pending, source, pin, fact, items };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function round(f: Fixture, anchor: Anchor | undefined = f.anchor, i = 0, clock: Time = timer()) {
  const holder = await beginShowing(f.fact, clock);
  const reader = await beginChecking(holder.hello, f.fact, async () => anchor, clock);
  const request = await holder.receive(reader.request);
  const preview = await request.preview(f.items[i], f.anchor);
  assert.equal(preview.code, reader.code);
  return { holder, request, reader, preview };
}

test("不需帳號、鏈或網路，兩個獨立簽發來源均可當面證明一項事實", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("OFFLINE"); };
  try {
    for (const fact of ["age_over_18", "verified_name"] as const) {
      const f = await fixture(fact, 1, fact === "verified_name");
      const { holder, reader, preview } = await round(f);
      const used: string[] = [];
      const reply = await preview.release(true, async id => { used.push(id); });
      const result = await reader.verify(reply);
      assert.equal(result.value, fact === "age_over_18" ? true : "測試姓名");
      assert.equal(result.value, preview.value);
      assert.equal(result.sample, fact === "verified_name");
      assert.deepEqual(used, [f.items[0].slot.id]);
      for (const wire of [holder.hello, reader.request, reply]) {
        for (const value of ["測試姓名", f.pin, f.pending.ticket, f.items[0].jwk.x!, f.items[0].jwk.d!]) assert.ok(!wire.includes(value));
      }
      assert.deepEqual(Object.keys(result).sort(), ["asOf","checkedAt","fact","issuer","pin","sample","statusUntil","validUntil","value"]);
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("獨立 Node 查驗器不依賴網站或 mdoc 套件，能讀取裝置回應並自行判定簽章和狀態", async () => {
  const realNow = Date.now;
  Date.now = () => start;
  try {
    for (const fact of ["age_over_18", "verified_name"] as const) {
      const f = await fixture(fact);
      const device = await beginShowing(fact);
      const input = { hello: device.hello, fact, pinnedFingerprint: f.pin, bulletin: f.source.bulletin };
      await assert.rejects(independentReader({ ...input, pinnedFingerprint: "a".repeat(64) }));
      const external = await independentReader(input);
      const challenge = await device.receive(external.request);
      assert.equal(challenge.code, external.code);
      const p = await challenge.preview(f.items[0], f.anchor);
      const response = await p.release(true, async () => {});
      const result = await external.verify(response);
      assert.equal(result.value, p.value);
      assert.equal(result.issuerFingerprint, f.pin);
      await assert.rejects(external.verify(response));
    }
  } finally {
    Date.now = realNow;
  }
});

test("四份年齡證明各有不同的裝置公鑰、簽章、隨機鹽、狀態索引與交握", async () => {
  const f = await fixture("age_over_18", 4);
  const labels = Array.from({ length: 7 }, () => new Set<string>());
  for (const [i, { slot }] of f.items.entries()) {
    const checked = await verifySlot(slot, f.anchor, start);
    const { holder, reader, preview } = await round(f, f.anchor, i);
    const packet = await preview.release(true, async () => {});
    const item = checked.doc.getIssuerNamespace(FIELD)![0];
    assert.equal(item.elementIdentifier, "age_over_18");
    assert.equal(item.elementValue, true);
    [slot.id, enc(checked.doc.issuerAuth.signature), enc(item.random), String(checked.index),
      holder.hello, reader.request, packet].forEach((v, j) => labels[j].add(v));
    assert.equal((await reader.verify(packet)).value, true);
  }
  assert.ok(labels.every(set => set.size === 4));
});

test("接收人改變目的、留存政策、回應位置或增加欄位時不進入解鎖預覽", async () => {
  const reader = (await localSigner()).publicKey;
  for (const change of [{ purpose: "付款" }, { retain: true }, { callback: "https://other.invalid" },
    { account: true }, { fact: "verified_name" }, { nonce: enc(random(16)) }]) {
    const device = await beginShowing("age_over_18", timer());
    const packet = JSON.parse(text(dec(device.hello.slice(5))));
    const recipient = point(DeviceEngagement.decode(dec(packet.device)).security.eDeviceKey.jwk);
    const payload = { hello: await fingerprint(device.hello), nonce: enc(random()), reader, fact: "age_over_18",
      purpose: "活動入場", retain: false, issued: start, expires: start + WINDOW_MS, ...change };
    const request = await new CompactEncrypt(utf8(JSON.stringify(payload)))
      .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM", typ: "cafeca-request+json" }).encrypt(recipient);
    await assert.rejects(device.receive("CFR1." + request));
    await assert.rejects(device.receive("CFR1." + request), reason("used"));
  }
});

test("獨立查驗器使用自己保存的撤銷清單，持有人持有舊快照也無法通過", async () => {
  const f = await fixture();
  const revoked = await publish(revoke(f.authority, f.pending.ticket), start + 1000);
  const realNow = Date.now;
  Date.now = () => start + 2000;
  try {
    const device = await beginShowing(f.fact);
    const reader = await independentReader({ hello: device.hello, fact: f.fact, pinnedFingerprint: f.pin, bulletin: revoked });
    const challenge = await device.receive(reader.request);
    const preview = await challenge.preview(f.items[0], f.anchor);
    const response = await preview.release(true, async () => {});
    await assert.rejects(reader.verify(response), /PROOF_NOT_VERIFIED/);
  } finally { Date.now = realNow; }
});

test("領取、出示及查驗各自綁定原金鑰，不接受其他持有人或錯誤綁定", async () => {
  const a = await fixture(), b = await fixture();
  const device = await beginShowing(a.fact, timer());
  const reader = await beginChecking(device.hello, a.fact, async () => a.anchor, timer());
  const challenge = await device.receive(reader.request);
  await assert.rejects(challenge.preview({ slot: a.items[0].slot, jwk: b.items[0].jwk }, a.anchor), reason("mismatch"));
  const session = await round(a);
  await assert.rejects(session.preview.release(true, async () => { throw new ProofError("storage"); }), reason("storage"));
  await assert.rejects(session.preview.release(true, async () => assert.fail()), reason("used"));
  const different = await round(b);
  const response = await different.preview.release(true, async () => {});
  await assert.rejects(reader.verify(response));
});

test("一次性會話在平行請求、截圖重放、接收方錯誤與取消後不會重用", async () => {
  const f = await fixture();
  const { reader, holder, preview } = await round(f);
  const wrong = await beginChecking(holder.hello, f.fact, async () => f.anchor, timer());
  const response = await preview.release(true, async () => {});
  await assert.rejects(wrong.verify(response));
  const results = await Promise.allSettled([reader.verify(response), reader.verify(response)]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected"]);
  await assert.rejects(reader.verify(response), reason("used"));
  await assert.rejects(holder.receive(wrong.request), reason("used"));
  await assert.rejects(preview.release(true, async () => {}), reason("used"));
  const next = await round(f);
  await assert.rejects(next.reader.verify(response));
  next.holder.cancel();
  await assert.rejects(next.preview.release(true, async () => assert.fail()), reason("used"));
  const refused = await round(f);
  await assert.rejects(refused.preview.release(false, async () => assert.fail()), reason("scope"));
  await assert.rejects(refused.preview.release(true, async () => assert.fail()), reason("used"));
});

test("拒絕錯置的用途或欄位、未採信與限用途的來源", async () => {
  const a = await fixture(), b = await fixture();
  const device = await beginShowing(a.fact, timer());
  const mismatch = await beginChecking(device.hello, "verified_name", async () => b.anchor, timer());
  await assert.rejects(device.receive(mismatch.request), reason("scope"));
  for (const input of ["payment", "sign", "enterprise", "agent", "account", "l2"]) {
    await assert.rejects(beginChecking(device.hello, input as Fact, async () => a.anchor, timer()));
  }
  const other = await round(a, b.anchor);
  await assert.rejects(other.reader.verify(await other.preview.release(true, async () => {})), reason("unknown"));
  const unknown = await beginShowing(a.fact, timer());
  const read = await beginChecking(unknown.hello, a.fact, async () => undefined, timer());
  const answer = await (await unknown.receive(read.request)).preview(a.items[0], a.anchor);
  await assert.rejects(read.verify(await answer.release(true, async () => {})), reason("unknown"));
  const restricted = await round(a, { ...a.anchor, allowed: ["verified_name"] });
  await assert.rejects(restricted.reader.verify(await restricted.preview.release(true, async () => {})), reason("scope"));
});

test("申請限原裝置與審查項目，驗出截斷、換鑰、重複發證及超期", async () => {
  const f = await fixture("age_over_18", 2);
  const { grant, pending, authority, anchor } = f;
  const another = await applyForProof(f.pin, f.fact, 1, start);
  const { recipient } = await validateApplication(pending.application, f.pin, start);
  const sealed = await sealGrant(grant, recipient);
  assert.deepEqual(await openGrant(sealed, pending.receiver), grant);
  await assert.rejects(openGrant(sealed, another.receiver));
  await assert.rejects(issue(authority, pending.application, { age_over_18: true }, start), reason("used"));
  await assert.rejects(issue(authority, another.application, { verified_name: "姓名" }, start), reason("scope"));
  await assert.rejects(issue(authority, another.application, { age_over_18: true }, start + DAY), reason("expired"));
  await assert.rejects(acceptGrant({ ...grant, documents: grant.documents.slice(1) }, pending, anchor, start), reason("mismatch"));
  await assert.rejects(acceptGrant({ ...grant, documents: [...grant.documents].reverse() }, pending, anchor, start), reason("mismatch"));
  await assert.rejects(acceptGrant({ ...grant, ticket: another.ticket }, pending, anchor, start));
  await assert.rejects(acceptGrant({ ...grant, email: "ignored" }, pending, anchor, start));
  await assert.rejects(verifySlot({ ...f.items[0].slot, key: (await localSigner()).publicKey }, anchor, start));
});

test("簽發者簽章、聲明及狀態快照均驗證完整性，拒絕附帶額外識別資料", async () => {
  const f = await fixture("verified_name");
  const original = f.items[0].slot;
  const bytes = dec(original.encoded);
  const changed = bytes.slice();
  changed[changed.length - 1] ^= 1;
  const modified = (encoded: Uint8Array): DocumentSlot => ({ ...original, encoded: enc(encoded) });
  await assert.rejects(verifySlot(modified(changed), f.anchor, start));
  const options = { useMaps: true, tags: Tagged.preserve(24) };
  const document = decode(bytes, options);
  const element = document.get("nameSpaces").get(FIELD)[0];
  const content = decode(element.value, options);
  content.set("elementValue", "竄改姓名");
  element.value = encode(content);
  await assert.rejects(verifySlot(modified(encode(document)), f.anchor, start));
  content.set("account", "address");
  element.value = encode(content);
  assert.throws(() => inspectCredential(encode(document)), reason("scope"));
  const token = f.source.bulletin.token;
  await assert.rejects(inspectBulletin({ ...f.source.bulletin, token: token.slice(0, -4) + "AAAA" }, start));
  assert.equal(await fingerprint(f.source.der), f.pin);
});

test("舊狀態、撤銷、過期、狀態回退與時鐘倒退不顯示通過", async () => {
  const f = await fixture();
  const revoked = revoke(f.authority, f.pending.ticket);
  const updated = await inspectBulletin(await publish(revoked, start + 1000), start + 1000);
  checkUpdate(f.source, updated);
  assert.throws(() => checkUpdate(updated, f.source), reason("clock"));
  assert.throws(() => clockWatermark(start, start - 1000), reason("clock"));
  const unrevoked = await inspectBulletin(await publish(f.authority, start + 2000), start + 2000);
  assert.throws(() => checkUpdate(updated, unrevoked), reason("revoked"));
  const latest = { ...f.anchor, bulletin: updated.bulletin };
  await assert.rejects(verifySlot(f.items[0].slot, latest, start + 2000), reason("revoked"));
  const clock = timer();
  clock.advance(2000);
  const { reader, preview } = await round(f, latest, 0, clock);
  await assert.rejects(reader.verify(await preview.release(true, async () => {})), reason("revoked"));
  await assert.rejects(verifySlot(f.items[0].slot, f.anchor, start + DAY), reason("stale"));
  const future = { ...f.anchor, bulletin: await publish(f.authority, start + 7 * DAY) };
  await assert.rejects(verifySlot(f.items[0].slot, future, start + 7 * DAY), reason("expired"));
  const expired = await round(f, f.anchor, 0, clock);
  clock.advance(WINDOW_MS);
  await assert.rejects(expired.preview.release(true, async () => assert.fail()), reason("expired"));
  const failed = await round(f, f.anchor, 0, clock);
  clock.change(-30000);
  await assert.rejects(failed.preview.release(true, async () => assert.fail()), reason("clock"));
});

test("加密檔需同一裝置、正確密語與用途，舊分頁和過期狀態無法提交", async () => {
  const pass = { mode: "passphrase" as const, password: "test synthetic only password" };
  const { lock } = await unlockLocal("holder", pass);
  const content = { value: "synthetic name" };
  const box = await protect(lock, content);
  assert.equal(box.binding.extractable, false);
  assert.deepEqual((await unlockLocal("holder", pass, box)).data, content);
  await assert.rejects(unlockLocal("issuer", pass, box), reason("unlock"));
  await assert.rejects(unlockLocal("holder", { ...pass, password: "a different synthetic test" }, box), reason("unlock"));
  const other = (await unlockLocal("holder", pass)).lock;
  await assert.rejects(unlockLocal("holder", pass, { ...box, binding: other.binding }), reason("unlock"));
  const state = blank();
  const newer = transition(state, state, { wallet: box });
  assert.throws(() => transition(newer, state, { wallet: box }), reason("used"));
});

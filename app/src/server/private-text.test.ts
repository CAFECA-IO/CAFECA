import assert from "node:assert/strict";
import test from "node:test";
import { base64url } from "jose";
import { deviceId, openText, createPrivateDevice, safetyCode, sealText, trustFields } from "@/lib/private-text";
import { memoryStore, origin, participant } from "../test/identity-fixtures";
import { secureAccount } from "./protection";
import {
  blockPrivatePeer, deliveries, privateIndex, prunePrivate, registerPrivateDevice, relayPrivate, retirePrivateDevice, trustPrivatePeer,
} from "./private-text";

async function setup() {
  const s = memoryStore(), a = participant(s, 1), b = participant(s, 2), c = participant(s, 3);
  const pair = [a.id, b.id].sort().join("|");
  s.chatContacts = { [pair]: { a: a.id, b: b.id, source: "invite", createdAt: Date.now() } };
  const enroll = async (x: typeof a) => {
    const keys = await createPrivateDevice();
    await registerPrivateDevice(s, x.actor, origin, keys.public, x.approve("private.enroll", { device: deviceId(keys.public) }));
    return keys;
  };
  const first = await enroll(a), second = await enroll(b);
  function endpoint(x: typeof a) { return privateIndex(s, x.actor).me!; }
  function trust(x: typeof a, y: typeof b) {
    const fields = trustFields(endpoint(x), endpoint(y));
    trustPrivatePeer(s, x.actor, origin, y.address, x.approve("private.trust", fields));
  }
  function accept() {
    trust(a, b);
    trust(b, a);
    return privateIndex(s, a.actor).peers[0].room!;
  }
  return { s, a, b, c, first, second, left: endpoint(a), right: endpoint(b), endpoint, enroll, trust, accept, pair };
}

test("雙方驗證後才可送信，服務只保存密文，只有兩把通訊私鑰可開啟", async () => {
  const { s, a, b, c, first, second, left, right, trust } = await setup();
  assert.equal(first.sign.extractable, false);
  assert.equal(first.decrypt.extractable, false);
  assert.equal(safetyCode(left, right), safetyCode(right, left));
  assert.deepEqual(privateIndex(s, c.actor).peers, []);
  trust(a, b);
  assert.equal(privateIndex(s, a.actor).peers[0].room, null);
  assert.throws(() => deliveries(s, a.actor, b.address, "pending"));
  trust(b, a);
  const room = privateIndex(s, a.actor).peers[0].room!;
  const text = "私下約定星期一見面";
  const signed = await sealText(first, left, right, room, text);
  await relayPrivate(s, a.actor, b.address, room, signed);
  const [m] = deliveries(s, b.actor, a.address, room);
  assert.equal(JSON.stringify(s).includes(text), false);
  assert.equal(Buffer.from(base64url.decode(signed.split(".")[1])).toString("utf8").includes(text), false);
  assert.equal(await openText(first, left, right, room, m), text);
  assert.equal(await openText(second, right, left, room, m), text);
  const stranger = await createPrivateDevice();
  await assert.rejects(openText({ ...stranger, public: first.public }, left, right, room, m));
  await assert.rejects(openText(first, left, right, room, { ...m, sender: right.ref }));
  await assert.rejects(relayPrivate(s, a.actor, b.address, room, signed), /已送達/);
  await assert.rejects(relayPrivate(s, b.actor, a.address, room, signed));
  await assert.rejects(relayPrivate(s, a.actor, b.address, room, text));
  assert.throws(() => deliveries(s, c.actor, b.address, room));
  prunePrivate(s, m.at + 7 * 86400_000);
  assert.deepEqual(deliveries(s, b.actor, a.address, room), []);
});

test("換機使舊安全碼、尚未送出的核准和舊密文失效", async () => {
  const { s, a, b, first, left, right, accept, enroll, endpoint } = await setup();
  const old = accept();
  const proof = a.approve("private.trust", trustFields(left, right));
  const signed = await sealText(first, left, right, old, "待傳");
  retirePrivateDevice(s, b.actor, origin, b.approve("private.remove", { ref: right.ref }));
  await enroll(b);
  assert.notEqual(safetyCode(left, right), safetyCode(left, endpoint(b)));
  assert.throws(() => trustPrivatePeer(s, a.actor, origin, b.address, proof));
  const room = accept();
  await assert.rejects(relayPrivate(s, a.actor, b.address, room, signed));
  assert.throws(() => deliveries(s, a.actor, b.address, old));
});

test("掛失、封鎖與取消同意均關閉讀取，解除封鎖不自動恢復舊對話", async () => {
  for (const loss of [false, true]) {
    const { s, a, b, first, left, right, accept, pair } = await setup();
    const room = accept();
    const signed = await sealText(first, left, right, room, "資料");
    await relayPrivate(s, a.actor, b.address, room, signed);
    if (loss) {
      const backup = participant(s, 1);
      secureAccount(s, backup.actor, origin, "loss", a.keyId, backup.approve("security.loss", { ref: a.keyId }));
      assert.equal(privateIndex(s, backup.actor).me, null);
    } else {
      blockPrivatePeer(s, b.actor, origin, a.address, b.approve("private.block", { peer: a.address }));
      assert.equal(privateIndex(s, a.actor).peers.length, 0);
      delete s.chatBlocks![b.id][a.id];
      assert.equal(privateIndex(s, a.actor).peers[0].room, null);
      await assert.rejects(relayPrivate(s, a.actor, b.address, accept(), signed));
    }
    assert.throws(() => deliveries(s, b.actor, a.address, room));
    assert.equal(s.privateRooms![pair]?.messages.length ?? 0, 0);
  }
});

test("群組成員不能當作已驗證私人聯絡人，不能上傳私鑰或用同一公開點代替兩把金鑰", async () => {
  const { s, a, c, pair, first, trust, b } = await setup();
  s.chatContacts![pair].source = "room";
  assert.throws(() => trust(a, b));
  const device = first.public;
  for (const pub of [{ ...device, sign: { ...device.sign, d: "private" } }, { sign: device.sign, encrypt: device.sign }]) {
    await assert.rejects(registerPrivateDevice(s, c.actor, origin, pub, c.approve("private.enroll", { device: "invalid" })), /公鑰/);
  }
});

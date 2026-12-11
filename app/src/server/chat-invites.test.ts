import { before, test } from "node:test";
import assert from "node:assert/strict";
import { addr, sandbox } from "../test/sandbox";

sandbox();
let update!: typeof import("./store").update;
let ci!: typeof import("./chat-invites");

const A = addr(0xa1), B = addr(0xb2), C = addr(0xc3);
before(async () => {
  ({ update } = await import("./store"));
  ci = await import("./chat-invites");
  await update((s) => {
    s.identities = Object.fromEntries([A, B, C].map((x) => [x.toLowerCase(), { id: x, rootKeyId: "0x00", factoryKind: "v2", createdAt: 1 }])) as never;
  });
});
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));

test("邀請後對方同意：成為聯絡人，才能開聊天室", async () => {
  await rejects(ci.requireContact(A, B), /請先送出邀請/);
  const r = await ci.sendInvite(A, B, "  嗨\u0007  我是 A ");
  assert.equal(r.status, "sent");
  const inB = await ci.chatOverview(B);
  assert.equal(inB.incoming.length, 1);
  assert.equal(inB.incoming[0].note, "嗨 我是 A");
  assert.equal(await ci.pendingInviteCount(B), 1);
  await rejects(ci.sendInvite(A, B), /已經送出邀請/);
  await ci.respondInvite(B, r.invite!, "accept");
  await ci.requireContact(A, B);
  assert.equal((await ci.sendInvite(B, A)).status, "contact");
});

test("拒絕不通知邀請者：仍顯示等待中，取消後進入冷卻期", async () => {
  const r = await ci.sendInvite(A, C);
  await ci.respondInvite(C, r.invite!, "decline");
  const out = await ci.chatOverview(A);
  assert.ok(out.outgoing.some((x) => x.id === r.invite));
  await rejects(ci.sendInvite(A, C), /已經送出邀請/);
  await ci.cancelInvite(A, r.invite!);
  await rejects(ci.sendInvite(A, C), /天後再試/);
});

test("雙方互相邀請：直接成為聯絡人", async () => {
  const D = addr(0xd4), E = addr(0xe5);
  await update((s) => {
    for (const x of [D, E]) s.identities![x.toLowerCase()] = { id: x, rootKeyId: "0x00", factoryKind: "v2", createdAt: 1 } as never;
  });
  await ci.sendInvite(D, E);
  assert.equal((await ci.sendInvite(E, D)).status, "accepted");
  await ci.requireContact(D, E);
});

test("封鎖：邀請者的其他邀請不再顯示，自己也不能邀請對方，解除後恢復", async () => {
  const F = addr(0xf6), G = addr(0x67);
  await update((s) => {
    for (const x of [F, G]) s.identities![x.toLowerCase()] = { id: x, rootKeyId: "0x00", factoryKind: "v2", createdAt: 1 } as never;
  });
  const r = await ci.sendInvite(F, G);
  await ci.respondInvite(G, r.invite!, "block");
  assert.equal((await ci.chatOverview(G)).incoming.length, 0);
  assert.equal((await ci.chatOverview(G)).blocked.length, 1);
  await rejects(ci.sendInvite(G, F), /已封鎖/);
  await ci.unblock(G, F);
  assert.equal((await ci.sendInvite(G, F)).status, "sent");
});

test("不能邀請自己或不存在的身分", async () => {
  await rejects(ci.sendInvite(A, A), /不能邀請自己/);
  await rejects(ci.sendInvite(A, addr(0x999)), /找不到這個身分/);
  await rejects(ci.sendInvite(A, "0x123"), /地址錯誤/);
});

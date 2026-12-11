import { before, test } from "node:test";
import assert from "node:assert/strict";
import { addr, sandbox } from "../test/sandbox";

sandbox();
let read!: typeof import("./store").read;
let update!: typeof import("./store").update;
let ag!: typeof import("./agents");
let ci!: typeof import("./chat-invites");

const U = addr(0x101);
const agent = {
  id: "agt_test", entity: addr(0xe1).toLowerCase(), name: "測試代理", purpose: "測試", scopes: ["notify", "chat"],
  redirectUris: [], secretHash: "00", secretRotatedAt: 1, status: "active", createdAt: 1, createdBy: "test",
} as const;
const conn = (scopes: string[]) => ({ agentId: agent.id, account: U.toLowerCase(), sub: "u_test", scopes, shareHandle: false, emailImportant: false, createdAt: 1, updatedAt: 1, expiresAt: null });
let A!: import("./store").AiAgent;
before(async () => {
  ({ read, update } = await import("./store"));
  ag = await import("./agents");
  ci = await import("./chat-invites");
  await update((s) => {
  s.identities = { [U.toLowerCase()]: { id: U, rootKeyId: "0x00", factoryKind: "v2", createdAt: 1 } } as never;
  s.aiAgents = { [agent.id]: { ...agent, scopes: [...agent.scopes] } } as never;
  s.aiAgentConnections = { [`${agent.id}:${U.toLowerCase()}`]: conn(["notify"]) } as never;
  });
  A = (await read()).aiAgents![agent.id];
});

test("沒有「對話」權限時不能傳訊息、會員也不能回覆", async () => {
  await assert.rejects(ag.agentSendMessage(A, { user_id: "u_test", text: "hi" }), /沒有授權「對話」/);
  await assert.rejects(ag.userSendToAgent(U, agent.id, "hi"), /不能對話/);
  assert.equal((await ag.agentConversation(U, agent.id)).canReply, false);
});

test("智能代理邀請對話，會員同意後取得「對話」權限", async () => {
  await ag.inviteChat(A, { user_id: "u_test", reason: "想和你聊聊" });
  const inv = (await ci.chatOverview(U)).incoming;
  assert.equal(inv.length, 1);
  assert.equal(inv[0].kind, "agent");
  await ci.respondInvite(U, inv[0].id, "accept");
  assert.ok((await read()).aiAgentConnections![`${agent.id}:${U.toLowerCase()}`].scopes.includes("chat"));
});

test("雙向對話：代理傳訊、會員已讀與回覆、代理依 seq 取走回覆", async () => {
  const m = await ag.agentSendMessage(A, { user_id: "u_test", text: "  你好\u0000 " });
  assert.ok(m.message_id.startsWith("msg_"));
  let c = await ag.agentConversation(U, agent.id);
  assert.equal(c.canReply, true);
  const last = c.items.at(-1)!;
  assert.equal(last.kind, "message");
  assert.equal(last.read, false);
  assert.equal(await ag.readAgentMessages(U, agent.id), 1);
  await ag.userSendToAgent(U, agent.id, "收到");
  const got = await ag.agentListMessages(A, { since: 0 });
  assert.equal(got.messages.length, 1);
  assert.equal(got.messages[0].text, "收到");
  assert.equal(got.messages[0].user_id, "u_test");
  assert.equal((await ag.agentListMessages(A, { since: got.next_seq })).messages.length, 0);
  c = await ag.agentConversation(U, agent.id);
  assert.ok(c.items.some((x) => x.kind === "message" && x.from === "user" && x.delivered));
});

test("訊息長度上限與空白訊息", async () => {
  await assert.rejects(ag.agentSendMessage(A, { user_id: "u_test", text: "   " }), /不能空白/);
  await assert.rejects(ag.userSendToAgent(U, agent.id, "x".repeat(ag.QUOTA.chatMax + 1)), /最多/);
});

test("訊息保留 180 天：過期的在下一次寫入時清除", async () => {
  await update((s) => {
    for (const m of Object.values(s.aiAgentMessages!)) m.createdAt -= 181 * 86_400_000;
  });
  await ag.agentSendMessage(A, { user_id: "u_test", text: "新訊息" });
  const left = Object.values((await read()).aiAgentMessages!);
  assert.equal(left.length, 1);
  assert.equal(left[0].text, "新訊息");
});

test("帳號刪除時一併刪除對話訊息", async () => {
  await update((s) => {
    ag.removeAgentData(s, U);
  });
  const s = await read();
  assert.equal(Object.values(s.aiAgentMessages ?? {}).filter((m) => m.account === U.toLowerCase()).length, 0);
});

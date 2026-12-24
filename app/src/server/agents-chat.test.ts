import { before, test } from "node:test";
import assert from "node:assert/strict";
import { connectionFields, inviteFields, type AgentOptions } from "@/lib/agent-consent";
import { addr, sandbox } from "../test/sandbox";

sandbox();
let read!: typeof import("./store").read;
let update!: typeof import("./store").update;
let ag!: typeof import("./agents");
let ci!: typeof import("./chat-invites");

async function approveConnection(me: string, p: AgentOptions) {
  const { origin, participant } = await import("../test/identity-fixtures");
  return update(s => {
    const user = participant(s, Number(BigInt(me)));
    const target = ag.consentTarget(s, s.aiAgents![p.agentId], me);
    return { actor: user.actor, origin, proof: user.approve("agent.connect", connectionFields(target, p)) };
  });
}

async function connect(me: string, p: AgentOptions) {
  const { actor, origin, proof } = await approveConnection(me, p);
  return ag.connectAgent(actor, p, origin, proof);
}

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
  s.entities = { [agent.entity]: {
    verified: { name: "測試機構", ubn: "12345678", txHash: "tx" }, monitor: { status: "ok", lastCheck: Date.now() },
    application: { applicant: U, status: "approved", ubn: "12345678", review: { decision: "approved" }, result: { txHash: "tx" },
      authority: { manageAgents: true, expiresAt: Date.now() + 86400_000 } },
  } } as never;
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
  await assert.rejects(ci.respondInvite(U, inv[0].id, "accept"), /Passkey/);
  const { participant, origin } = await import("../test/identity-fixtures");
  const auth = await update(s => {
    const user = participant(s, 0x101);
    const t = ag.consentTarget(s, A, U);
    return { actor: user.actor, origin, proof: user.approve("agent.chat", inviteFields(t, inv[0].id)) };
  });
  await ci.respondInvite(U, inv[0].id, "accept", auth);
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

test("撤回後再連結沿用原代理代號，兩次換鑰也不會把不同帳戶合併", async () => {
  const oldSession = process.env.SESSION_SECRET;
  const oldAgent = process.env.AGENT_PAIRWISE_KEY;
  const key = agent.id + ":" + U.toLowerCase();
  const other = addr(0x102);
  const request = { agentId: agent.id, scopes: ["notify"] };
  try {
    await update((s) => {
      s.aiAgentConnections![key].revokedAt = Date.now();
    });
    let newSub: string | undefined;
    for (const round of ["a", "b"]) {
      process.env.SESSION_SECRET = round.repeat(64);
      process.env.AGENT_PAIRWISE_KEY = round.repeat(32);
      await connect(U, request);
      await connect(other, request);
      const connections = (await read()).aiAgentConnections!;
      assert.equal(connections[key].sub, "u_test");
      const sub = connections[agent.id + ":" + other.toLowerCase()].sub;
      assert.match(sub, /^u_[\w-]{22}$/);
      assert.notEqual(sub, "u_test");
      newSub ??= sub;
      assert.equal(sub, newSub);
    }
  } finally {
    if (oldSession === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = oldSession;
    if (oldAgent === undefined) delete process.env.AGENT_PAIRWISE_KEY;
    else process.env.AGENT_PAIRWISE_KEY = oldAgent;
  }
});

test("代理用途、權限、有效期或連結版本改變後舊核准失效，同一核准並行送出只成立一次", async () => {
  const p = { agentId: A.id, scopes: ["notify"], days: 30 };
  const { actor, origin, proof } = await approveConnection(U, p);
  const submit = (overrides: Partial<AgentOptions> = {}) => ag.connectAgent(actor, { ...p, ...overrides }, origin, proof);
  await assert.rejects(submit({ scopes: ["chat"] }), /已變更/);
  await assert.rejects(submit({ days: 90 }), /已變更/);
  await update(s => { s.aiAgents![A.id].purpose = "用途改變"; });
  await assert.rejects(submit(), /已變更/);
  await update(s => { s.aiAgents![A.id].purpose = A.purpose; });
  const attempts = await Promise.allSettled([submit(), submit(), submit()]);
  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  const next = await approveConnection(U, p);
  await ag.changeConnection(U, A.id, "revoke");
  await assert.rejects(ag.connectAgent(next.actor, p, next.origin, next.proof), /已變更/);
});

test("撤權、重連、範圍變更及逾期時不可回讀先前的用戶訊息", async () => {
  const p = { agentId: agent.id, scopes: ["chat"] };
  await connect(U, p);
  await ag.userSendToAgent(U, agent.id, "舊訊息");
  await ag.changeConnection(U, agent.id, "revoke");
  assert.deepEqual((await ag.agentListMessages(A, {})).messages, []);
  await assert.rejects(ag.agentListMessages(A, { user_id: "u_test" }), /找不到/);
  await connect(U, p);
  await ag.userSendToAgent(U, agent.id, "新訊息");
  const got = await ag.agentListMessages(A, { since: 0, limit: 1 });
  assert.deepEqual(got.messages.map(x => x.text), ["新訊息"]);
  assert.equal(got.has_more, false);
  const key = agent.id + ":" + U.toLowerCase();
  await update(s => { s.aiAgentConnections![key].scopes = ["notify"]; });
  assert.equal((await ag.agentListMessages(A, {})).messages.length, 0);
  await connect(U, p);
  await ag.userSendToAgent(U, agent.id, "請勿送達");
  await update(s => { s.aiAgentConnections![key].expiresAt = Date.now(); });
  assert.equal((await ag.agentListMessages(A, {})).messages.length, 0);
  await update(s => { s.aiAgents![agent.id].status = "disabled"; });
  await assert.rejects(ag.agentListMessages(A, {}), /暫停/);
});

test("帳號刪除時一併刪除對話訊息", async () => {
  await update((s) => {
    ag.removeAgentData(s, U);
  });
  const s = await read();
  assert.equal(Object.values(s.aiAgentMessages ?? {}).filter((m) => m.account === U.toLowerCase()).length, 0);
});

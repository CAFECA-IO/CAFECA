import assert from "node:assert/strict";
import test from "node:test";
import { authenticator, company, memoryStore, org, origin, participant } from "../test/identity-fixtures";
import { checkSession, invalidateKey, startSession, usableKey } from "./access";
import { checkEvidence, issueAction, takeAction } from "./authorization";
import { secureAccount } from "./protection";
import { saveApplication } from "./entity";
import { decideReview, parseDecision, requestReview } from "./enterprise-review";
import { checkAuthority, grantMandate, liveGrant, revokeMandate } from "./mandate";
import type { Staff } from "./store";

test("同一份核准不能換人、換登入、換站、換用途或變更金額，僅可使用一次", () => {
  const s = memoryStore(), a = participant(s, 1), b = participant(s, 1);
  const fields = { amount: "100" };
  const p = a.approve("document.sign", fields);
  const other = startSession(s, a.address, a.keyId, "other");
  assert.throws(() => startSession(s, a.address, a.keyId, "other"), /使用/);
  for (const actor of [b.actor, other, { ...a.actor, address: org }]) {
    assert.throws(() => takeAction(s, actor, origin, "document.sign", fields, p));
  }
  assert.throws(() => takeAction(s, a.actor, "https://other.test", "document.sign", fields, p));
  assert.throws(() => takeAction(s, a.actor, origin, "document.cancel", fields, p));
  assert.throws(() => takeAction(s, a.actor, origin, "document.sign", { amount: "200" }, p));
  const e = takeAction(s, a.actor, origin, "document.sign", fields, p);
  assert.ok(checkEvidence(e));
  assert.equal(checkEvidence({ ...e, ticket: { ...e.ticket, keyId: b.keyId } }), false);
  assert.throws(() => takeAction(s, a.actor, origin, "document.sign", fields, p), /已使用/);
});

test("逾時、缺少到場或驗證、其他來源或其他憑證都不接受", () => {
  const s = memoryStore(), a = participant(s, 1), b = participant(s, 2);
  const fields = { ref: "A" }, t = issueAction(s, a.actor, origin, "security.logout", fields);
  for (const p of [a.sign(t, 1), a.sign(t, 4), a.sign(t, 5, "https://other.test"), b.sign(t)]) {
    assert.throws(() => takeAction(s, a.actor, origin, "security.logout", fields, p), /Passkey/);
  }
  assert.throws(() => takeAction(s, a.actor, origin, "security.logout", fields, a.sign(t), t.expiresAt));
});

test("遠端登出只影響指定登入，掛失須使用另一把有效憑證並阻擋重登與未完成的核准", () => {
  const s = memoryStore(), a = participant(s, 1), lost = participant(s, 1), b = participant(s, 2);
  const other = startSession(s, lost.address, lost.keyId, "other");
  const p = a.approve("security.logout", { ref: other.sid });
  assert.throws(() => secureAccount(s, b.actor, origin, "logout", other.sid, p));
  secureAccount(s, a.actor, origin, "logout", other.sid, p);
  assert.throws(() => checkSession(s, other));
  assert.ok(checkSession(s, lost.actor));
  const ref = lost.keyId;
  assert.throws(() => secureAccount(s, lost.actor, origin, "loss", ref, lost.approve("security.loss", { ref })), /另一把/);
  const draft = a.approve("document.sign", { ref });
  const agent = { account: a.id, agentId: "agent", chatGrant: "grant" };
  s.aiAgentConnections = { a: agent as never };
  secureAccount(s, a.actor, origin, "loss", ref, a.approve("security.loss", { ref }));
  assert.throws(() => checkSession(s, lost.actor));
  assert.throws(() => startSession(s, a.address, ref, "new"));
  assert.ok(checkSession(s, a.actor));
  assert.ok(s.aiAgentConnections.a.revokedAt);
  assert.equal(agent.chatGrant, undefined);
  assert.throws(() => takeAction(s, a.actor, origin, "document.sign", { ref }, draft));
  delete s.identityKeys![a.id][ref].revokedAt;
  assert.equal(usableKey(s, a.id, ref), null);
});

test("複核決定固定案件、權限與證據，管理員重新出示 Passkey 才可核准一次", () => {
  const s = memoryStore(), { rec, rep } = company(s), pk = authenticator();
  const app = rec.application!;
  app.status = "review";
  delete app.authority;
  const staff = { active: true, id: "staff1", name: "審核員", roles: ["kyc"], passkeys: [pk, rep] } as unknown as Staff;
  s.staff![staff.id] = staff;
  const d = parseDecision({ entity: org, id: app.id, decision: "approved", reference: "case-123", expiresAt: Date.now() + 86400000,
    documentLimit: 500, manageAgents: false });
  const leader = "0x" + "a".repeat(64);
  const c = requestReview(s, staff, origin, d, leader);
  const auth = pk.assertion(c.digest).credential;
  const decide = (decision = d, cred = auth) => decideReview(s, staff, origin, decision, c.nonce, cred, app.gcis!, leader);
  assert.throws(() => decideReview(s, staff, origin, d, c.nonce, auth, app.gcis!, "0x" + "b".repeat(64)), /任期/);
  assert.throws(() => decide({ ...d, manageAgents: true }), /決定/);
  assert.throws(() => decide(d, rep.assertion(c.digest).credential), /獨立憑證/);
  const initial = app.evidenceHash;
  app.evidenceHash = "modified";
  assert.throws(() => decide(), /失效/);
  app.evidenceHash = initial;
  staff.active = false;
  assert.throws(() => decide(), /沒有審核/);
  staff.active = true;
  decide();
  assert.equal(rec.application?.authority?.digest, c.digest);
  assert.throws(() => decide(), /狀態/);
});

test("公司兩個帳戶同一自然人不能互批，超額、停權和過舊的資格查核不能通過", () => {
  const s = memoryStore(), { rep, member, fields, facts, rec } = company(s);
  assert.throws(() => checkAuthority(s, facts, { ...fields, limit: "1001" }));
  assert.throws(() => checkAuthority(s, { ...facts, memberRole: 0 }, fields));
  assert.throws(() => checkAuthority(s, facts, fields, facts.checkedAt + 15000));
  rec.monitor!.status = "suspended";
  assert.throws(() => checkAuthority(s, facts, fields));
  rec.monitor!.status = "ok";
  s.kyc[member.id] = s.kyc[rep.id];
  assert.throws(() => checkAuthority(s, facts, fields), /不同的自然人/);
});

test("代表人委任後，任一方撤銷或失去裝置權限都使委任失效", () => {
  for (const by of ["rep", "member", "loss"]) {
    const s = memoryStore(), { rep, member, fields, facts } = company(s);
    const id = grantMandate(s, rep.actor, origin, fields, rep.approve("company.delegate", fields), facts);
    const g = s.mandates![id];
    assert.equal(liveGrant(s, g), true);
    if (by === "loss") invalidateKey(s, member.address, member.keyId);
    else {
      const a = by === "rep" ? rep : member;
      revokeMandate(s, a.actor, origin, org, id, a.approve("company.revoke", { company: org, id }));
    }
    assert.equal(liveGrant(s, g), false);
  }
});

test("複核人員或代表人掛失可立即停止代表權，續審不會重開既有文件委任與企業代理連結", () => {
  for (const by of ["review", "loss"]) {
    const s = memoryStore(), { rep, member, fields, facts, rec } = company(s), pk = authenticator();
    const app = rec.application!;
    const id = grantMandate(s, rep.actor, origin, fields, rep.approve("company.delegate", fields), facts);
    app.authority!.manageAgents = true;
    s.aiAgents = { bot: { id: "bot", entity: org.toLowerCase(), status: "active" } as never };
    s.aiAgentGrants = { grant: { agentId: "bot" } as never };
    s.aiAgentConnections = { c: { account: member.id, agentId: "bot", chatGrant: "valid" } as never };
    if (by === "review") {
      const staff = { active: true, id: "staff", name: "審核員", roles: ["kyc"], passkeys: [pk] } as unknown as Staff;
      s.staff![staff.id] = staff;
      const d = parseDecision({ entity: org, id: app.id, decision: "revoked", note: "撤回書已核對" });
      const c = requestReview(s, staff, origin, d);
      const run = () => decideReview(s, staff, origin, d, c.nonce, pk.assertion(c.digest).credential, null);
      app.authority!.digest = "another";
      assert.throws(run, /失效/);
      app.authority!.digest = "review";
      run();
      assert.throws(run, /狀態/);
      assert.equal(app.authority!.approval, undefined);
    } else {
      const lost = participant(s, 1);
      secureAccount(s, rep.actor, origin, "loss", lost.keyId, rep.approve("security.loss", { ref: lost.keyId }));
    }
    assert.equal(app.authority!.revocation?.cause, by);
    assert.equal(app.authority!.digest, "review");
    assert.equal(app.review!.decision, "approved");
    assert.equal(liveGrant(s, s.mandates![id]), false);
    assert.throws(() => checkAuthority(s, facts, fields));
    assert.equal(s.aiAgents.bot.status, "disabled");
    assert.equal(s.aiAgents.bot.needsRotation, true);
    assert.equal(s.aiAgentConnections.c.chatGrant, undefined);
    assert.ok(s.aiAgentConnections.c.revokedAt);
    assert.deepEqual(s.aiAgentGrants, {});
    const next = { ...app, id: "new-application", status: "review" as const, authority: undefined, result: undefined };
    saveApplication(s, org, next);
    assert.equal(rec.previousApplications![0].authority!.revocation?.cause, by);
    rec.application = { ...app, id: next.id, authority: { ...app.authority!, revocation: undefined } };
    assert.equal(liveGrant(s, s.mandates![id]), false);
    assert.equal(s.aiAgents.bot.needsRotation, true);
    assert.ok(s.aiAgentConnections.c.revokedAt);
  }
});

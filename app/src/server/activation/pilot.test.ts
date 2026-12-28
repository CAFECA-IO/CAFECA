import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceVersion, requiredChecks } from "@/lib/acceptance";
import { callbacks, soloFixture } from "@/test/pilot";
import { administrators, encode } from "@/test/station";
import { fakeNode } from "@/test/borg-node";
import { read } from "@/server/store";
import { inviteStaff } from "@/server/kyc-review";
import { challengeCredential, confirmClient, domainChallenge, registeredClients } from "@/server/federation/clients";
import { approvalPayload, approvedOperator, decisionRoster, decisionValid, release } from "./approval";
import { activationStatus, approveOperation, previewOperation } from "./console";
import { currentApprover } from "./intent";
import { pilotClient, pilotLimits, pilotOrder, pilotOwner, pilotWallet, verifySoloRoster } from "./pilot";
import { pilotReport, preparePilot } from "./pilot-tools";
import { program } from "./program";
import { hashOf } from "./trust";
import { deployment } from "./contract-policy";

test("限時試辦只承認獨立簽章用途、單一原認領管理員、兩把不同憑證及精確站台，正式站不接受試辦授權", async t => {
  const f = await soloFixture();
  const { site, profile, body, publish, staff, install, roster, first } = f;
  t.mock.method(globalThis, "fetch", fakeNode({ metrics: { base: 0 } }));
  const pilot = body.pilot!;
  const status = await activationStatus(staff);
  assert.ok(status.pilot.ready && status.pilot.eligible && status.pilot.canRequest);
  assert.deepEqual(status.pilot.request, roster);
  assert.equal(status.pilot.credentials.length, 2);
  assert.equal(status.pilot.deadline, body.expires);
  assert.equal(status.roster.length, 1);
  const before = await read();
  assert.throws(() => approvedOperator(before, staff));
  const add = { action: "invite", name: "測試審核", roles: ["review"] };
  await assert.rejects(inviteStaff(first.intent(staff, "staff", add), add));
  assert.throws(() => verifySoloRoster(before, body, { ...staff, passkeys: [staff.passkeys[0]] }));
  assert.throws(() => verifySoloRoster(before, body, { ...staff, passkeys: staff.passkeys.map(k =>
    ({ ...k, qx: staff.passkeys[0].qx, qy: staff.passkeys[0].qy })) }));
  assert.throws(() => verifySoloRoster({ ...before, staff: { ...before.staff, other: { ...staff, id: "other" } } }, body, staff));
  const normal = { ...body };
  delete normal.pilot;
  publish(normal, "release");
  assert.throws(release, /RELEASE_UNVERIFIED/);
  publish(body, "release");
  assert.throws(release, /SIGNATURE_REQUIRED/);
  publish({ ...body, expires: body.issued + 31 * 86_400_000 });
  assert.throws(release, /RELEASE_UNVERIFIED/);
  publish({ ...body, pilot: { ...pilot, origin: "https://other.caloud.tw" } });
  assert.throws(release, /PILOT_SITE_MISMATCH/);
  publish();
  const origin = "https://service.example";
  const settings = ["CAFECA_MODE", "CAFECA_STATION", "PUBLIC_ORIGIN", "CALOUD_ORIGIN"] as const;
  const prior = settings.map(k => process.env[k]!);
  Object.assign(process.env, { CAFECA_MODE: "production", CAFECA_STATION: encode({ ...profile, purpose: "service", origin, rpId: "service.example" }),
    PUBLIC_ORIGIN: origin, CALOUD_ORIGIN: origin });
  assert.throws(release);
  assert.throws(() => preparePilot({ ...profile, purpose: "service" }, roster, f.evidence, f.plans.wallet, f.plans.owner));
  settings.forEach((k, i) => { process.env[k] = prior[i]; });
  process.env.CAFECA_RELEASE = encode({ body, proofs: [site.keys[0].sign("pilot-release", body)] });
  assert.throws(release, /AUTHORITY_REQUIRED/);
  publish();
  await install();
  const s = await read();
  const d = s.activation!.directory!.decision;
  assert.equal(d.author, d.approver);
  assert.notEqual(d.key, d.confirmationKey);
  assert.ok(s.activation!.directory!.installed && s.federation);
  assert.throws(() => decisionRoster({ ...d, confirmationKey: d.key }, body), /PILOT_SECOND_KEY_REQUIRED/);
  const service = { ...normal, operators: [d.operator, hashOf("other")] };
  assert.throws(() => decisionRoster({ ...d, release: hashOf(service) }, service), /SECOND_OPERATOR_REQUIRED/);
  assert.throws(() => decisionValid({ ...s, staff: { [staff.id]: { ...staff, sessionVersion: (staff.sessionVersion ?? 0) + 1 } } }, d, body));
  assert.throws(() => approvedOperator(s, staff));
  assert.throws(() => approvedOperator(s, staff, { action: "challenge", redirect: callbacks[0], login: "A", disclosureRp: "rp" }));
  assert.throws(() => approvedOperator(s, staff, { action: "extra" }));
  process.env.BORG_CHAIN_ID = "1";
  assert.throws(release, /PILOT_POLICY_REQUIRED/);
  process.env.BORG_CHAIN_ID = "28222";
  assert.deepEqual(release(), body);
});

test("既有正式雙人授權維持原簽署條件，不因管理員換成備援憑證自行降級", async t => {
  const { first, second } = await administrators("service");
  t.mock.method(globalThis, "fetch", fakeNode({ metrics: { base: 0 } }));
  process.env.CAFECA_ADMIN_SETUP = "";
  assert.equal(release().isolation, "production-only");
  const status = await activationStatus(first.staff);
  assert.equal(status.pilot.eligible, false);
  assert.equal(status.pilot.request, null);
  assert.equal(status.pilot.deadline, null);
  const candidate = { keys: hashOf("service-keys") };
  const view = await previewOperation("directory", candidate);
  const request = approvalPayload("directory", candidate, view.base, "正式站雙人覆核", null);
  const proposal = await approveOperation(first.primary.intent(first.staff, "activation", request), request);
  assert.ok("pending" in proposal && proposal.pending);
  const confirm = { ...request, proposal: proposal.pending.id };
  await assert.rejects(approveOperation(first.key.intent(first.staff, "activation", confirm), confirm), /SECOND_OPERATOR_REQUIRED/);
  assert.ok((await approveOperation(second.key.intent(second.staff, "activation", confirm), confirm)).approved);
  const d = (await read()).activation!.directory!.decision;
  assert.notEqual(d.author, d.approver);
  assert.equal(d.confirmationKey, undefined);
});

test("兩張工單固定 2/3 治理、29 加 1 筆順序、0.023 BOLT 總額，拒絕換址或覆蓋費用", async () => {
  const { body, profile, evidence, plans, roster } = await soloFixture();
  const p = body.pilot!;
  const limits = pilotLimits(p);
  assert.deepEqual(limits.orders.map(x => [x.nonce, x.count]), [[0, 29], [29, 1]]);
  assert.equal(limits.maximum, "22055820050000000");
  assert.equal(limits.remaining, "944179950000000");
  const make = (adjustment: object) => preparePilot(profile, roster, { ...evidence, ...adjustment }, plans.wallet, plans.owner);
  assert.doesNotThrow(() => make({ callbacks: [] }));
  for (const changed of [
    { scopes: ["openid receipt"] }, { scopes: ["openid", "openid l2 pairwise_id"] }, { callbacks: [callbacks[0]] },
    { callbacks: [callbacks[0], callbacks[0]] }, { callbacks: [callbacks[0], callbacks[1] + "?state=data"] },
    { callbacks: [callbacks[0], "https://localhost/callback"] }, { callbacks: [callbacks[0], profile.origin + "/callback"] },
  ]) assert.throws(() => make(changed));
  const mutate = (diff: object) => preparePilot(profile, roster, evidence,
    { ...plans.wallet, plan: { ...plans.wallet.plan, ...diff } }, plans.owner);
  assert.throws(() => mutate({ maximum: "23000000000000000" }), /PILOT_BUDGET_OR_COUNCIL/);
  assert.throws(() => mutate({ nonce: 1 }), /PILOT_BUDGET_OR_COUNCIL/);
  assert.throws(() => mutate({ maxFee: "60000000", maximum: "23909768000000000" }), /PILOT_BUDGET_OR_COUNCIL/);
  assert.throws(() => mutate({ roles: { ...plans.wallet.plan.roles, threshold: 3 } }), /PILOT_BUDGET_OR_COUNCIL/);
  const a = program(p.wallet, p.chainId), b = program(p.owner, p.chainId);
  pilotOrder(p, a, 0);
  pilotOrder(p, b, 1);
  assert.throws(() => pilotOrder(p, a, 1));
  assert.throws(() => pilotOrder(p, b, 0));
  assert.throws(() => pilotOrder(p, program({ ...p.wallet, nonce: 5 }, p.chainId), 0));
  const d = deployment({ ...a.wallet, chainId: p.chainId, genesisHash: p.genesis, startBlock: 3 }, p.chainId);
  pilotWallet(p, d, p.wallet.roles);
  assert.throws(() => pilotWallet(p, { ...d, factory3: d.factory }, p.wallet.roles));
  pilotOwner(p, b.ownerFactory!);
  assert.throws(() => pilotOwner(p, p.wallet.roles.deployer));
});

test("登記用戶端需核准的回呼、同一版本 DNS 挑戰及另一把已驗證管理憑證", async () => {
  const { body, staff, first, backup, install } = await soloFixture();
  await install();
  const request = { action: "challenge", name: "試辦甲", redirect: callbacks[0], login: "A", evidence: "approved-1" };
  const initiator = { key: hashOf(first.credentialId), release: hashOf(body) };
  const other = hashOf(backup.credentialId);
  const challenge = domainChallenge(staff.id, request, undefined, undefined, initiator);
  assert.equal(challengeCredential(challenge.proof, staff.id), initiator.key);
  const resolver = async () => [[challenge.value]];
  const confirm = (key: typeof first, scope: string) => {
    const payload = { action: "confirm", proof: challenge.proof };
    const intent = key.intent(staff, scope, payload);
    return (s: Awaited<ReturnType<typeof read>>) => currentApprover(s, intent, scope, payload);
  };
  await assert.rejects(confirmClient(staff.id, challenge.proof, resolver, confirm(first, "client"), initiator.key));
  await assert.rejects(confirmClient(staff.id, challenge.proof, resolver, confirm(backup, "borg"), other));
  await confirmClient(staff.id, challenge.proof, resolver, confirm(backup, "client"), other);
  const list = await registeredClients();
  assert.equal(list.clients.length, 1);
  assert.deepEqual(list.pilot?.callbacks, callbacks);
  assert.throws(() => pilotClient(body.pilot!, { ...request, redirect: "https://other.cafeca.io/callback" }));
  assert.throws(() => pilotClient(body.pilot!, { ...request, login: "B" }));
  assert.throws(() => pilotClient(body.pilot!, { ...request, disclosureRp: "rp" }));
});

test("新版本只允許重提同一份尚未安裝的私密目錄，先前決議直接失效", async t => {
  const { approve, body, publish, staff } = await soloFixture();
  t.mock.method(globalThis, "fetch", fakeNode({ metrics: { base: 0 } }));
  const candidate = { keys: hashOf("pending-slot") };
  const original = await approve("directory", candidate);
  await assert.rejects(previewOperation("directory", candidate), /DIRECTORY_NOT_EMPTY/);
  assert.equal((await activationStatus(staff)).directory.retry, false);
  publish({ ...body, restore: hashOf("new-restoration") });
  assert.equal((await activationStatus(staff)).directory.retry, true);
  await assert.rejects(previewOperation("directory", { keys: hashOf("someone-else") }), /DIRECTORY_NOT_EMPTY/);
  const next = await approve("directory", candidate);
  assert.notEqual(original, next);
  assert.equal((await activationStatus(staff)).directory.retry, false);
  assert.ok(!(await read()).federation);
});

test("SDK 與逐項案例必須同輪，缺件、重複摘要、失敗件數與額外欄位皆不產生可簽報告", () => {
  const scope = "openid", run = "synthetic-test";
  const checks = { issuer: 2, endpoints: 2, currentKey: 2, httpsCallbacks: 2, consent: 8, deny: 2, sameAccount: 2,
    accountsDistinct: 6, sitesDistinct: 3, claimAllowlist: 8 };
  const outstanding = requiredChecks(scope).filter(k => !Object.hasOwn(checks, k));
  const context = hashOf(["context", run]);
  const sdk = { version: acceptanceVersion, checks, outstanding, run, context };
  const evidence = Object.fromEntries(outstanding.map(k => [k, { passed: 2, failed: 0, digest: hashOf([run, k]) }]));
  const manual = { run, scope, evidence, sdkDigest: hashOf(sdk) };
  assert.equal(Object.keys(pilotReport(scope, run, context, sdk, manual).checks).length, 32);
  assert.throws(() => pilotReport(scope, "previous", context, sdk, manual));
  assert.throws(() => pilotReport(scope, run, context, sdk, { ...manual, scope: "openid l2" }));
  assert.throws(() => pilotReport(scope, run, context, sdk, { ...manual, evidence: {} }));
  assert.throws(() => pilotReport(scope, run, context, sdk, { ...manual, evidence: { ...evidence, wrongScope: evidence.wrongNonce } }));
  assert.throws(() => pilotReport(scope, run, context, sdk, { ...manual, evidence: { ...evidence, wrongScope: { ...evidence.wrongScope, failed: 1 } } }));
  assert.throws(() => pilotReport(scope, run, context, { ...sdk, account: "hidden" }, manual));
  const bad = { ...sdk, checks: { ...checks, deny: 1 } };
  assert.throws(() => pilotReport(scope, run, context, bad, { ...manual, sdkDigest: hashOf(bad) }));
});

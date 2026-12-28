import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, symlinkSync, writeFileSync, unlinkSync } from "node:fs";
import { deliveryState, publishDelivery, resolveDelivery } from "@/server/activation/delivery";
import { fakeNode } from "@/test/borg-node";
import { soloFixture } from "@/test/pilot";
import { activationStatus, approveOperation, previewOperation } from "@/server/activation/console";
import { approvalPayload } from "@/server/activation/approval";
import { program } from "@/server/activation/program";
import { hashOf } from "@/server/activation/trust";
import { BORG_NODE } from "@/server/borg-node";
import { alternatives, balanceText, bolt, canReview, nextTask, type Status } from "./workflow";
import { checkPreview, contentDigest, readProof } from "./proof";

const task = (state: Status) => {
  const t = nextTask(state);
  return [t.phase, t.action === "approve" ? t.topic : t.action].join("/");
};

test("試辦開站逐步顯示管理前置條件、目錄、工單、收據、重啟、掃描、讀回、主人及驗收，不把核准當成鏈上結果", async t => {
  const f = await soloFixture();
  const fake = fakeNode({ metrics: { base: 0 } });
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === BORG_NODE.metrics) return fake(url, init);
    assert.equal(new URL(String(url)).href, new URL(BORG_NODE.rpc).href);
    const request = JSON.parse(String(init?.body));
    if (Array.isArray(request)) return fake(url, init);
    const { id, method } = request;
    const result = method === "eth_getTransactionCount" ? "0x0" :
      method === "eth_getBalance" ? "0x1000000000000000000" : method === "eth_getCode" ? "0x" : null;
    assert.ok(result, method);
    return Response.json({ id, jsonrpc: "2.0", result });
  });
  const status = () => activationStatus(f.staff);
  const before = await status();
  assert.equal(task(before), "directory/directory");
  assert.equal(task({ ...before, release: null, pilot: { ...before.pilot, active: false, ready: false } }), "access/grant");
  assert.equal(task({ ...before, pilot: { ...before.pilot, credentials: ["one"] } }), "access/staff");
  for (const change of [{ audit: { ...before.audit, ok: false } }, { claimed: false }, { setupRemoved: false }, { locked: true }]) {
    const d = { ...before, ...change };
    assert.equal(task(d), "access/wait");
    assert.deepEqual(alternatives(d, nextTask(d)), []);
    assert.ok(!canReview(d));
  }
  const dual = { ...before, pilot: { ...before.pilot, eligible: false, active: false, ready: false } };
  assert.equal(task(dual), "access/staff");
  assert.equal(canReview(dual), false);
  dual.roster = [...dual.roster, { ...dual.roster[0], id: "second", approved: false }];
  assert.equal(task(dual), "access/wait");
  dual.roster[1].approved = true;
  assert.equal(task(dual), "directory/directory");
  assert.deepEqual(alternatives(dual, nextTask(dual)), ["import", "deploy", "borg"]);
  assert.deepEqual(alternatives(before, nextTask(before)), []);
  assert.equal(task({ ...before, directory: { ...before.directory, operation: "pending" } }), "directory/wait");
  await f.install();
  const fresh = await status();
  assert.equal(task(fresh), "wallet/deploy");
  assert.deepEqual(alternatives(fresh, nextTask(fresh)), ["import"]);
  const live = { ...fresh, web: { kind: "wallet", phase: "review", confirmed: 0, total: 29, at: Date.now(), digest: null,
    issue: "none" } } as const;
  const named = { ...live, purpose: "service" as const, pilot: { ...dual.pilot },
    individual: { ...live.individual, active: true, ready: true } };
  for (const site of [live, named]) {
    const notReady = nextTask({ ...site, release: null });
    assert.equal(notReady.action, "service");
    assert.equal(notReady.title, "等待開站授權");
    assert(!/第二位|交給|匯出/.test(notReady.hint));
    assert.equal(task(site), "wallet/deploy");
    assert.deepEqual(alternatives(site, nextTask(site)), []);
    for (const [phase, title] of [["offline", "離線"], ["sending", "正在部署"], ["signing", "正在簽署"],
      ["checking", "核對部署結果"], ["stopped", "暫停"]] as const) {
      const step = nextTask({ ...site, web: { ...site.web, phase } });
      assert.ok(step.action === "service" && step.title.includes(title));
    }
    const receipt = nextTask({ ...site, web: { ...site.web, phase: "stopped", issue: "receipt" } });
    assert.ok(receipt.action === "service" && receipt.hint.includes("不會重送"));
    assert.equal(task({ ...site, web: { ...site.web, phase: "resume", confirmed: 7 } }), "wallet/deploy");
    assert.equal(task({ ...site, web: { ...site.web, phase: "import", confirmed: 29 } }), "wallet/import");
    const owner = { ...site, contracts: { ...site.contracts, status: "enabled" }, web: { ...site.web, kind: "owner", total: 1 } } as const;
    assert.equal(task(owner), "owner/deploy");
    assert.equal(task({ ...owner, web: { ...owner.web, phase: "import", confirmed: 1 } }), "owner/borg");
    // Info: (20261228 - Luphia) 工作程序完成或已退出，都要以站台實際啟用的設定為準。
    assert.equal(task({ ...owner, web: { ...owner.web, phase: "complete" } }), "owner/service");
    const done = { ...owner, ownerReady: true, web: { ...owner.web, phase: "offline" } } as const;
    for (const callbacks of [[], ["https://a.example/cb", "https://b.example/cb"]]) {
      const step = nextTask({ ...done, pilot: { ...done.pilot, callbacks } });
      assert.equal(step.action, done.pilot.active && callbacks.length !== 2 ? "wait" : "clients");
      assert.equal(step.title, "合約部署與設定已完成");
      assert.match(step.hint, /關閉頁面/);
    }
  }
  const formal = { ...dual, directory: fresh.directory };
  assert.equal(task(formal), "wallet/import");
  assert.equal(task({ ...formal, lastOrderKind: "owner" }), "owner/borg");
  const offline = { ...fresh, stable: { ...fresh.stable, ready: false } };
  assert.equal(task(offline), "wallet/sync");
  assert.deepEqual(alternatives(offline, nextTask(offline)), []);
  for (const [status, text] of [["wrong-chain", "不符"], ["disconnected", "斷線"], ["unavailable", "無法讀取"]] as const) {
    const step = nextTask({ ...offline, node: { source: "project", status } });
    assert.ok(step.action === "sync" && step.title.includes(text));
  }
  const incomplete = nextTask({ ...offline, node: { source: "project", status: "ready", historyBase: 100 } });
  assert.ok(incomplete.action === "sync" && incomplete.hint.includes("100"));
  const { chainId, genesis } = BORG_NODE;
  const plan = f.plans.wallet.plan;
  const body = { anchor: f.site.anchor, release: hashOf(f.body), revision: 0, chainId, genesis, issued: Date.now(),
    expires: Date.now() + 3_600_000, plan, digest: program(plan, chainId).digest, completed: [] };
  const candidate = { body, proofs: [f.contract.sign("deployment", body)] };
  const file = (input: unknown) => new File([JSON.stringify(input, null, 2)], "renamed.json");
  for (const topic of ["deploy", "import", "borg"] as const) await assert.rejects(readProof(file(candidate), topic, fresh), /CAFECA/);
  await assert.rejects(readProof(file(candidate), "pilot", fresh), /測試證明/);
  const trialReport = { ...candidate, body: { anchor: body.anchor, release: body.release, expires: body.expires,
    parties: [], testers: [], target: null } };
  assert.equal(await contentDigest(await readProof(file(trialReport), "pilot", fresh)), hashOf(trialReport));
  await assert.rejects(readProof(file({ ...trialReport, body: { ...trialReport.body, privateKey: "synthetic" } }), "pilot", fresh), /金鑰/);
  mkdirSync("deployment-inbox", { mode: 0o700 });
  assert.equal(deliveryState("wallet", f.body).state, "waiting");
  const stale = { ...body, issued: Date.now() - 61_000, expires: Date.now() - 1000 };
  writeFileSync("deployment-inbox/wallet.json", JSON.stringify({ body: stale, proofs: [f.contract.sign("deployment", stale)] }),
    { mode: 0o600 });
  assert.equal(deliveryState("wallet", f.body).state, "expired");
  assert.throws(() => resolveDelivery({ topic: "deploy", candidate }));
  assert.throws(() => publishDelivery("owner", candidate, f.body));
  assert.throws(() => publishDelivery("wallet", { ...candidate, body: { ...body, digest: hashOf("altered") } }, f.body));
  const { reference } = publishDelivery("wallet", candidate, f.body);
  assert.deepEqual(reference, { slot: "wallet", digest: hashOf(candidate) });
  assert.deepEqual(publishDelivery("wallet", candidate, f.body).reference, reference);
  assert.equal((await status()).deliveries.wallet?.state, "ready");
  assert.deepEqual(resolveDelivery({ topic: "deploy", candidate: reference }).candidate, candidate);
  assert.throws(() => resolveDelivery({ topic: "deploy", candidate: { ...reference, digest: hashOf("other") } }));
  assert.throws(() => resolveDelivery({ topic: "import", candidate: reference }));
  assert.throws(() => resolveDelivery({ topic: "deploy", candidate: { ...reference, slot: "../wallet" } }));
  writeFileSync("deployment-inbox/wallet.json.pending", "stopped");
  assert.equal(deliveryState("wallet", f.body).state, "invalid");
  unlinkSync("deployment-inbox/wallet.json.pending");
  symlinkSync("wallet.json", "deployment-inbox/owner.json");
  assert.equal(deliveryState("owner", f.body).state, "invalid");
  const view = await previewOperation("deploy", candidate);
  assert.equal(view.execution?.count, 29);
  assert.equal(view.execution?.principal, "20000000000000000");
  assert.equal(bolt(view.execution!.maximum), "0.021954884");
  assert.equal(bolt(view.execution!.fees), "0.001954884");
  assert.equal(bolt("1"), "0.000000000000000001");
  assert.equal(bolt("0"), "0");
  assert.equal(balanceText("1"), "小於 0.000001");
  assert.equal(balanceText("10000000000000000001"), "約 10");
  assert.equal(balanceText("9300000000000000000000"), "9300");
  assert.equal(balanceText("3255350050000000000"), "約 3.25535");
  const proposal = approvalPayload("deploy", candidate, view.base, "試辦站工單核對", null);
  const first = await approveOperation(f.first.intent(f.staff, "activation", proposal), proposal);
  assert.ok("pending" in first && first.pending);
  const pending = await status();
  assert.equal(task(pending), "wallet/deploy");
  checkPreview(view, "deploy", hashOf(candidate), pending.pending[0]);
  assert.throws(() => checkPreview(view, "deploy", hashOf("diff"), pending.pending[0]));
  assert.throws(() => checkPreview({ ...view, execution: undefined }, "deploy", hashOf(candidate), pending.pending[0]));
  assert.throws(() => checkPreview(view, "deploy", hashOf(candidate), { ...pending.pending[0], base: hashOf("diff") }));
  const confirm = { ...proposal, proposal: first.pending.id };
  await approveOperation(f.backup.intent(f.staff, "activation", confirm), confirm);
  const approved = await status();
  assert.ok(approved.order);
  assert.equal(task(approved), "wallet/import");
  assert.deepEqual(alternatives(approved, nextTask(approved)), []);
  const expired = { ...approved, order: null };
  assert.equal(task(expired), "wallet/import");
  assert.deepEqual(alternatives(expired, nextTask(expired)), ["deploy"]);
  const wallet = { ...expired, contracts: { ...expired.contracts, status: "loading", revision: 1 } };
  for (const [status, name] of Object.entries({ loading: "reload", stale: "import", scanning: "scan", readback: "readback" })) {
    assert.equal(task({ ...wallet, contracts: { ...wallet.contracts, status } }), "wallet/" + name);
  }
  wallet.contracts.status = "enabled";
  wallet.contracts.wallet = true;
  assert.equal(task(wallet), "owner/deploy");
  assert.equal(task({ ...wallet, lastOrderKind: "owner" }), "owner/borg");
  assert.equal(task({ ...wallet, owner: "previous" }), "owner/borg");
  const owner = { ...wallet, ownerReady: true };
  assert.equal(task(owner), "acceptance/clients");
  assert.equal(task({ ...owner, pilot: { ...owner.pilot, callbacks: [] } }), "acceptance/wait");
  const trial = { ...owner, clients: ["one", "two"].map(id => ({
    id, name: id, origin: "https://" + id + ".example", revision: 1, expires: Date.now() + 10_000, expired: false,
    options: [{ scope: "openid", binding: id, status: "closed", passed: 0, expires: Date.now() + 10_000,
      report: undefined, pilot: "", progress: { ready: false, cancelled: 0, total: 0, distinct: 0 } }],
  })) };
  assert.equal(task(trial), "acceptance/pilot");
  for (const c of trial.clients) Object.assign(c.options[0], { pilot: "run", status: "trial" });
  assert.equal(task(trial), "acceptance/trial");
  for (const c of trial.clients) c.options[0].progress.ready = true;
  assert.equal(task(trial), "acceptance/private");
  trial.clients[0].options[0].passed = 32;
  assert.equal(task(trial), "acceptance/private");
  trial.clients[1].options[0].passed = 32;
  assert.equal(task(trial), "acceptance/done");
  trial.clients[0].expired = true;
  assert.equal(task(trial), "acceptance/clients");
});

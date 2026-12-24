import assert from "node:assert/strict";
import { test } from "node:test";

// Info: (20261222 - Luphia) 純記憶體的單筆預算決策範例。所有人物、服務、時間與計量均為合成資料。
// Info: (20261222 - Luphia) 不連線、不簽章、不執行交易。事件依序判定，不模擬資料庫交易或鏈上共識。
const DAY = 86_400;
const START = Date.parse("2027-01-01T09:00:00+08:00") / 1000;
const JOB_SECONDS = 900;
const UNIT = 10n ** 16n;
const rules = Object.freeze({
  tenant: "org-A", grant: "grant-1", version: 1, agent: "reader-1", tool: "summarize",
  service: "summary-v1", provider: "provider-A", recipient: "settlement-A",
  workspace: "articles-A", source: "approved-folder", settlement: "service-budget-v1",
  network: "simulated", asset: "BOLT", tariff: "fixed-v1", funding: "isolated-A",
  metering: "independent-A", price: UNIT, sponsor: "platform-gas", delegation: false,
});
const limit = Object.freeze({ total: 300n * UNIT, rolling: 100n * UNIT, once: 25n * UNIT, count: 10, end: START + 7 * DAY });
const request = (id, units = 15, at = START, order = id) => ({
  ...rules, id, order, units, quotedAt: at, quoteEnd: at + 90, quote: "quote-" + id,
});
const usage = (id, units, measuredAt = START, order = id) => ({
  id, order, receipt: "usage-" + id, quote: "quote-" + id, units, measuredAt, service: rules.service,
  grant: rules.grant, metering: rules.metering, recipient: rules.recipient,
});
const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => Object.hasOwn(b, k) && b[k] === v);
const positive = n => Number.isSafeInteger(n) && n > 0;
const requireRule = (v, code) => { if (!v) throw new Error(code); };

function example() {
  const rows = new Map();
  const receipts = new Set();
  const orders = new Set();
  let status = "active";
  let now = START;
  let cutoff = limit.end;
  const advance = time => {
    requireRule(Number.isSafeInteger(time) && time >= now, "INVALID_CLOCK");
    now = time;
  };
  const cancel = x => {
    orders.delete(x.request.order);
    x.state = "cancelled";
  };
  const outstanding = x => x.state === "reserved" || x.state === "started" || x.state === "disputed";
  function balance() {
    let paid = 0n, held = 0n, recent = 0n, count = 0;
    for (const x of rows.values()) {
      if (x.at > now - DAY) count++;
      if (outstanding(x)) held += x.cap;
      if (x.state === "settled") {
        paid += x.cost;
        if (x.settledAt > now - DAY) recent += x.cost;
      }
    }
    const total = limit.total - paid - held;
    const rolling = limit.rolling - recent - held;
    return { paid, held, total, rolling, count, active: status === "active" && now < limit.end };
  }
  function authorize(q, context) {
    requireRule(now < limit.end && status === "active", "STOPPED");
    requireRule(context && Object.keys(allowed).every(k => context[k] === true), "PREREQUISITE");
    requireRule(q.version === rules.version && Object.entries(rules).every(([k, v]) => q[k] === v), "SCOPE");
    requireRule(positive(q.quotedAt) && q.quotedAt >= START && q.quotedAt <= now &&
      q.quoteEnd === q.quotedAt + 90 && now < q.quoteEnd && q.quote === "quote-" + q.id, "QUOTE");
    requireRule(typeof q.id === "string" && /^[a-z0-9-]{1,32}$/.test(q.id) &&
      typeof q.order === "string" && /^[a-z0-9-]{1,32}$/.test(q.order) &&
      positive(q.units) && same(q, request(q.id, q.units, q.quotedAt, q.order)), "INVALID");
  }
  function reserve(q, context) {
    const old = rows.get(q.id);
    if (old) {
      requireRule(same(q, old.request), "CONFLICT");
      return old.state;
    }
    authorize(q, context);
    requireRule(!orders.has(q.order), "DUPLICATE_ORDER");
    const cap = BigInt(q.units) * rules.price;
    const b = balance();
    requireRule(cap <= limit.once, "PER_JOB");
    requireRule(cap <= b.rolling && b.count < limit.count, "ROLLING");
    requireRule(cap <= b.total, "BUDGET");
    orders.add(q.order);
    rows.set(q.id, { request: Object.freeze({ ...q }), cap, at: now, state: "reserved" });
    return "reserved";
  }
  function start(id, context) {
    const x = rows.get(id);
    requireRule(x?.state === "reserved", "NOT_RESERVED");
    authorize(x.request, context);
    x.startedAt = now;
    x.state = "started";
  }
  function settle(proof, check) {
    const x = rows.get(proof.id);
    if (x?.state === "settled") {
      requireRule(same(proof, x.proof), "CONFLICT");
      return "already-recorded";
    }
    requireRule(x?.state === "started", "NOT_STARTED");
    requireRule(check && Object.keys(verified).every(k => check[k] === true), "REVIEW");
    requireRule(positive(proof.measuredAt) && proof.measuredAt >= x.startedAt && proof.measuredAt <= now &&
      proof.measuredAt < Math.min(cutoff, x.startedAt + JOB_SECONDS) && now < x.startedAt + DAY, "WINDOW");
    requireRule(positive(proof.units) && proof.units <= x.request.units &&
      same(proof, usage(proof.id, proof.units, proof.measuredAt, x.request.order)) && !receipts.has(proof.receipt), "EVIDENCE");
    x.cost = BigInt(proof.units) * rules.price;
    x.proof = Object.freeze({ ...proof });
    x.settledAt = now;
    x.state = "settled";
    receipts.add(proof.receipt);
    return "recorded";
  }
  function stop(reason) {
    requireRule(["paused", "revoked"].includes(reason) && status !== "revoked", "STOPPED");
    cutoff = Math.min(cutoff, now);
    status = reason;
    for (const x of rows.values()) if (x.state === "reserved") cancel(x);
  }
  function reconcile(id, outcome) {
    const x = rows.get(id);
    requireRule(x && outstanding(x) && ["confirmed-unused", "unknown", "disputed"].includes(outcome), "INVALID");
    if (outcome === "confirmed-unused") cancel(x);
    if (outcome === "disputed" || outcome === "unknown") x.state = "disputed";
  }
  return { advance, balance, reserve, start, settle, stop, reconcile };
}

// Info: (20261222 - Luphia) 布林值代替獨立驗證服務的結果。真實服務不得接受請求方自行填入的結果。
const verified = Object.freeze({
  locked: true, providerReceipt: true, metered: true, delivered: true, matchesOrder: true, payoutAllowed: true,
});
const allowed = Object.freeze({
  finalized: true, authority: true, dataGrant: true, providerApproved: true,
  sponsorAvailable: true, withinParentBudget: true, termsAccepted: true, quoteVerified: true, orderVerified: true,
});
function complete(b, id, units, now = START) {
  b.reserve(request(id, units, now), allowed);
  b.start(id, allowed);
  b.settle(usage(id, units, now), verified);
}

function workedExample() {
  const b = example();
  for (let i = 0; i < 4; i++) complete(b, "past-" + i, 20);
  const t = START + DAY;
  b.advance(t);
  for (let i = 0; i < 3; i++) complete(b, "today-" + i, 20, t);
  b.reserve(request("pending", 20, t), allowed);
  b.start("pending", allowed);
  return { b, t };
}

test("一筆 0.15 BOLT 的自動支出，總餘額與近 24 小時餘額分開", () => {
  const { b, t } = workedExample();
  assert.deepEqual(b.balance(), {
    paid: 140n * UNIT, held: 20n * UNIT, total: 140n * UNIT, rolling: 20n * UNIT, count: 4, active: true,
  });
  assert.throws(() => b.reserve(request("large", 25, t), allowed), /ROLLING/);
  complete(b, "summary", 15, t);
  assert.deepEqual(b.balance(), {
    paid: 155n * UNIT, held: 20n * UNIT, total: 125n * UNIT, rolling: 5n * UNIT, count: 5, active: true,
  });
});

test("用途、服務、收款方、團隊、代理、預算來源與費率皆不可替換", () => {
  const b = example();
  for (const [k, v] of Object.entries(rules)) {
    const other = typeof v === "number" ? 2 : typeof v === "bigint" ? v + 1n : v === false ? true : "other";
    assert.throws(() => b.reserve({ ...request("x"), [k]: other }, allowed), /SCOPE/, k);
  }
  assert.throws(() => b.reserve({ ...request("x"), extraCall: true }, allowed), /INVALID/);
  assert.equal(b.balance().held, 0n);
});

test("限額使用整數，拒絕零值、負數、小數、字串、非有限值與超限", () => {
  const b = example();
  for (const n of [0, -1, 0.1, NaN, Infinity, null, "4", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => b.reserve(request("x", n), allowed), /INVALID/);
  }
  assert.throws(() => b.reserve(request("a b", 1), allowed), /INVALID/);
  assert.throws(() => b.reserve(request("x", 26), allowed), /PER_JOB/);
  complete(b, "x", 25);
  assert.equal(b.balance().paid, limit.once);
});

test("來源、權限、資料分享、服務商、費用及母預算均須在保留與開工時重查", () => {
  for (const k of Object.keys(allowed)) {
    const b = example();
    for (const v of [false, undefined, "yes"]) {
      assert.throws(() => b.reserve(request("job"), { ...allowed, [k]: v }), /PREREQUISITE/, k);
    }
    b.reserve(request("job"), allowed);
    assert.throws(() => b.start("job", { ...allowed, [k]: false }), /PREREQUISITE/, k);
    assert.throws(() => b.settle(usage("job", 1), verified), /NOT_STARTED/);
    b.reconcile("job", "confirmed-unused");
    assert.equal(b.balance().held, 0n);
  }
});

test("報價時間、截止邊界及識別必須一致，時鐘不得倒退", () => {
  const b = example();
  assert.throws(() => b.reserve(request("future", 1, START + 1), allowed), /QUOTE/);
  assert.throws(() => b.reserve({ ...request("x"), quoteEnd: START + 91 }, allowed), /QUOTE/);
  assert.throws(() => b.reserve({ ...request("x"), quote: "quote-y" }, allowed), /QUOTE/);
  b.reserve(request("x"), allowed);
  b.advance(START + 90);
  assert.throws(() => b.start("x", allowed), /QUOTE/);
  assert.throws(() => b.reserve(request("y"), allowed), /QUOTE/);
  assert.throws(() => b.advance(START), /INVALID_CLOCK/);
  b.reconcile("x", "confirmed-unused");
  assert.equal(b.balance().total, limit.total);
});

test("重送只回傳先前結果，同編號不同內容及重複開工均拒絕", () => {
  const b = example();
  const q = request("job");
  assert.equal(b.reserve(q, allowed), "reserved");
  assert.equal(b.reserve(q, allowed), "reserved");
  assert.throws(() => b.reserve({ ...q, units: 3 }, allowed), /CONFLICT/);
  b.start(q.id, allowed);
  assert.throws(() => b.start(q.id, allowed), /NOT_RESERVED/);
  assert.equal(b.reserve(q, allowed), "started");
  assert.equal(b.settle(usage(q.id, 9), verified), "recorded");
  assert.equal(b.settle(usage(q.id, 9), verified), "already-recorded");
  assert.throws(() => b.settle(usage(q.id, 10), verified), /CONFLICT/);
  assert.equal(b.reserve(q, allowed), "settled");
  assert.equal(b.balance().count, 1);
  assert.equal(b.balance().paid, 9n * UNIT);
  assert.equal(b.balance().held, 0n);
  assert.equal(b.balance().total, 291n * UNIT);
});

test("兩筆競逐最後額度，依兩種提交順序各只保留一次", () => {
  for (const [first, second] of [["a", "b"], ["b", "a"]]) {
    const { b, t } = workedExample();
    b.reserve(request(first, 20, t), allowed);
    assert.throws(() => b.reserve(request(second, 1, t), allowed), /ROLLING/);
    assert.equal(b.balance().rolling, 0n);
    assert.equal(b.balance().held, 40n * UNIT);
  }
});

test("保留跨日仍佔額度，結算時間起算最近 24 小時的實付金額", () => {
  const b = example();
  b.reserve(request("x", 25), allowed);
  b.start("x", allowed);
  b.reserve(request("y", 20), allowed);
  b.start("y", allowed);
  b.advance(START + 60);
  b.settle(usage("x", 22, START + 10), verified);
  b.advance(START + DAY);
  assert.equal(b.balance().count, 0);
  assert.equal(b.balance().rolling, 58n * UNIT);
  b.advance(START + DAY + 60);
  assert.equal(b.balance().rolling, 80n * UNIT);
  assert.equal(b.balance().total, 258n * UNIT);
  assert.throws(() => b.settle(usage("y", 10), verified), /WINDOW/);
  b.reconcile("y", "disputed");
  assert.equal(b.balance().held, 20n * UNIT);
});

test("小額拆單仍受頻率限制，取消不重設次數", () => {
  const b = example();
  for (let i = 0; i < 10; i++) {
    b.reserve(request("x" + i, 1), allowed);
    b.reconcile("x" + i, "confirmed-unused");
  }
  b.advance(START + DAY - 1);
  assert.throws(() => b.reserve(request("x", 1, START + DAY - 1), allowed), /ROLLING/);
  b.advance(START + DAY);
  complete(b, "x", 1, START + DAY);
});

test("新的一天不會補足七日總額，預算用盡不得從其他來源墊款", () => {
  const b = example();
  for (let i = 0; i < 3; i++) {
    const t = START + i * DAY;
    b.advance(t);
    for (let j = 0; j < 4; j++) complete(b, "x-" + i + "-" + j, 25, t);
  }
  b.advance(START + 3 * DAY);
  assert.equal(b.balance().total, 0n);
  assert.equal(b.balance().rolling, limit.rolling);
  assert.throws(() => b.reserve(request("new", 1, START + 3 * DAY), allowed), /BUDGET/);
});

test("暫停或撤銷只釋放未送出的工作，結算須限停止前已履行的部分", () => {
  for (const reason of ["paused", "revoked"]) {
    const b = example();
    b.reserve(request("started"), allowed);
    b.start("started", allowed);
    const q = request("queued");
    b.reserve(q, allowed);
    b.advance(START + 10);
    b.stop(reason);
    assert.equal(b.balance().active, false);
    assert.equal(b.balance().held, 15n * UNIT);
    assert.equal(b.reserve(q, allowed), "cancelled");
    assert.throws(() => b.reserve(request("new"), allowed), /STOPPED/);
    assert.throws(() => b.start("queued", allowed), /NOT_RESERVED/);
    assert.throws(() => b.settle(usage("started", 10, START + 10), verified), /WINDOW/);
    assert.equal(b.settle(usage("started", 9, START + 9), verified), "recorded");
    assert.equal(b.balance().paid, 9n * UNIT);
    assert.equal(b.balance().held, 0n);
  }
});

test("到期時間本身已不可保留、開工或新增用量，已有履約可在結算期內核銷", () => {
  const b = example();
  b.advance(limit.end - 2);
  b.reserve(request("x", 25, limit.end - 2), allowed);
  b.start("x", allowed);
  b.reserve(request("y", 10, limit.end - 2), allowed);
  b.advance(limit.end);
  assert.equal(b.balance().active, false);
  assert.throws(() => b.reserve(request("z", 5, limit.end), allowed), /STOPPED/);
  assert.throws(() => b.start("y", allowed), /STOPPED/);
  assert.throws(() => b.settle(usage("x", 15, limit.end), verified), /WINDOW/);
  b.settle(usage("x", 15, limit.end - 1), verified);
  b.reconcile("y", "confirmed-unused");
  assert.equal(b.balance().total, 285n * UNIT);
  assert.equal(b.balance().held, 0n);
});

test("供應商收據、計量、交付或鎖款結果不明均不得放款", () => {
  const b = example();
  b.reserve(request("x", 10), allowed);
  b.start("x", allowed);
  const proof = usage("x", 9);
  for (const k of Object.keys(verified)) {
    assert.throws(() => b.settle(proof, { ...verified, [k]: false }), /REVIEW/, k);
  }
  for (const k of ["recipient", "quote", "service", "grant", "metering", "receipt"]) {
    assert.throws(() => b.settle({ ...proof, [k]: "other" }, verified), /EVIDENCE/, k);
  }
  for (const amount of [11, 0, -1, 1.1]) assert.throws(() => b.settle(usage("x", amount), verified), /EVIDENCE/);
  assert.equal(b.balance().held, 10n * UNIT);
  assert.equal(b.balance().paid, 0n);
  b.settle(proof, verified);
  assert.equal(b.balance().paid, 9n * UNIT);
});

test("計量不得早於開工、晚於查核時間、達到工作期限或逾期請款", () => {
  const b = example();
  b.reserve(request("x"), allowed);
  b.advance(START + 1);
  b.start("x", allowed);
  assert.throws(() => b.settle(usage("x", 10), verified), /WINDOW/);
  assert.throws(() => b.settle(usage("x", 10, START + 2), verified), /WINDOW/);
  b.advance(START + 1 + JOB_SECONDS);
  assert.throws(() => b.settle(usage("x", 10, START + 1 + JOB_SECONDS), verified), /WINDOW/);
  b.advance(START + 1 + DAY);
  assert.throws(() => b.settle(usage("x", 10, START + 10), verified), /WINDOW/);
  assert.equal(b.balance().held, 15n * UNIT);
});

test("送出結果未知或有爭議時，停用、跨日及重試都不會釋放款項或再次執行", () => {
  const b = example();
  const q = request("x", 20);
  b.reserve(q, allowed);
  b.reconcile("x", "unknown");
  b.stop("revoked");
  b.advance(limit.end + DAY);
  assert.equal(b.reserve(q, allowed), "disputed");
  assert.equal(b.balance().held, 20n * UNIT);
  assert.throws(() => b.start("x", allowed), /NOT_RESERVED/);
  assert.throws(() => b.settle(usage("x", 20), verified), /NOT_STARTED/);
  assert.throws(() => b.reconcile("x", "timeout"), /INVALID/);
  b.reconcile("x", "confirmed-unused");
  assert.equal(b.balance().total, limit.total);
  assert.equal(b.reserve(q, allowed), "cancelled");
});

test("同一份已授權文件用不同請求編號送出，仍只能購買一次摘要", () => {
  const b = example();
  const original = request("first", 15, START, "doc-1-v2");
  const repeated = request("another", 15, START, original.order);
  b.reserve(original, allowed);
  assert.throws(() => b.reserve(repeated, allowed), /DUPLICATE_ORDER/);
  b.start(original.id, allowed);
  assert.throws(() => b.reserve(repeated, allowed), /DUPLICATE_ORDER/);
  assert.throws(() => b.settle(usage(original.id, 10, START, "doc-2-v3"), verified), /EVIDENCE/);
  b.settle(usage(original.id, 10, START, original.order), verified);
  assert.throws(() => b.reserve(repeated, allowed), /DUPLICATE_ORDER/);
  assert.equal(b.balance().paid, 10n * UNIT);
  assert.equal(b.balance().count, 1);
});

test("未知訂單禁止換編號重送，經獨立確認未使用後可重新報價", () => {
  const b = example();
  const q = request("attempt", 5, START, "doc-1");
  b.reserve(q, allowed);
  b.reconcile(q.id, "unknown");
  b.advance(START + 100);
  const next = request("fresh", 5, START + 100, q.order);
  assert.throws(() => b.reserve(next, allowed), /DUPLICATE_ORDER/);
  b.reconcile(q.id, "confirmed-unused");
  b.reserve(next, allowed);
  assert.equal(b.reserve(q, allowed), "cancelled");
  b.start(next.id, allowed);
  b.settle(usage(next.id, 5, START + 100, q.order), verified);
  assert.equal(b.balance().count, 2);
  assert.equal(b.balance().paid, 5n * UNIT);
});

test("逐一核對 325 組保留及核銷金額，未用差額釋回且只能計一次", () => {
  let pairs = 0;
  for (let cap = 1; cap <= 25; cap++) {
    for (let cost = 1; cost <= cap; cost++) {
      const b = example();
      b.reserve(request("job", cap), allowed);
      const before = b.balance();
      assert.equal(before.total + before.held + before.paid, limit.total);
      b.start("job", allowed);
      b.settle(usage("job", cost), verified);
      b.settle(usage("job", cost), verified);
      const after = b.balance();
      assert.equal(after.total + after.held + after.paid, limit.total);
      assert.equal(after.held, 0n);
      assert.equal(after.paid, BigInt(cost) * UNIT);
      assert.equal(after.rolling, limit.rolling - after.paid);
      assert.equal(after.total - before.total, BigInt(cap - cost) * UNIT);
      pairs++;
    }
  }
  assert.equal(pairs, 325);
});

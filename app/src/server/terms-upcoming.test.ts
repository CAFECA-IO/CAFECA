import { before, test } from "node:test";
import assert from "node:assert/strict";
import { addr, sandbox } from "../test/sandbox";

sandbox();
let terms!: typeof import("./terms");
let read!: typeof import("./store").read;
before(async () => {
  terms = await import("./terms");
  ({ read } = await import("./store"));
});

const BEFORE = Date.parse("2026-12-20T00:00:00+08:00");
const AFTER = Date.parse("2027-01-01T00:00:00+08:00");

test("2027-01 版在生效前列為即將生效，生效後不再列出", async () => {
  const u = await terms.upcomingInfo(BEFORE);
  assert.equal(u?.version, "2027-01");
  assert.equal(u?.effectiveAt, AFTER);
  assert.ok(u!.summary.length >= 3);
  assert.equal(terms.upcomingTerms(AFTER), null);
});

test("2027-01 版的條款與隱私權告知內容存在", async () => {
  const d = await terms.termsDocs("2027-01");
  assert.match(d.privacy, /對話訊息：送出後 180 天/);
  assert.match(d.terms, /區塊鏈智能代理/);
  assert.doesNotMatch(d.terms + d.privacy, /平台|測試網/);
});

test("生效前每位會員只收到一次系統通知", { skip: Date.now() >= AFTER && "2027-01 已生效" }, async () => {
  const me = addr(0x77);
  const s1 = await terms.termsStatus(me);
  assert.equal(s1.upcoming?.version, "2027-01");
  await terms.termsStatus(me);
  const s = await read();
  const mine = Object.values(s.systemNotices ?? {}).filter((n) => n.account === me.toLowerCase() && n.url?.includes("v=2027-01"));
  assert.equal(mine.length, 1);
});

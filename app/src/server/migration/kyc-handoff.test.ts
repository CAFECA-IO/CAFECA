import assert from "node:assert/strict";
import { test } from "node:test";
import { addr } from "@/test/sandbox";
import { classifyHandoff, reissueArgs, signerHistoryValid, type StatusRow } from "./kyc-handoff";
import { signerForCredential } from "../kyc-credential";

const source = addr(1);
const target = addr(2);
const account = addr(3);
const now = 1800000000;
const evidence = { subjectType: 0, level: 2, claimsRoot: ("0x" + "34".repeat(32)) as `0x${string}` };
const row: StatusRow = [0, 2, 2, 1, now + 100, now - 500, "0x4a50", 557n, source, 2, evidence.claimsRoot];

test("新簽發者必須從未被撤換、不得由原型升級，且兩代歷史要與現況一致", () => {
  assert.ok(signerHistoryValid([], [], 0, false));
  assert.ok(signerHistoryValid([2], [], 2, false));
  assert.ok(signerHistoryValid([2], [true], 2, true));
  assert.ok(!signerHistoryValid([1, 2], [], 2, false));
  assert.ok(!signerHistoryValid([2, 0, 2], [true], 2, true));
  assert.ok(!signerHistoryValid([], [true, false], 0, false));
  assert.ok(!signerHistoryValid([], [], 2, true));
});

test("只接續原同級資格，保留原到期日、管轄地、證據與完整序號", () => {
  assert.equal(classifyHandoff(row, evidence, source, target, now, false), "reissue");
  assert.deepEqual(reissueArgs({ account, row }, row, now), [account, 0, 2, row[4], row[10], "0x4a50", 558n]);
  assert.equal(classifyHandoff([0, 2, 2, 1, row[4], now, row[6], 558n, target, 2, row[10]], evidence, source, target, now, false), "done");
  assert.equal(classifyHandoff(row, evidence, source, target, now, true), "RECOVERY_PENDING");
  assert.equal(classifyHandoff(row, undefined, source, target, now, false), "EVIDENCE_MISMATCH");
  assert.equal(classifyHandoff(row, { ...evidence, subjectType: 1 }, source, target, now, false), "EVIDENCE_MISMATCH");
  assert.equal(classifyHandoff(row, evidence, source, target, row[4], false), "inactive");
  assert.throws(() => reissueArgs({ account, row }, row, row[4]), /KYC_STATE_CHANGED/);
});

test("撤銷、暫停、原型、未知來源及鏈上缺口不得因重簽而恢復或升級", () => {
  for (const [index, value, reason] of [
    [3, 0, "CHAIN_RECORD_MISSING"], [3, 2, "inactive"], [3, 3, "inactive"], [2, 0, "INVALID_STATUS"],
    [8, addr(4), "UNEXPECTED_SIGNER"], [9, 1, "SIGNER_CLASS_MISMATCH"],
  ] as const) {
    const changed = Object.assign([...row] as [...StatusRow], { [index]: value });
    assert.equal(classifyHandoff(changed, evidence, source, target, now, false), reason);
    assert.throws(() => reissueArgs({ account, row }, changed, now), /KYC_STATE_CHANGED/);
  }
  const bumped: [...StatusRow] = [...row];
  bumped[7]++;
  assert.throws(() => reissueArgs({ account, row }, bumped, now), /KYC_STATE_CHANGED/);
});

test("過渡期的短效憑證必須使用該戶目前的簽發者", async () => {
  const get = (slot?: "current" | "next") => ({
    backend: "local" as const, address: async () => slot === "current" ? source : target,
    signDigest: async () => { throw new Error("不應觸發簽名"); },
  });
  assert.equal(await (await signerForCredential(target, get)).address(), target);
  assert.equal(await (await signerForCredential(source, get)).address(), source);
  await assert.rejects(signerForCredential(account, get));
});

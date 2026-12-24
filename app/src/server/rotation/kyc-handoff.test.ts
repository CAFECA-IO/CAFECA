import assert from "node:assert/strict";
import test from "node:test";
import { zeroAddress, type Address } from "viem";
import { handoffPhase } from "./kyc-handoff";

const source: Address = "0x1111111111111111111111111111111111111111";
const target: Address = "0x2222222222222222222222222222222222222222";
const fresh = { allowed: false, used: false, active: 0, historical: 0, distrusted: false };
const current = { ...fresh, allowed: true, used: true, active: 2 };
const retired = { ...fresh, used: true, historical: 2 };
const before = { authority: source, issuerClass: 2, candidate: zeroAddress, from: current, to: fresh };
const after = { ...before, authority: target, from: retired, to: current };

test("KYC 正常換鑰前後可重複查核，保留舊證據的正式等級", () => {
  assert.equal(handoffPhase(source, target, before), "ready");
  assert.equal(handoffPhase(source, target, after), "applied");
});

test("拒絕重用地址、治理提案衝突和原型資格", () => {
  assert.throws(() => handoffPhase(source, source, before), /INVALID_SIGNER/);
  assert.throws(() => handoffPhase(source, zeroAddress, before), /INVALID_SIGNER/);
  assert.throws(() => handoffPhase(source, target, { ...before, candidate: target }), /GOVERNANCE_PENDING/);
  assert.throws(() => handoffPhase(source, target, { ...before, issuerClass: 1 }), /SIGNER_CLASS_MISMATCH/);
  for (const to of [retired, current, { ...fresh, used: true }, { ...fresh, historical: 1 }])
    assert.throws(() => handoffPhase(source, target, { ...before, to }), /TARGET_NOT_FRESH/);
});

test("雙邊授權、失陷、停發或歷史效力遺失都不能宣告換鑰成功", () => {
  for (const from of [current, { ...retired, allowed: true }, { ...retired, historical: 0 }, { ...retired, distrusted: true }])
    assert.throws(() => handoffPhase(source, target, { ...after, from }));
  assert.throws(() => handoffPhase(source, target, { ...after, authority: zeroAddress }), /UNEXPECTED_AUTHORITY/);
  assert.throws(() => handoffPhase(source, target, { ...after, to: { ...current, active: 1 } }), /UNEXPECTED_AUTHORITY/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { contracts, directory, enrollment, login, wallet } from "./decision.mjs";

// Info: (20261225 - Luphia) 這些狀態都是假設的驗證結論。沒有實站、錢包、裝置或會員，時間單位為秒。
const now = 100_000;
const clock = { issued: now - 100, expires: now + 100 };
const context = { station: "test-station", release: "build-1" };
const station = {
  ...context, environment: "production", purpose: "live", permanentOrigin: true, productionMode: true,
  isolated: true, stationConfirmed: true, storageConfirmed: true, singleWriter: true, frozen: false,
  staff: "active", claim: "consumed", loginVerified: true, twoActivePeople: true,
  keysVerified: true, keys: "v1", directory: "valid", privateMode: true, issuerVerified: true,
  chainReady: true, historyCovered: true, referenceConfirmed: true, observationWindowPassed: true, approvedLiveNetwork: true,
  activeRevision: "rev1", savedRevision: "rev1", readbackMatches: true, indexReady: true, authorityCurrent: true, roles: "r1",
  deviceAndRevocationFresh: true, privacyIncident: false, consentValid: true, clientCurrent: true, clientRevision: "c1",
  productionQualification: true, personIndexVerified: true, disclosureAgreement: true,
};
const fresh = { ...station, staff: "empty", claim: "unused", firstUseProven: true, serial: "attempt-5",
  grant: { station: context.station, serial: "attempt-5", issued: now - 3600, armed: now - 100, expires: now + 100 },
  directory: "blank", chainReady: false, activeRevision: null, savedRevision: null, twoActivePeople: false };
const attempt = {
  station: fresh.station, serial: fresh.serial, codeVerified: true, session: { ...clock }, sameBrowser: true,
  registrationVerified: true, newKeyLoginVerified: true,
};
const approval = {
  ...context, ...clock, proposer: "operator-1", reviewer: "operator-2", passkeysVerified: true, rolesRechecked: true,
  action: "import", digest: "plan-1", baseRevision: "rev1",
};
const plan = {
  ...context, kind: "import", planVerified: true, digest: "plan-1", baseRevision: "rev1",
  codeMatches: true, linksMatch: true, authorityVerified: true, residualRights: false, accountImpactVerified: true,
};
const report = (scopes) => ({
  ...context, ...clock, purpose: "live", keys: "v1", clientRevision: "c1", scopes: [...scopes].sort().join(" "),
  contractRevision: "rev1", roles: "r1", reportVerified: true, twoOriginsVerified: true, noLeaks: true, scopeTests: true,
  rejectionTests: true, revocationTests: true, rotationTests: true, digest: "report-1",
  promotion: { ...approval, action: "promote", digest: "report-1" },
});
const basic = ["openid"];
const qualified = ["openid", "l2"];
const person = [...qualified, "pairwise_id"];
const disclosure = ["openid", "receipt"];
const accept = (s, scopes = basic) => login(s, scopes, report(scopes), now);

test("驗證環境、未知用途、錯卷、雙寫和未隔離不得進入開站操作", () => {
  for (const [change, result] of [
    [{ environment: "verify" }, "VERIFY_ONLY"], [{ environment: "other" }, "MAINTENANCE"],
    [{ storageConfirmed: false }, "MAINTENANCE"], [{ stationConfirmed: false }, "MAINTENANCE"],
    [{ singleWriter: false }, "MAINTENANCE"], [{ frozen: true }, "MAINTENANCE"],
    [{ purpose: undefined }, "PURPOSE_REQUIRED"], [{ environment: "staging" }, "LIVE_PROFILE_REQUIRED"],
    [{ permanentOrigin: false }, "LIVE_PROFILE_REQUIRED"], [{ isolated: false }, "LIVE_PROFILE_REQUIRED"],
    [{ purpose: "pilot", isolated: false }, "ISOLATION_REQUIRED"],
  ]) {
    const s = { ...station, ...change };
    assert.equal(enrollment({ ...fresh, ...change }, attempt, now), result);
    assert.equal(directory(s, null, now), result);
    assert.equal(contracts(s, plan, approval, now), result);
    assert.equal(wallet(s), result);
    assert.equal(accept(s), result);
  }
});

test("首次認領與 BORG 無關，註冊與持有證明缺一不可", () => {
  assert.equal(enrollment(fresh, attempt, now), "READY_TO_CLAIM_ONCE");
  for (const [change, result] of [
    [{ station: "other" }, "SETUP_REQUIRED"], [{ serial: "old" }, "SETUP_REQUIRED"],
    [{ codeVerified: false }, "SETUP_REQUIRED"], [{ sameBrowser: false }, "NEW_CHALLENGE"],
    [{ session: { ...clock, expires: now + 101 } }, "NEW_CHALLENGE"],
    [{ registrationVerified: false }, "REGISTER_PASSKEY"], [{ newKeyLoginVerified: false }, "TEST_NEW_PASSKEY"],
  ]) assert.equal(enrollment(fresh, { ...attempt, ...change }, now), result);
});

test("等待部署不扣認領窗口，重啟不展延，絕對期限、流水號與首次啟用紀錄都要核對", () => {
  assert.equal(enrollment(fresh, attempt, now), "READY_TO_CLAIM_ONCE");
  for (const change of [{ armed: null }, { armed: now + 1 }, { armed: now - 900 }, { expires: now },
    { issued: now - 86400 }, { station: "staging" }, { serial: "expired" }])
    assert.equal(enrollment({ ...fresh, grant: { ...fresh.grant, ...change } }, attempt, now), "SETUP_REQUIRED");
  const nearExpiry = { ...fresh, grant: { ...fresh.grant, armed: now - 899 } };
  assert.equal(enrollment(nearExpiry, attempt, now), "NEW_CHALLENGE");
  assert.equal(enrollment(nearExpiry, { ...attempt, session: { ...clock, expires: now + 1 } }, now),
    "READY_TO_CLAIM_ONCE");
});

test("同一認領被保留或已提交時第二人不能再認領，遺失人員要復原", () => {
  assert.equal(enrollment({ ...fresh, claim: "reserved" }, attempt, now), "RECONCILE_CLAIM");
  assert.equal(enrollment(station, attempt, now), "USE_EXISTING_LOGIN");
  for (const change of [{ staff: "disabled" }, { claim: "consumed" }, { firstUseProven: null }])
    assert.equal(enrollment({ ...fresh, ...change }, attempt, now), "RECOVERY_REQUIRED");
});

test("首次建立目錄需離線、備份與雙人簽核，只允許已證實的全空或純管理狀態", () => {
  const prepared = { neverInitialized: true, inventoryVerified: true, restoreRehearsed: true,
    exclusiveMaintenance: true, snapshot: "snap-1" };
  const a = { ...approval, action: "initialize", snapshot: "snap-1" };
  const s = { ...station, ...prepared, directory: "staff-only" };
  assert.equal(directory({ ...fresh, ...prepared }, a, now), "PREPARE_EMPTY_CANDIDATE");
  assert.equal(directory(s, a, now), "PRESERVE_STAFF_CANDIDATE");
  assert.equal(directory({ ...s, restoreRehearsed: false }, a, now), "PREPARE_OFFLINE");
  assert.equal(directory({ ...s, snapshot: "snap-2" }, a, now), "APPROVAL_REQUIRED");
  assert.equal(directory({ ...s, twoActivePeople: false }, a, now), "SECOND_OPERATOR_REQUIRED");
  assert.equal(directory({ ...station, keysVerified: false }, a, now), "KEYS_REQUIRED");
  for (const change of [{ neverInitialized: false }, { directory: "missing" }, { directory: "blank" },
    { directory: "members" }, { inventoryVerified: false }])
    assert.equal(directory({ ...s, ...change }, a, now), "RESTORE_ONLY");
});

test("同人核准、過期、撤權或計畫被換掉均失效", () => {
  assert.equal(contracts(station, plan, approval, now), "READY_TO_SAVE_CONFIGURATION");
  for (const change of [{ proposer: approval.reviewer }, { action: "deploy" }, { issued: now - 301 },
    { rolesRechecked: false }, { passkeysVerified: false }, { digest: "replaced" }, { station: "other" },
    { baseRevision: "rev0" }, { release: "old" }])
    assert.equal(contracts(station, plan, { ...approval, ...change }, now), "APPROVAL_REQUIRED");
  assert.equal(contracts({ ...station, activeRevision: "rev2" }, plan, approval, now), "REVIEW_PLAN");
  for (const change of [{ residualRights: true }, { authorityVerified: false }, { codeMatches: false },
    { accountImpactVerified: false }, { linksMatch: false }])
    assert.equal(contracts(station, { ...plan, ...change }, approval, now), "BINDING_BLOCKED");
});

test("部署須獨立核准，交易結果不明時先對帳，最終收據仍需匯入", () => {
  const p = { ...plan, kind: "deploy", isolatedSigner: true, budgetApproved: true, nonceVerified: true, exactTransactions: true };
  const a = { ...approval, action: "deploy" };
  assert.equal(contracts(station, p, a, now), "READY_FOR_EXTERNAL_SIGNING");
  assert.equal(contracts(station, p, approval, now), "APPROVAL_REQUIRED");
  for (const field of ["isolatedSigner", "budgetApproved", "nonceVerified", "exactTransactions"])
    assert.equal(contracts(station, { ...p, [field]: false }, a, now), "SIGNING_BLOCKED");
  assert.equal(contracts(station, { ...p, uncertainTransaction: true }, a, now), "RECONCILE_TRANSACTION");
  assert.equal(contracts(station, { ...p, finalReceipts: true }, a, now), "IMPORT_RECEIPTS");
});

test("重啟與重掃尚未確認，不能以已寫入磁碟作為錢包及實名可用的依據", () => {
  assert.equal(wallet(fresh), "UNCONFIGURED");
  assert.equal(wallet(station), "READY");
  for (const change of [{ savedRevision: "rev2" }, { readbackMatches: false }, { indexReady: false }]) {
    const s = { ...station, ...change };
    assert.equal(wallet(s), "PENDING_READBACK");
    assert.equal(accept(s, qualified), "L2_PAUSED");
  }
  assert.equal(wallet({ ...station, authorityCurrent: false }), "ROLE_REVIEW");
});

test("鏈中斷時僅在本機撤權狀態仍可信時允許原本的一般登入，實名無降級", () => {
  for (const field of ["chainReady", "historyCovered", "referenceConfirmed", "observationWindowPassed", "approvedLiveNetwork"]) {
    const s = { ...station, [field]: false };
    assert.equal(contracts(s, plan, approval, now), "READ_ONLY");
    assert.equal(wallet(s), "CHAIN_PAUSED");
    assert.equal(accept(s), "SCOPE_ACCEPTED");
    assert.equal(accept(s, qualified), "L2_PAUSED");
    assert.equal(accept(s, person), "L2_PAUSED");
    assert.equal(accept({ ...s, deviceAndRevocationFresh: false }), "LOGIN_PAUSED");
  }
});

test("驗收只適用於原機構、範圍及版本，正式開放還需綁定該報告", () => {
  for (const scopes of [basic, qualified, person, disclosure]) {
    assert.equal(accept(station, scopes), "SCOPE_ACCEPTED");
    for (const change of [{ expires: now }, { station: "other" }, { release: "build-2" }, { clientRevision: "c2" },
      { keys: "v2" }, { purpose: "pilot" }, { reportVerified: false }, { twoOriginsVerified: false }, { noLeaks: false },
      { scopeTests: false }, { revocationTests: false }, { rotationTests: false }, { rejectionTests: false }])
      assert.equal(login(station, scopes, { ...report(scopes), ...change }, now), "RETEST_REQUIRED");
    for (const change of [{ promotion: undefined }, { digest: "report-2" }])
      assert.equal(login(station, scopes, { ...report(scopes), ...change }, now), "PROMOTION_REQUIRED");
  }
  assert.equal(login(station, qualified, report(basic), now), "RETEST_REQUIRED");
  assert.equal(accept({ ...station, roles: "r2" }, qualified), "RETEST_REQUIRED");
  assert.equal(accept({ ...station, roles: "r2" }, basic), "SCOPE_ACCEPTED");
});

test("試辦只供驗收名單使用，不能當作正式資格", () => {
  const s = { ...station, purpose: "pilot", environment: "staging", restrictedCohort: true, approvedLiveNetwork: false };
  const e = { ...report(basic), purpose: "pilot" };
  assert.equal(login(s, basic, e, now), "PILOT_PASSED");
  assert.equal(login({ ...s, restrictedCohort: false }, basic, e, now), "PILOT_ONLY");
  assert.equal(login(station, basic, e, now), "RETEST_REQUIRED");
});

test("逐項檢查授權與隱私，缺少同人索引不連帶拒絕單純 L2", () => {
  assert.equal(accept({ ...station, personIndexVerified: false }, qualified), "SCOPE_ACCEPTED");
  assert.equal(accept({ ...station, personIndexVerified: false }, person), "PAIRWISE_PAUSED");
  assert.equal(accept({ ...station, disclosureAgreement: false }, disclosure), "RECEIPT_PAUSED");
  assert.equal(accept({ ...station, productionQualification: false }, qualified), "L2_PAUSED");
  for (const scopes of [[], ["openid", "openid"], ["openid", "pairwise_id"], ["openid", "account"]])
    assert.equal(accept(station, scopes), "INVALID_SCOPE");
  for (const change of [{ consentValid: false }, { clientCurrent: false }])
    assert.equal(accept({ ...station, ...change }), "ACCESS_DENIED");
  for (const change of [{ directory: "lost" }, { keysVerified: false }, { privateMode: false }, { issuerVerified: false }])
    assert.equal(accept({ ...station, ...change }), "LOGIN_PAUSED");
  assert.equal(accept({ ...station, privacyIncident: true }), "PRIVACY_HOLD");
});

// Info: (20261225 - Luphia) 僅供離線設計驗證。輸入模擬各驗證端已查核的結論，不載入金鑰、不簽章、不寫入資料。
function environment(s) {
  if (s.environment === "verify") return "VERIFY_ONLY";
  if (!["staging", "production"].includes(s.environment) || s.stationConfirmed !== true ||
    s.storageConfirmed !== true || s.singleWriter !== true || s.frozen !== false) return "MAINTENANCE";
  if (s.purpose === "pilot" && s.isolated !== true) return "ISOLATION_REQUIRED";
  if (s.purpose === "live" && (s.environment !== "production" || s.permanentOrigin !== true ||
    s.productionMode !== true || s.isolated !== true)) return "LIVE_PROFILE_REQUIRED";
  if (!["pilot", "live"].includes(s.purpose)) return "PURPOSE_REQUIRED";
  return null;
}

const present = (value) => typeof value === "string" && value.trim().length > 0;
const binding = (record, expected) => !!record && Object.entries(expected).every(([key, value]) =>
  present(value) && record[key] === value);
const validTime = (record, now, limit) => Number.isSafeInteger(now) && now >= 0 &&
  Number.isSafeInteger(record?.issued) && Number.isSafeInteger(record?.expires) &&
  record.issued >= 0 && record.issued <= now && now < record.expires && record.expires - record.issued <= limit;

// Info: (20261225 - Luphia) station 涵蓋專案、環境、用途、來源、RP ID、資料卷及啟用世代。時間均為 Unix 秒。
export function enrollment(s, attempt, now) {
  const stop = environment(s);
  if (stop) return stop;
  if (s.claim === "consumed" && s.staff === "active") return "USE_EXISTING_LOGIN";
  if (s.claim === "reserved") return "RECONCILE_CLAIM";
  if (s.claim !== "unused" || s.staff !== "empty" || s.firstUseProven !== true) return "RECOVERY_REQUIRED";
  // Info: (20261225 - Luphia) 以獨立紀錄內同一流水號首次啟用的時間為準。重新部署不重置認領窗口。
  const grant = s.grant;
  if (!binding(grant, { station: s.station, serial: s.serial }) || !validTime(grant, now, 86400) ||
    !Number.isSafeInteger(grant.armed) || grant.armed < grant.issued || grant.armed > now ||
    now >= grant.armed + 900 || !binding(attempt, { station: s.station, serial: s.serial }) ||
    attempt.codeVerified !== true) return "SETUP_REQUIRED";
  if (!validTime(attempt.session, now, 300) || attempt.session.issued < grant.armed ||
    attempt.session.expires > Math.min(grant.expires, grant.armed + 900) || attempt.sameBrowser !== true)
    return "NEW_CHALLENGE";
  if (attempt.registrationVerified !== true) return "REGISTER_PASSKEY";
  if (attempt.newKeyLoginVerified !== true) return "TEST_NEW_PASSKEY";
  return "READY_TO_CLAIM_ONCE";
}

function operators(s) {
  if (s.staff !== "active" || s.claim !== "consumed" || s.loginVerified !== true) return "ADMIN_REQUIRED";
  if (s.twoActivePeople !== true) return "SECOND_OPERATOR_REQUIRED";
  return null;
}

function approval(s, a, action, now) {
  return binding(a, { station: s.station, release: s.release, action }) && validTime(a, now, 300) &&
    a.passkeysVerified === true && a.rolesRechecked === true && present(a.proposer) &&
    present(a.reviewer) && a.proposer !== a.reviewer;
}

export function directory(s, a, now) {
  const stop = environment(s);
  if (stop) return stop;
  if (s.directory === "valid") return s.keysVerified === true ? "AVAILABLE" : "KEYS_REQUIRED";
  if (s.neverInitialized !== true || !["blank", "staff-only"].includes(s.directory) ||
    s.inventoryVerified !== true) return "RESTORE_ONLY";
  if (s.directory === "blank" && (s.staff !== "empty" || s.firstUseProven !== true ||
    s.claim !== "unused")) return "RESTORE_ONLY";
  if (s.directory === "staff-only") {
    const person = operators(s);
    if (person) return person;
  }
  if (s.keysVerified !== true || s.restoreRehearsed !== true || s.exclusiveMaintenance !== true)
    return "PREPARE_OFFLINE";
  if (!approval(s, a, "initialize", now) || !binding(a, { snapshot: s.snapshot })) return "APPROVAL_REQUIRED";
  return s.directory === "blank" ? "PREPARE_EMPTY_CANDIDATE" : "PRESERVE_STAFF_CANDIDATE";
}

function activeChain(s) {
  return s.chainReady === true && s.historyCovered === true && s.referenceConfirmed === true &&
    s.observationWindowPassed === true && (s.purpose !== "live" || s.approvedLiveNetwork === true);
}

export function contracts(s, plan, a, now) {
  const stop = environment(s) || operators(s);
  if (stop) return stop;
  if (plan?.uncertainTransaction === true) return "RECONCILE_TRANSACTION";
  if (!activeChain(s)) return "READ_ONLY";
  if (!plan || !["import", "deploy"].includes(plan.kind) || plan.planVerified !== true ||
    !binding(plan, { station: s.station, release: s.release, baseRevision: s.activeRevision }))
    return "REVIEW_PLAN";
  if (plan.kind === "deploy") {
    if (plan.finalReceipts === true) return "IMPORT_RECEIPTS";
    if (plan.isolatedSigner !== true || plan.budgetApproved !== true || plan.nonceVerified !== true ||
      plan.exactTransactions !== true) return "SIGNING_BLOCKED";
  } else if (plan.codeMatches !== true || plan.linksMatch !== true || plan.authorityVerified !== true ||
    plan.residualRights !== false || plan.accountImpactVerified !== true) return "BINDING_BLOCKED";
  if (!approval(s, a, plan.kind, now) ||
    !binding(a, { digest: plan.digest, baseRevision: s.activeRevision })) return "APPROVAL_REQUIRED";
  return plan.kind === "deploy" ? "READY_FOR_EXTERNAL_SIGNING" : "READY_TO_SAVE_CONFIGURATION";
}

// Info: (20261225 - Luphia) 實際啟用需回讀。交易已完成或只看磁碟版本都無法證明程序正使用候選合約。
export function wallet(s) {
  const stop = environment(s);
  if (stop) return stop;
  if (!present(s.savedRevision)) return "UNCONFIGURED";
  if (s.activeRevision !== s.savedRevision || s.readbackMatches !== true || s.indexReady !== true)
    return "PENDING_READBACK";
  if (s.authorityCurrent !== true) return "ROLE_REVIEW";
  return activeChain(s) ? "READY" : "CHAIN_PAUSED";
}

// Info: (20261225 - Luphia) 只討論本次要求的完整範圍。不得把 L2 請求降級為一般登入。證據本身不等於上線核准。
export function login(s, scopes, evidence, now) {
  const stop = environment(s);
  if (stop) return stop;
  if (!Array.isArray(scopes) || !scopes.includes("openid") || scopes.length !== new Set(scopes).size ||
    scopes.some((v) => !["openid", "l2", "pairwise_id", "receipt"].includes(v)) ||
    (scopes.includes("pairwise_id") && !scopes.includes("l2"))) return "INVALID_SCOPE";
  if (s.privateMode !== true || s.directory !== "valid" || s.keysVerified !== true ||
    s.deviceAndRevocationFresh !== true || s.issuerVerified !== true) return "LOGIN_PAUSED";
  if (s.privacyIncident !== false) return "PRIVACY_HOLD";
  if (s.clientCurrent !== true || s.consentValid !== true) return "ACCESS_DENIED";
  if (s.purpose === "pilot" && s.restrictedCohort !== true) return "PILOT_ONLY";
  const l2 = scopes.includes("l2");
  if (l2 && (wallet(s) !== "READY" || s.productionQualification !== true)) return "L2_PAUSED";
  if (scopes.includes("pairwise_id") && s.personIndexVerified !== true) return "PAIRWISE_PAUSED";
  if (scopes.includes("receipt") && s.disclosureAgreement !== true) return "RECEIPT_PAUSED";
  const required = {
    station: s.station, release: s.release, keys: s.keys, clientRevision: s.clientRevision,
    purpose: s.purpose, scopes: [...scopes].sort().join(" "),
    ...(l2 ? { contractRevision: s.activeRevision, roles: s.roles } : {}),
  };
  if (!binding(evidence, required) || !validTime(evidence, now, 86400) || evidence.reportVerified !== true ||
    evidence.twoOriginsVerified !== true || evidence.noLeaks !== true || evidence.rejectionTests !== true ||
    evidence.revocationTests !== true || evidence.rotationTests !== true || evidence.scopeTests !== true)
    return "RETEST_REQUIRED";
  if (s.purpose === "pilot") return "PILOT_PASSED";
  if (operators(s) || !approval(s, evidence.promotion, "promote", now) ||
    !binding(evidence.promotion, { digest: evidence.digest })) return "PROMOTION_REQUIRED";
  return "SCOPE_ACCEPTED";
}

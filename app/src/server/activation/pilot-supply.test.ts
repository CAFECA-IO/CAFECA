import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { verifyAudit } from "@/server/audit";
import { env } from "@/server/env";
import { loginSigner } from "@/server/keys";
import { checkFederation } from "@/server/federation/startup";
import { aliasFor, directory, saveDirectory, seal, subjectFor } from "@/server/federation/vault";
import { read, update } from "@/server/store";
import { fakeNode } from "@/test/borg-node";
import { callbacks } from "@/test/pilot";
import { previous, randomWrapper, sealedFixture } from "@/test/pilot-supply";
import { addr } from "@/test/sandbox";
import { encode } from "@/test/station";
import { release } from "./approval";
import { activationStatus } from "./console";
import { confirmDirectory, keyVersion } from "./directory";
import { clearDirectoryMaterial, directoryValue, materialNames } from "./directory-material";
import { parseSupply, readSupply, saveSupply } from "./pilot-file";
import { checkPilotCopy, provisionPilot, sealedTesters, supplyRoster, supplyStatus } from "./pilot-provision";
import { startPilotSupply } from "./pilot-supply";
import { receiveOnce, sealTransfer } from "./pilot-transfer";
import { hashOf, publicWorkerEnvironment } from "./trust";

const path = "deployments/.cafeca-pilot-supply";
const original = { ...process.env };
const e = process.env;
const packet = () => parseSupply(readSupply().data!);
beforeEach(() => { mock.method(globalThis, "fetch", fakeNode({ metrics: { base: 0 } })); });
afterEach(() => {
  mock.restoreAll();
  clearDirectoryMaterial();
  for (const name in e) if (!Object.hasOwn(original, name)) delete e[name];
  Object.assign(e, original);
});

test("公開雙簽可先啟用核准，封裝讀回與雙簽安裝票通過前不提供登入或紀錄金鑰", async () => {
  const f = await sealedFixture();
  assert.equal((await supplyStatus()).status, "ABSENT");
  assert.equal(await startPilotSupply(), "waiting");
  assert.equal(e.CAFECA_PILOT_WRAP_KEY, undefined);
  assert.throws(() => env.recordSecret());
  f.reset();
  await assert.rejects(provisionPilot("provision", f.request(), f.exchange("provision")));
  const operation = await f.approve();
  const status = await supplyStatus();
  assert.equal(status.status, "PUBLIC_CHECKED");
  assert.equal(status.release, hashOf(f.policy));
  assert.equal((await read()).activation?.directory?.decision.id, operation);
  assert.equal((await f.provision()).status, "SEALED");
  assert.equal(await startPilotSupply(), "waiting");
  assert.deepEqual(release(), f.policy);
  assert.equal(loginSigner(), null);
  assert.throws(() => env.recordSecret());
  assert.equal((await read()).federation, undefined);
  f.reset();
  const before = await read(), audit = await verifyAudit(), pin = previous();
  delete e.CAFECA_PILOT_WRAP_KEY;
  const ticket = await f.arm();
  assert.ok(packet().ticket && pin !== previous());
  assert.deepEqual(await read(), before);
  assert.equal((await verifyAudit()).count, audit.count);
  f.reset();
  assert.equal(await startPilotSupply(), "ready");
  const installed = await read();
  assert.equal(installed.activation?.directory?.supply, "sealed-v1");
  assert.equal(packet().ticket, null);
  assert.deepEqual(installed.staff, before.staff);
  assert.equal((await verifyAudit()).count, audit.count + 1);
  assert.equal(await keyVersion(), f.keys);
  assert.equal(directory(installed).issuer, f.f.profile.origin);
  assert.equal(env.recordSecret(), f.values.CAFECA_RECORD_SECRET);
  assert.equal((await activationStatus(f.f.staff)).directory.installed, true);
  await checkFederation();
  const files = [path, "data/store.json", "data/audit/audit.jsonl", "deployments/.cafeca-control"];
  for (const value of [f.wrapper, ...Object.values(f.values), ticket]) {
    assert(!JSON.stringify(e).includes(value));
    for (const p of files) assert(!readFileSync(p).includes(value));
  }
  const final = previous();
  f.reset();
  await assert.rejects(provisionPilot("arm", { previous: final, ticket }));
  assert.equal(await startPilotSupply(), "ready");
  assert.equal(previous(), final);
  assert.deepEqual(await read(), installed);
  assert.equal((await verifyAudit()).count, audit.count + 1);
});

test("同一份交接限用一次，拒絕另一台接收端、失效指紋、用途錯誤、額外或重複的材料", async () => {
  const f = await sealedFixture();
  const expected = f.delivery("provision");
  const first = await receiveOnce(expected), other = await receiveOnce(expected);
  const input = { challenge: first.challenge, fingerprint: first.fingerprint, expected, materials: f.values };
  await assert.rejects(sealTransfer({ ...input, fingerprint: other.fingerprint }));
  for (const key of ["keys", "release", "anchor", "version", "action"]) {
    await assert.rejects(sealTransfer({ ...input, expected: { ...expected, [key]: key === "action" ? "recover" : hashOf("changed") } }));
  }
  for (const change of [{ extra: "x" }, { CAFECA_RECORD_SECRET: f.values.LOGIN_SIGNING_KEY },
    { LOGIN_SIGNING_KEY: "0".repeat(64) }, { CAFECA_IDENTITY_VAULT_KEY: "wrong" }])
    await assert.rejects(sealTransfer({ ...input, materials: { ...f.values, ...change } }));
  const encrypted = await sealTransfer(input);
  assert(!Object.values(f.values).some(v => encrypted.includes(v)));
  await assert.rejects(other.accept(encrypted));
  await assert.rejects(other.accept(encrypted), /PILOT_TRANSFER_CONSUMED/);
  assert.deepEqual(await first.accept(encrypted), f.values);
  await assert.rejects(first.accept(encrypted), /PILOT_TRANSFER_CONSUMED/);
});

test("平台金鑰遺失後只允許原三份材料重新封裝，保留管理員、原目錄與各機構不同的身分代號", async () => {
  const f = await sealedFixture();
  await f.install();
  const subjects = await update(async s => {
    const d = directory(s), result = [];
    for (const callback of callbacks) {
      const origin = new URL(callback).origin;
      d.clients.push({ id: "cl_" + randomBytes(32).toString("base64url"), secretHash: hashOf(origin), origin, redirect: callback,
        name: "測試機構", revision: 1, login: "A", evidence: "simulated", verifiedAt: Date.now(), active: true });
      result.push([subjectFor(d, addr(1), origin).sub, await aliasFor(d, hashOf("synthetic-person"), origin)]);
    }
    saveDirectory(s, d);
    return result;
  });
  assert.equal(new Set(subjects.flat()).size, 4);
  const original = await read(), originalDirectory = directory(original), pin = previous();
  const replacement = randomWrapper();
  f.reset(replacement);
  await assert.rejects(startPilotSupply());
  assert.equal(e.CAFECA_STORAGE_LOCKED, "1");
  assert.equal(e.CAFECA_RELEASE, undefined);
  assert.equal(e.CAFECA_PILOT_WRAP_KEY, undefined);
  assert.equal(loginSigner(), null);
  f.reset(replacement);
  for (const name of materialNames) {
    const wrong = { ...f.values, [name]: randomBytes(32).toString("hex") };
    await assert.rejects(provisionPilot("recover", f.request(), f.exchange("recover", wrong)));
    assert.equal(previous(), pin);
  }
  assert.equal((await provisionPilot("recover", f.request(), f.exchange("recover"))).status, "SEALED");
  assert.notEqual(previous(), pin);
  assert.equal(await startPilotSupply(), "ready");
  assert.deepEqual(await read(), original);
  assert.deepEqual(directory(await read()), originalDirectory);
  for (const missing of ["malformed", "signature", "missing"]) {
    f.reset(replacement);
    if (missing === "missing") unlinkSync(path);
    else if (missing === "signature") writeFileSync(path, JSON.stringify({ ...packet(), release: encode({ body: {}, proofs: [] }) }));
    else writeFileSync(path, "interrupted");
    await assert.rejects(startPilotSupply());
    f.reset(replacement);
    await provisionPilot("recover", f.request(), f.exchange("recover"));
    assert.equal(await startPilotSupply(), "ready");
    assert.deepEqual(await read(), original);
    assert.deepEqual(directory(await read()), originalDirectory);
  }
});

test("停寫備份須由雙簽證明最新狀態，寫入安裝票後資料異動也拒絕執行", async () => {
  const f = await sealedFixture();
  await f.approve();
  await f.provision();
  const wrong = hashOf("different");
  const pin = previous();
  for (const change of [{ snapshot: wrong }, { audit: wrong }, { keys: wrong }, { operation: wrong },
    { restore: "0".repeat(64) }, { anchor: wrong }, { expires: Date.now() - 1 }, { verified: "prepared" }]) {
    await assert.rejects(provisionPilot("arm", { previous: pin, ticket: await f.ticket(change) }));
    assert.equal(previous(), pin);
  }
  const authorization = JSON.parse(Buffer.from(await f.ticket(), "base64url").toString());
  authorization.proofs.pop();
  await assert.rejects(provisionPilot("arm", { previous: pin, ticket: encode(authorization) }));
  await f.arm();
  const armed = previous();
  await update(s => { s.siteSettings = { testnet: true, updatedBy: "fixture", updatedAt: Date.now() }; });
  await assert.rejects(startPilotSupply(), /MAINTENANCE_UNVERIFIED/);
  assert.equal(previous(), armed);
  assert(!e.CAFECA_RELEASE && !e.CAFECA_FEDERATION && !e.CAFECA_PILOT_WRAP_KEY);
  assert.equal((await read()).federation, undefined);
  f.reset();
  await f.arm();
  assert.equal(await startPilotSupply(), "ready");
});

test("交接中站台更新或操作者持有舊摘要，封裝都保持不變", async () => {
  const f = await sealedFixture();
  await f.approve();
  const pin = previous();
  await assert.rejects(provisionPilot("provision", f.request(), async (challenge, fingerprint) => {
    await update(s => { s.siteSettings = { testnet: true, updatedBy: "fixture", updatedAt: Date.now() }; });
    return f.exchange("provision")(challenge, fingerprint);
  }), /PILOT_STATE_CHANGED/);
  assert.equal(previous(), pin);
  await assert.rejects(provisionPilot("provision", { ...f.request(), previous: null }, f.exchange("provision")));
  await assert.rejects(provisionPilot("recover", f.request(), f.exchange("recover")));
  assert.equal(previous(), pin);
  await f.provision();
  await assert.rejects(provisionPilot("provision", f.request(), f.exchange("provision")));
  assert.throws(() => saveSupply(packet(), pin));
});

test("更換版本須重新雙簽，僅核定的回呼有效，重建沿用原目錄且舊版無法重播", async () => {
  const f = await sealedFixture();
  await f.install();
  const s = await read(), old = packet();
  f.reset();
  e.CALOUD_COMMIT = "3".repeat(40);
  await assert.rejects(startPilotSupply(), /RELEASE_UNVERIFIED/);
  f.reset();
  const current = { ...f.f.body, issued: Date.now(), commit: e.CALOUD_COMMIT };
  const signed = f.certify(current);
  const replace = (release: string) => provisionPilot("grant", { previous: previous(), release });
  await assert.rejects(replace(f.release));
  await assert.rejects(replace(f.certify({ ...current, issued: f.policy.issued })), /PILOT_REISSUE_REQUIRED/);
  await assert.rejects(replace(f.certify({ ...current, pilot: { ...current.pilot!, scopes: ["openid", "openid l2"] } })));
  await assert.rejects(replace(encode(f.f.site.certificate("release", current))));
  assert.equal((await replace(signed)).status, "SEALED");
  assert.notEqual(packet().box!.ciphertext, old.box!.ciphertext);
  assert.equal(await startPilotSupply(), "ready");
  assert.equal(await keyVersion(), f.keys);
  assert.deepEqual(await read(), s);
  assert.deepEqual(release().pilot?.callbacks, callbacks);
  f.reset();
  await assert.rejects(replace(signed));
  saveSupply({ ...packet(), box: old.box }, previous());
  await assert.rejects(startPilotSupply());
  assert.equal(loginSigner(), null);
  assert.deepEqual(await read(), s);
});

test("拒絕混入其他環境、直接注入的金鑰、正式模式、他站卷和中斷的寫入", async () => {
  const f = await sealedFixture();
  await f.install();
  const original = await read();
  f.reset();
  const base = { ...e };
  for (const patch of [
    { CALOUD_ENV: "staging" }, { CALOUD_ENV: "verify" }, { CAFECA_MODE: "production" }, { CAFECA_ENV: "production" },
    { CAFECA_STATION: encode({ ...f.f.site.profile, generation: 3 }) },
    { CAFECA_RELEASE: f.release }, { CAFECA_INSTALL_DIRECTORY: "injected" }, { CAFECA_BORG_NODE: "0" },
    { CAFECA_DEPLOY_WALLET_WRAP: "forbidden" }, { CAFECA_REWARD_WRAP: "forbidden" }, { CAFECA_FIRST_GENESIS: "1" },
    { BORG_CHAIN_ID: "1" }, { KEY_BACKEND: "pkcs11" }, { CAFECA_PILOT_SUPPLY: "" }, { CAFECA_PILOT_WRAP_KEY: "" },
    { CAFECA_PILOT_WRAP_KEY: "x".repeat(32) }, { CAFECA_PILOT_WRAP_KEY: e.SESSION_SECRET! },
    { CAFECA_RELEASE: "old", CAFECA_PILOT_SUPPLY: "", CAFECA_PILOT_WRAP_KEY: "" },
    ...materialNames.map(k => ({ [k]: f.values[k] })),
  ]) {
    Object.assign(e, patch);
    await assert.rejects(startPilotSupply());
    assert.equal(e.CAFECA_STORAGE_LOCKED, "1");
    assert.equal(e.CAFECA_PILOT_WRAP_KEY, undefined);
    for (const key in patch) delete e[key];
    Object.assign(e, base);
    f.reset();
  }
  for (const marker of [path + ".tmp", "data/.maintenance", "data/.cafeca-directory.lock", "data/store.json.tmp", "deployments/.cafeca-control.tmp"]) {
    writeFileSync(marker, "interrupted");
    await assert.rejects(startPilotSupply());
    unlinkSync(marker);
    f.reset();
  }
  assert.deepEqual(await read(), original);
  delete e.CAFECA_PILOT_SUPPLY;
  Object.assign(e, f.values, { CAFECA_KEY_VERSION: f.version, CAFECA_FEDERATION: "private" });
  await assert.rejects(confirmDirectory(original), /DIRECTORY_SUPPLY_CHANGED/);
});

test("控制卷拒讀符號連結、硬連結、寬權限、半份密文與竄改過的封裝", async () => {
  const f = await sealedFixture();
  await f.install();
  f.reset();
  const copy = path + ".other";
  const prior = packet();
  chmodSync(path, 0o640);
  assert.throws(() => readSupply());
  chmodSync(path, 0o600);
  linkSync(path, copy);
  assert.throws(() => readSupply());
  unlinkSync(copy);
  renameSync(path, copy);
  symlinkSync(".cafeca-pilot-supply.other", path);
  assert.throws(() => readSupply());
  unlinkSync(path);
  renameSync(copy, path);
  const box = prior.box!;
  for (const value of [JSON.stringify(prior).slice(0, -1), JSON.stringify({ ...prior, extra: true }),
    JSON.stringify({ ...prior, box: { ...box, version: "other" } }),
    JSON.stringify({ ...prior, box: { ...box, keys: hashOf("other") } }),
    JSON.stringify({ ...prior, box: { ...box, ciphertext: box.ciphertext.slice(2) } })]) {
    writeFileSync(path, value);
    await assert.rejects(startPilotSupply());
    assert.equal(loginSigner(), null);
    assert.throws(() => env.recordSecret());
    f.reset();
  }
});

test("安裝完成後中斷清票可安全重啟，授權過期或站台設定變更後關閉材料存取", async t => {
  const f = await sealedFixture();
  await f.approve();
  await f.provision();
  await f.arm();
  const staged = packet();
  assert.equal(await startPilotSupply(), "ready");
  const s = await read(), a = await verifyAudit();
  f.reset();
  saveSupply(staged, previous());
  assert.equal(await startPilotSupply(), "ready");
  assert.equal(packet().ticket, null);
  assert.deepEqual(await read(), s);
  assert.equal((await verifyAudit()).count, a.count);
  const commit = e.CALOUD_COMMIT;
  e.CALOUD_COMMIT = "2".repeat(40);
  assert.throws(() => directoryValue("CAFECA_KEY_VERSION"), /PILOT_SUPPLY_UNAVAILABLE/);
  e.CALOUD_COMMIT = commit;
  t.mock.method(Date, "now", () => f.policy.expires);
  assert.throws(() => loginSigner(), /PILOT_SUPPLY_UNAVAILABLE/);
  assert.throws(() => env.recordSecret(), /PILOT_SUPPLY_UNAVAILABLE/);
  f.reset();
  await assert.rejects(startPilotSupply(), /RELEASE_UNVERIFIED/);
});

test("還原核對只讀取兩卷，不清安裝票，已發行授權遺失綁定時不允許復原", async () => {
  const f = await sealedFixture();
  await f.approve();
  await f.provision();
  await f.arm();
  const pin = previous(), staff = await read(), audit = await verifyAudit();
  const report = await checkPilotCopy();
  assert(report.armed && !report.installed);
  assert.equal(report.previous, pin);
  assert.equal(report.audit, audit.head);
  assert.equal(report.snapshot, hashOf(staff));
  assert.deepEqual(await read(), staff);
  assert.equal(previous(), pin);
  assert.equal(loginSigner(), null);
  assert(!e.CAFECA_RELEASE && !e.CAFECA_FEDERATION);
  assert.equal(await startPilotSupply(), "ready");
  const id = hashOf("test"), expiry = Math.floor(Date.now() / 1000) + 60;
  await update(s => {
    s.federationGrants = { [id]: expiry + "." + seal({ test: true }, id + "." + expiry) };
  });
  f.reset();
  const second = await checkPilotCopy();
  assert(!second.armed && second.installed);
  const copy = await read();
  assert.equal(second.snapshot, hashOf(copy));
  await assert.rejects(sealedTesters([]), /MAINTENANCE_ONLY/);
  e.CAFECA_MAINTENANCE_REVIEW = "1";
  await assert.rejects(sealedTesters([]), /READBACK_REQUIRED/);
  await update(s => {
    const row = s.federationGrants![id];
    s.federationGrants = { [hashOf("wrong")]: row };
  });
  await assert.rejects(checkPilotCopy(), /vault_unavailable/);
  await assert.rejects(provisionPilot("recover", f.request(), f.exchange("recover")));
  await assert.rejects(startPilotSupply());
  assert.equal(previous(), second.previous);
});

test("交接到期、停用試辦供應、未完成裝置復原及名冊異動時不提供目錄", async t => {
  const f = await sealedFixture();
  const first = await receiveOnce(f.delivery("provision"));
  const value = await f.exchange("provision")(first.challenge, first.fingerprint);
  const after = Date.now() + 8 * 60_000;
  const timer = t.mock.method(Date, "now", () => after);
  await assert.rejects(first.accept(value), /PILOT_TRANSFER_EXPIRED/);
  await assert.rejects(f.exchange("provision")(first.challenge, first.fingerprint));
  timer.mock.restore();
  await f.approve();
  delete e.CAFECA_PILOT_SUPPLY;
  await assert.rejects(confirmDirectory(await read()), /DIRECTORY_SUPPLY_CHANGED/);
  f.reset();
  await f.provision();
  await f.arm();
  assert.equal(await startPilotSupply(), "ready");
  f.reset();
  await update(s => {
    s.activation!.recovery = { serial: randomBytes(16).toString("hex"), target: f.f.staff.id, active: true };
  });
  assert.equal(await startPilotSupply(), "recovery");
  assert.equal(loginSigner(), null);
  assert(!e.CAFECA_RELEASE && !e.CAFECA_FEDERATION && !e.CAFECA_PILOT_WRAP_KEY);
  f.reset();
  await assert.rejects(checkPilotCopy());
  await update(s => {
    s.activation!.recovery!.active = false;
    s.staff![f.f.staff.id].passkeys.pop();
  });
  await assert.rejects(startPilotSupply(), /PILOT_ROSTER_CHANGED/);
  assert.equal(loginSigner(), null);
});

test("舊授權已失效時可從唯讀維護副本核對新名冊，不用包裝鑰也不能替管理員核准", async () => {
  const f = await sealedFixture();
  await f.install();
  const fromAdmin = (await activationStatus(f.f.staff)).pilot.request;
  const pin = previous(), s = await read();
  f.reset();
  delete e.CAFECA_PILOT_WRAP_KEY;
  await assert.rejects(supplyRoster(), /MAINTENANCE_ONLY/);
  e.CAFECA_MAINTENANCE_REVIEW = "1";
  assert.deepEqual(await supplyRoster(), fromAdmin);
  e.CALOUD_COMMIT = "4".repeat(40);
  assert.equal((await supplyStatus()).status, "REVIEW_REQUIRED");
  assert.deepEqual(await supplyRoster(), { ...fromAdmin, commit: e.CALOUD_COMMIT });
  assert.equal(previous(), pin);
  assert.deepEqual(await read(), s);
  assert(!e.CAFECA_RELEASE && !e.CAFECA_FEDERATION);
  assert.throws(() => env.recordSecret());
  delete e.CAFECA_CONTRACT_SIGNER;
  await assert.rejects(supplyRoster(), /PILOT_ROSTER_CHANGED/);
});

test("唯讀工單與派送環境拒收包裝金鑰或原始紀錄密鑰", () => {
  assert.equal(publicWorkerEnvironment(), true);
  for (const key of ["CAFECA_PILOT_WRAP_KEY", "CALOUD_GEN_CAFECA_PILOT_WRAP_KEY", "CAFECA_RECORD_SECRET",
    "LOGIN_SIGNING_KEY", "CAFECA_IDENTITY_VAULT_KEY", "DEPLOYER_PRIVATE_KEY", "SESSION_SECRET", "CRON_SECRET"]) {
    e[key] = randomWrapper();
    assert.equal(publicWorkerEnvironment(), false);
    delete e[key];
  }
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { emptyStore } from "../store";
import { initialize } from "../federation/vault";
import { checkFederation } from "../federation/startup";
import { localRotationReport, rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } from "./identity-rotation";
import { validateStore } from "./snapshot";

async function fixture() {
  const s = emptyStore(), source = temporaryKeys(), target = temporaryKeys();
  Object.assign(process.env, {
    PUBLIC_ORIGIN: "https://id.example", CAFECA_MODE: "development", CAFECA_FEDERATION: "private", KEY_BACKEND: "local",
    CAFECA_RECORD_SECRET: source.record, SESSION_SECRET: source.session, CAFECA_IDENTITY_VAULT_KEY: source.vault.toString("hex"),
    LOGIN_SIGNING_KEY: randomBytes(32).toString("hex"),
  });
  await initialize(s, "private");
  return { s, opts: { source, target, documents: [], origins: [] } };
}

test("私鑰、代理、在途交易與未知欄位明確阻擋離線換鑰，原始資料不動", async () => {
  const { s, opts } = await fixture();
  assert.throws(() => validateStore({ ...s, unknown: true }), /UNKNOWN_SCHEMA/);
  assert.throws(() => validateStore({ ...s, kyc: [] }), /STORE_INVALID/);
  const cases = [
    [{ agents: { old: {} } }, "LEGACY_OPERATOR_UNSUPPORTED"],
    [{ borgSettings: { keys: { secret: { source: "sealed", sealed: "synthetic" } } } }, "BORG_KEYS_REQUIRE_HSM"],
    [{ borgSettings: { sourceKeyRefs: {} } }, "BORG_KEYS_REQUIRE_HSM"],
    [{ anchorOutbox: [{ pendingTx: "pending" }] }, "PENDING_TRANSACTION"],
    [{ aiAgentConnections: { a: { sub: "one", agentId: "a" }, b: { sub: "one", agentId: "a" } } }, "AGENT_ALIAS_CONFLICT"],
  ] as const;
  for (const [changes, code] of cases) {
    const input = Object.assign(structuredClone(s), changes);
    const original = structuredClone(input);
    assert.deepEqual(localRotationReport(input).blockers, [code]);
    await assert.rejects(rotateIdentityData(input, opts), new RegExp(code));
    assert.deepEqual(input, original);
  }
});

test("輪替保留防重送紀錄，終止短期授權與配對，密封包不能用在其他快照", async () => {
  const { s, opts } = await fixture();
  s.usedLoginProofs = { spent: Date.now() + 10000 };
  s.federationGrants = { expired: "test" };
  s.staffInvites = { invite: { name: "test", by: "test", roles: ["admin"], exp: Date.now() + 10000, used: false } };
  const original = structuredClone(s);
  const { projection } = await rotateIdentityData(s, opts);
  const packet = rotationPacket(s, projection, opts.target);
  const result = verifyRotationPacket(s, packet, opts.target);
  assert.deepEqual(result.usedLoginProofs, s.usedLoginProofs);
  assert.deepEqual(result.federationGrants, {});
  assert.deepEqual(result.staffInvites, {});
  assert.deepEqual(s, original);
  assert.throws(() => verifyRotationPacket({ ...s, usedLoginProofs: {} }, packet, opts.target), /SNAPSHOT_CHANGED/);
});

test("禁止跨用途重用登入、工作階段、文件、HSM 物件或預備金鑰", async () => {
  const { s, opts } = await fixture();
  await checkFederation(s);
  const key = randomBytes(32);
  for (const overrides of [
    { CAFECA_DOCUMENT_STORAGE_KEY: opts.source.vault.toString("base64url") },
    { NEXT_SESSION_SECRET: process.env.LOGIN_SIGNING_KEY! },
    { PKCS11_LOGIN_LABEL: "same", PKCS11_DISCLOSURE_LABEL: "same" },
  ]) {
    Object.assign(process.env, overrides);
    try { await assert.rejects(checkFederation(s), /key_reused/); }
    finally { for (const k of Object.keys(overrides)) delete process.env[k]; }
  }
  await assert.rejects(rotateIdentityData(s, { ...opts, source: { ...opts.source, document: key },
    target: { ...opts.target, document: opts.source.vault } }), /KEY_REUSED/);
});

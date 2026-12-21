import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, sign } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folder, pair } from "@/test/migration";
import { activePair, enroll, pendingPair } from "./enrollment";
import { change, commit, controlFor, frozen } from "./control";
import { origin, production, ticket, type Pair, type Side } from "./model";
import { deliver, descriptor, fingerprint, receiveSecret, recipient } from "./receiver";
import { envelope } from "./transport";

function setup() {
  const { target, targetEnv, privateKey } = pair();
  const dir = folder();
  const d = descriptor(target);
  const e = {
    ...targetEnv,
    CALOUD_ORIGIN: production,
    CALOUD_HOST: new URL(production).hostname,
    CALOUD_BRANCH: "main",
    SESSION_SECRET: randomBytes(32).toString("hex"),
    CAFECA_MIGRATION_PIN: fingerprint(d),
    CAFECA_MIGRATION_PAIR: "",
    CAFECA_MIGRATION_ROLE: "",
  };
  const command = (action: string, payload = "", side: Side = "target") => {
    const data = JSON.stringify(envelope({ id: target.id, side }, action, 0, payload));
    return { descriptor: d, data, auth: sign(null, Buffer.from(data), privateKey).toString("base64url") };
  };
  return { dir, target, raw: targetEnv.CAFECA_MIGRATION_PAIR, e, command };
}

test("公開指紋不授予配對權限。限制正式主機、分支、操作人、站點與作業，不在其他環境建立收件檔", async () => {
  const { dir, e, command, raw } = setup();
  const request = command("recipient");
  for (const override of [
    { CALOUD_ENV: "verify" },
    { CALOUD_ENV: "staging" },
    { CALOUD_ENV: "" },
    { CALOUD_HOST: "other.caloud.tw" },
    { CALOUD_ORIGIN: "https://other.caloud.tw" },
    { CALOUD_BRANCH: "dev" },
    { CAFECA_MIGRATION_PROJECT: "" },
    { CAFECA_MIGRATION_PROJECT: undefined },
    { CAFECA_MIGRATION_PROJECT: ticket() },
    { CAFECA_MIGRATION_ROLE: "source" },
    { CAFECA_MIGRATION_PAIR: raw },
    { CAFECA_MIGRATION_MOUNT: ticket() },
    { CAFECA_MIGRATION_PIN: "" },
    { PUBLIC_ORIGIN: "https://cafeca.io" },
    { CAFECA_BORG_NODE: "0" },
  ]) {
    await assert.rejects(enroll(request, dir, { ...e, ...override }), /ENROLLMENT_DISABLED/);
  }
  await assert.rejects(enroll({ ...request, auth: setup().command("recipient").auth }, dir, e), /UNAUTHENTICATED/);
  await assert.rejects(enroll(setup().command("recipient"), dir, e), /UNAUTHENTICATED/);
  await assert.rejects(enroll(command("recipient", "", "source"), dir, e), /INVALID_ENVELOPE/);
  await assert.rejects(enroll(command("activate"), dir, e), /INVALID_ACTION/);
  await assert.rejects(activePair(dir, e), /PAIR_REQUIRED/);
  assert.throws(() => readdirSync(dir.control), /ENOENT/);
});

test("雙重簽署安裝只接受原配對，明文不落盤。重啟及重送安全，錯誤的 session、竄改和跨站皆無法取用", async () => {
  const { dir, e, command, raw, target } = setup();
  const to = await enroll(command("recipient"), dir, e);
  const bad = await deliver(to, setup().raw);
  await assert.rejects(enroll(command("install", JSON.stringify(bad)), dir, e), /PAIR_MISMATCH/);
  const box = await deliver(to, raw);
  const request = command("install", JSON.stringify(box));
  const result = await enroll(request, dir, e);
  assert.ok(!JSON.stringify([to, request, result]).includes(raw));
  assert.deepEqual(await enroll(request, dir, e), result);
  const files = readdirSync(dir.control);
  assert.equal(files.length, 1);
  const file = join(dir.control, files[0]);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  const encrypted = readFileSync(file, "utf8");
  assert.ok(!encrypted.includes(target.key.toString("base64url")));
  assert.deepEqual(await activePair(dir, { ...e }), { ...target, rehearsalOnly: true });
  await assert.rejects(activePair(dir, { ...e, CALOUD_ENV: "staging" }), /ENROLLMENT_DISABLED/);
  await assert.rejects(activePair(dir, { ...e, SESSION_SECRET: e.SESSION_SECRET + "x" }), /INVALID_PACKAGE/);
  writeFileSync(file, "x" + encrypted);
  await assert.rejects(activePair(dir, e), /INVALID_PACKAGE/);
  await assert.rejects(enroll(request, dir, e), /INVALID_PACKAGE/);
  assert.deepEqual(readdirSync(dir.original), []);
});

test("目標已寫入控制紀錄後，使用原專案設定重啟仍可驗簽並停寫，演練資料不掛載", async () => {
  const { dir, e, raw, command } = setup();
  const { mount } = await import("./startup");
  const to = await enroll(command("recipient"), dir, e);
  await enroll(command("install", JSON.stringify(await deliver(to, raw))), dir, e);
  const p = await activePair(dir, e);
  commit(
    p,
    change("receive", "peer", 0),
    (s) => {
      s.phase = "TRANSFERRING";
    },
    dir,
    e.SESSION_SECRET,
  );
  const old = { ...process.env };
  try {
    Object.assign(process.env, e);
    const state = mount(dir);
    assert.equal(state?.phase, "TRANSFERRING");
    assert.equal(state?.epoch, 0);
    assert.equal(state?.id, (await activePair(dir)).id);
    assert.equal(frozen(dir), true);
    assert.equal(process.env.CAFECA_MIGRATION_MOUNT, undefined);
    delete process.env.CAFECA_MIGRATION_PROJECT;
    await assert.rejects(activePair(dir), /ENROLLMENT_DISABLED/);
    assert.throws(() => mount(dir), /WRONG_ENVIRONMENT/);
    assert.equal(frozen(dir), true);
  } finally {
    process.env = old;
  }
});

test("收件票證綁定站點、用途、工作暫存與時效", async (t) => {
  const { e } = setup();
  const scope = { side: "target" as const, pin: e.CAFECA_MIGRATION_PIN };
  const to = await recipient(scope, "pair", e.SESSION_SECRET);
  const packet = await deliver(to, "probe");
  assert.equal(await receiveSecret(scope, "pair", packet, e.SESSION_SECRET), "probe");
  await assert.rejects(
    receiveSecret({ ...scope, side: "source" }, "pair", packet, e.SESSION_SECRET),
    /INVALID_PACKAGE/,
  );
  await assert.rejects(receiveSecret(scope, "probe", packet, e.SESSION_SECRET), /INVALID_PACKAGE/);
  await assert.rejects(
    receiveSecret(scope, "pair", { ...packet, box: packet.box + "xyz" }, e.SESSION_SECRET),
    /INVALID_PACKAGE/,
  );
  t.mock.method(Date, "now", () => 4102444800000);
  await assert.rejects(receiveSecret(scope, "pair", packet, e.SESSION_SECRET), /RECIPIENT_EXPIRED/);
});

test("只有 production 進入接收維護模式，演練憑證不能停寫、切換、接管或收取最終快照", async () => {
  const { dir, e, target } = setup();
  const p: Pair = { ...target, rehearsalOnly: true };
  const source: Pair = { ...p, side: "source" };
  const { operator } = await import("./operator");
  const { sourceAction, peerAction } = await import("./workflow");
  const stop = () => assert.fail();
  await assert.rejects(sourceAction(source, change("freeze", "admin", 0), stop, "test", dir), /REHEARSAL_ONLY/);
  for (const action of ["route", "seal", "release", "activate", "finish", "halt"]) {
    await assert.rejects(operator(p, envelope(p, action, 0), stop, dir), /REHEARSAL_ONLY/);
  }
  await assert.rejects(peerAction(p, envelope(p, "receive", 0, '{"kind":"final"}'), stop, dir), /REHEARSAL_ONLY/);
  const old = { ...process.env };
  try {
    Object.assign(process.env, e);
    for (const env of ["production", "verify", "staging"]) {
      process.env.CALOUD_ENV = env;
      assert.equal(frozen(dir), env === "production");
    }
  } finally {
    process.env = old;
  }
});

test("原站以固定 HTTPS 確認目標已安裝同一份配對。管理員核准前沒有站間權限，核准後無法提高權限", async () => {
  const { dir, e, raw, command } = setup();
  const local = folder();
  const host = {
    NODE_ENV: "production" as const,
    SESSION_SECRET: randomBytes(32).toString("hex"),
    PUBLIC_ORIGIN: origin,
  };
  const first = command("recipient", "", "source");
  const sponsor: typeof fetch = async (url, options) => {
    assert.equal(url, production + "/api/migration/enroll");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.credentials, "omit");
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body, { ...first, sponsor: true });
    return Response.json(await enroll(body, dir, e));
  };
  await assert.rejects(enroll(first, local, host, sponsor), /PAIR_REQUIRED/);
  await assert.rejects(
    enroll(first, local, host, async () => new Response(null, { status: 403 })),
    /TARGET_APPROVAL_REQUIRED/,
  );
  await assert.rejects(enroll(first, local, { ...host, CALOUD_ENV: "verify" }, sponsor), /ENROLLMENT_DISABLED/);
  const targetTo = await enroll(command("recipient"), dir, e);
  const targetBox = await deliver(targetTo, raw);
  await enroll(command("install", JSON.stringify(targetBox)), dir, e);
  await assert.rejects(enroll(command("install", JSON.stringify(targetBox), "source"), local, host), /INVALID_PACKAGE/);
  const sourceTo = await enroll(first, local, host, sponsor);
  await enroll(command("install", JSON.stringify(await deliver(sourceTo, raw)), "source"), local, host);
  await assert.rejects(activePair(local, host), /APPROVAL_REQUIRED/);
  const source = await pendingPair(local, host);
  assert.equal(source.side, "source");
  assert.ok(source.rehearsalOnly);
  assert.deepEqual(readdirSync(local.original), []);
  commit(source, change("connect", "admin", 0), () => {}, local, host.SESSION_SECRET);
  assert.deepEqual(await activePair(local, host), source);
  assert.throws(
    () => controlFor({ ...source, rehearsalOnly: undefined }, local, host.SESSION_SECRET),
    /REHEARSAL_ONLY/,
  );
  assert.deepEqual(readdirSync(local.original), []);
});

test("演練在記憶體內重做簽署、MAC 與資料密鑰核驗。不注入環境，不接收任意變數或硬體金鑰", async () => {
  const { rehearsalMaterial, keyRecipient, receiveKeys } = await import("./continuity");
  const { keyProof } = await import("./readiness");
  const { source, target } = pair();
  const p: Pair = { ...target, rehearsalOnly: true };
  const token = () => randomBytes(32).toString("hex");
  const e = {
    NODE_ENV: "test" as const,
    SESSION_SECRET: token(),
    KYC_SIGNER_KEY: "0x" + token(),
    DISCLOSURE_SIGNING_KEY: token(),
    KYC_PAIRWISE_KEY: token(),
    AGENT_PAIRWISE_KEY: token(),
    DEPLOYER_PRIVATE_KEY: "0x" + token(),
    PAYMASTER_SIGNER_KEY: "0x" + token(),
    CRON_SECRET: token(),
    UNRELATED: token(),
  };
  const old = { ...process.env };
  try {
    Object.assign(process.env, e);
    const a = await keyProof({ ...source, rehearsalOnly: true });
    const material = rehearsalMaterial(e);
    assert.equal(material.CAFECA_RECORD_SECRET, e.SESSION_SECRET);
    assert.ok(!("SESSION_SECRET" in material || "CRON_SECRET" in material || "UNRELATED" in material));
    assert.throws(() => rehearsalMaterial({ ...e, KEY_BACKEND: "pkcs11" }), /HSM_REQUIRED/);
    assert.throws(() => rehearsalMaterial({ ...e, PKCS11_PIN: "test" }), /HSM_REQUIRED/);
    process.env = { ...old, SESSION_SECRET: token() };
    const to = await keyRecipient(p, "probe");
    const box = await deliver(to, JSON.stringify(material));
    assert.ok(!JSON.stringify(box).includes(e.SESSION_SECRET));
    await assert.rejects(receiveKeys(p, "receive", box), /INVALID_PACKAGE/);
    await assert.rejects(receiveKeys(target, "probe", box), /WRONG_ENVIRONMENT/);
    const injected = await deliver(to, JSON.stringify({ ...material, NODE_OPTIONS: "arbitrary" }));
    await assert.rejects(receiveKeys(p, "probe", injected), /UNKNOWN_KEY/);
    const values = await receiveKeys(p, "probe", box);
    assert.deepEqual(values, material);
    const b = await keyProof(p, values);
    assert.equal(a.keys, b.keys);
    assert.notEqual(a.session, b.session);
    assert.notEqual(process.env.DEPLOYER_PRIVATE_KEY, e.DEPLOYER_PRIVATE_KEY);
    const c = await keyProof(p, { ...values, PAYMASTER_SIGNER_KEY: "0x" + token() });
    assert.notEqual(a.keys, c.keys);
    await assert.rejects(keyProof(p), /KEY_MISSING/);
    await assert.rejects(keyProof(p, { ...values, KYC_SIGNER_KEY: undefined }), /KEY_MISSING/);
    process.env.SESSION_SECRET = e.SESSION_SECRET;
    await assert.rejects(keyProof(p, values), /SESSION_NOT_ROTATED/);
  } finally {
    process.env = old;
  }
});

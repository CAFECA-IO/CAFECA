import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { generatePrivateKey } from "viem/accounts";
import { compareServiceKeys } from "./service-key-check";

const secret = () => randomBytes(32).toString("hex");

function offline(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "cafeca-offline-"));
  const cwd = resolve(import.meta.dirname, "../../..");
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const run = (action: string, folder: string, env: Record<string, string>, input = "", error?: RegExp) => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "--conditions", "react-server", "scripts/identity-rotation.mts", action, folder],
      { cwd, env: { NODE_ENV: "test", PATH: process.env.PATH, KEY_BACKEND: "local", PUBLIC_ORIGIN: "https://cafeca.io", ...env },
        input, encoding: "utf8" });
    for (const v of Object.values(env)) if (v.length >= 24) assert.ok(!(r.stdout + r.stderr).includes(v));
    if (error) {
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, error);
      assert.equal(r.stdout, "");
      return;
    }
    assert.equal(r.status, 0, r.stderr.slice(0, 160));
    return JSON.parse(r.stdout);
  };
  return { dir, run };
}

test("離線比對兩端服務金鑰，禁止跨用途重用、退役金鑰殘留、對調比對檔及過期重播", (t) => {
  const { dir, run } = offline(t);
  const key = randomBytes(32);
  const comparison = { CAFECA_ROTATION_CHECK_KEY: key.toString("hex") };
  const documentKey = () => generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
  const original = { ...comparison, CAFECA_DOCUMENT_SIGNING_KEY: documentKey(), CAFECA_DOCUMENT_STORAGE_KEY: randomBytes(32).toString("base64url"), KYC_SIGNER_KEY: generatePrivateKey(), CAFECA_RECORD_SECRET: secret(),
    LOGIN_SIGNING_KEY: secret(), BORG_SECRET: secret(), KYC_PAIRWISE_KEY: secret(), SESSION_SECRET: secret() };
  const target = { ...comparison, CAFECA_DOCUMENT_SIGNING_KEY: documentKey(),
    CAFECA_DOCUMENT_STORAGE_KEY: Buffer.from(original.SESSION_SECRET, "hex").toString("base64url"), KYC_SIGNER_KEY: generatePrivateKey(), SESSION_SECRET: secret(),
    BORG_SECRET: original.BORG_SECRET, CAFECA_RECORD_SECRET: original.LOGIN_SIGNING_KEY,
    LOGIN_SIGNING_KEY: secret(), KYC_REVIEW_TOKEN: secret(), GUARDIAN_SEED: "0x" + "0".repeat(64),
    DEPLOYER_PRIVATE_KEY: original.KYC_SIGNER_KEY, PAYMASTER_SIGNER_KEY: generatePrivateKey() };
  const next = { ...target, ANCHOR_PRIVATE_KEY: target.PAYMASTER_SIGNER_KEY };
  run("keys-source", dir, original);
  run("keys-target", dir, next);
  const result = run("keys-compare", dir, comparison);
  assert.equal(result.fullTransfer, false);
  assert.equal(result.authorityVerified, false);
  const states = Object.fromEntries(result.results.map((v: { role: string; state: string }) => [v.role, v.state]));
  for (const role of ["KYC_SIGNER_KEY", "LOGIN_SIGNING_KEY", "SESSION_SECRET", "CAFECA_DOCUMENT_SIGNING_KEY"]) assert.equal(states[role], "changed");
  for (const role of ["CAFECA_DOCUMENT_STORAGE_KEY", "BORG_SECRET", "CAFECA_RECORD_SECRET", "DEPLOYER_PRIVATE_KEY", "ANCHOR_PRIVATE_KEY", "PAYMASTER_SIGNER_KEY"])
    assert.equal(states[role], "reused");
  assert.equal(states.KYC_PAIRWISE_KEY, "removed_from_config");
  assert.equal(states.KYC_REVIEW_TOKEN, "remove_required");
  assert.equal(states.GUARDIAN_SEED, "invalid");
  assert.equal(states.DISCLOSURE_SIGNING_KEY, "target_missing");
  const packet = (side: string) => {
    const file = join(dir, "keys-" + side + ".sealed");
    assert.equal(lstatSync(file).mode & 0o777, 0o600);
    return readFileSync(file, "utf8");
  };
  const a = packet("source"), b = packet("target");
  for (const value of [...Object.values(original), ...Object.values(next)]) assert(!(a + b + JSON.stringify(result)).includes(value));
  assert.throws(() => compareServiceKeys(b, a, key), /vault_unavailable/);
  assert.throws(() => compareServiceKeys(a, b, randomBytes(32)), /vault_unavailable/);
  t.mock.method(Date, "now", () => new Date().getTime() + 31 * 60_000);
  assert.throws(() => compareServiceKeys(a, b, key), /CHECK_EXPIRED/);
});

test("離線指令只接受私有目錄，輸入樣本不變，新設定必須吻合原封包且拒絕覆寫", (t) => {
  const { dir, run } = offline(t);
  const source = join(dir, "source");
  const prepared = join(dir, "prepared");
  mkdirSync(source, { mode: 0o700 });
  mkdirSync(prepared, { mode: 0o700 });
  const env = { CAFECA_RECORD_SECRET: secret(), SESSION_SECRET: secret(), CAFECA_IDENTITY_VAULT_KEY: secret(), LOGIN_SIGNING_KEY: secret(), CAFECA_FEDERATION: "private" };
  const store = JSON.stringify({ handles: {}, profiles: {}, agents: {}, visa: [], visaChannels: {}, kyc: {},
    kycChallenges: {}, cardOrders: {}, pairings: {}, tickets: {} });
  writeFileSync(join(source, "store.json"), store, { mode: 0o600 });
  chmodSync(source, 0o750);
  run("inventory", source, env, "", /PRIVATE_DIRECTORY_REQUIRED/);
  chmodSync(source, 0o700);
  assert.equal(run("init-private", source, env).mode, "private");
  run("init-private", source, env, "", /CHECK_FAILED/);
  const initialized = readFileSync(join(source, "store.initialized.json"), "utf8");
  assert.equal(readFileSync(join(source, "store.json"), "utf8"), store);
  writeFileSync(join(prepared, "store.json"), initialized, { mode: 0o600 });
  const existing = join(dir, "existing");
  mkdirSync(existing, { mode: 0o700 });
  writeFileSync(join(existing, "store.json"), JSON.stringify({ ...JSON.parse(store), staff: { one: {} } }), { mode: 0o600 });
  run("init-private", existing, env, "", /EMPTY_STORE_REQUIRED/);
  const input = JSON.stringify({ documents: [], origins: [] });
  assert.equal(run("verify", prepared, env, input).packetSaved, false);
  run("rotate", prepared, env, input, /vault_unavailable/);
  const target = { ...env, CAFECA_IDENTITY_VAULT_KEY: secret(), CAFECA_RECORD_SECRET: secret(), SESSION_SECRET: secret(), LOGIN_SIGNING_KEY: secret() };
  const rotation = { ...env, NEXT_IDENTITY_VAULT_KEY: target.CAFECA_IDENTITY_VAULT_KEY,
    NEXT_RECORD_SECRET: target.CAFECA_RECORD_SECRET, NEXT_SESSION_SECRET: target.SESSION_SECRET };
  assert.equal(run("rotate", prepared, rotation, input).packetSaved, true);
  run("materialize", prepared, { ...target, SESSION_SECRET: secret() }, "", /ROTATION_SNAPSHOT_CHANGED/);
  assert.equal(run("materialize", prepared, target).mode, "private");
  const file = join(prepared, "store.rotated.json");
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  const rotated = readFileSync(file, "utf8");
  assert.notEqual(rotated, initialized);
  run("materialize", prepared, target, "", /CHECK_FAILED/);
  assert.equal(readFileSync(file, "utf8"), rotated);
  assert.equal(lstatSync(join(prepared, "identity.rotated")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(prepared, "store.json"), "utf8"), initialized);
});

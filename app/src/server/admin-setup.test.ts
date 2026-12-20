import assert from "node:assert/strict";
import { before, test } from "node:test";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { adminSetup, setupOrigin, setupVerifier } from "./admin-setup";
import { sandbox } from "../test/sandbox";

const origin = "https://wallet.example";
const code = randomBytes(24).toString("base64url");
const expiresAt = Date.now() + 60_000;
const verifier = setupVerifier(origin, expiresAt, code);
sandbox({ PUBLIC_ORIGIN: origin, KYC_REVIEW_TOKEN: "", CAFECA_ADMIN_SETUP: "" });

let staff: typeof import("./kyc-review");
let store: typeof import("./store");
before(async () => {
  staff = await import("./kyc-review");
  store = await import("./store");
});

test("註冊碼只接受正確的網站、截止時間和原碼，過期與錯誤設定不退回舊密碼", () => {
  for (const site of ["https://name@wallet.example", "https://wallet.example/path", "http://wallet.example", "bad"])
    assert.equal(setupOrigin(site), null);
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PUBLIC_ORIGIN: origin + "/", CAFECA_ADMIN_SETUP: verifier, KYC_REVIEW_TOKEN: "old" };
  const current = adminSetup(env);
  assert.ok(current.state === "ready");
  assert.ok(current.accepts(code));
  assert.ok(current.accepts(code + "\n"));
  assert.ok(!current.accepts(verifier));
  assert.ok(!current.accepts("old"));
  const extended = adminSetup({ ...env, CAFECA_ADMIN_SETUP: verifier.replace(String(expiresAt), String(expiresAt + 1000)) });
  assert.ok(extended.state === "ready" && !extended.accepts(code));
  assert.equal(adminSetup({ ...env, PUBLIC_ORIGIN: "https://other.example" }).state, "invalid");
  assert.equal(adminSetup({ ...env, CAFECA_ADMIN_SETUP: "bad" }).state, "invalid");
  assert.equal(adminSetup({ ...env, CAFECA_ADMIN_SETUP: setupVerifier(origin, Date.now() - 1, code) }).state, "expired");
});

test("未設定時關閉，既有 KYC_REVIEW_TOKEN 仍可使用，預檢不建立人員或洩漏註冊碼", async () => {
  assert.deepEqual(await staff.staffStatus(), { bootstrap: false, setup: "missing" });
  await assert.rejects(staff.checkBootstrap(""), { status: 503 });
  process.env.KYC_REVIEW_TOKEN = randomBytes(20).toString("hex");
  assert.equal((await staff.staffStatus()).bootstrap, true);
  assert.deepEqual(await staff.checkBootstrap(process.env.KYC_REVIEW_TOKEN), { ok: true });
  process.env.CAFECA_ADMIN_SETUP = verifier;
  assert.deepEqual(await staff.staffStatus(), { bootstrap: true, setup: "ready", expiresAt });
  await assert.rejects(staff.checkBootstrap(process.env.KYC_REVIEW_TOKEN), { status: 401 });
  assert.deepEqual(await staff.checkBootstrap(code), { ok: true });
  assert.equal((await store.read()).staff, undefined);
  const audit = await readFile("data/audit/audit.jsonl", "utf8");
  for (const secret of [code, verifier, process.env.KYC_REVIEW_TOKEN]) assert.ok(!audit.includes(secret));
});

test("預檢後過期不得建立帳號，任一已存在的人員都會關閉首次註冊", async () => {
  process.env.CAFECA_ADMIN_SETUP = verifier;
  assert.deepEqual(await staff.checkBootstrap(code), { ok: true });
  process.env.CAFECA_ADMIN_SETUP = setupVerifier(origin, Date.now() - 1, code);
  assert.deepEqual(await staff.staffStatus(), { bootstrap: false, setup: "expired" });
  await assert.rejects(staff.checkBootstrap(code), { status: 410 });
  const passkey = {
    credentialId: randomBytes(24).toString("base64url"),
    qx: "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
    qy: "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
  };
  await assert.rejects(staff.bootstrapAdmin(code, "測試", passkey), { status: 410 });
  assert.equal((await store.read()).staff, undefined);
  process.env.CAFECA_ADMIN_SETUP = verifier;
  await store.update((s) => {
    s.staff = { a: { id: "a", name: "測試", roles: ["admin"], passkeys: [], active: false, createdAt: Date.now(), createdBy: "bootstrap" } };
  });
  assert.deepEqual(await staff.staffStatus(), { bootstrap: false, setup: "complete" });
  await assert.rejects(staff.checkBootstrap(code), { status: 409 });
  await assert.rejects(staff.bootstrapAdmin(code, "測試", passkey), { status: 409 });
  assert.deepEqual(Object.keys((await store.read()).staff ?? {}), ["a"]);
});

test("既有資料損壞時不開放首位註冊，也不以空白資料覆蓋", async () => {
  await mkdir("data", { recursive: true });
  for (const bad of ["{", "null", "[]", '{"staff":null}', '{"staff":[]}']) {
    await writeFile("data/store.json", bad);
    await assert.rejects(staff.staffStatus(), /無法讀取網站資料/);
    await assert.rejects(store.update(() => undefined), /無法讀取網站資料/);
    assert.equal(await readFile("data/store.json", "utf8"), bad);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandbox } from "../test/sandbox";

const root = sandbox();

test("standalone 建置後拒收環境檔和執行期掛載資料，日誌不包含檔名或內容", () => {
  const script = fileURLToPath(new URL("../../scripts/check-standalone.mjs", import.meta.url));
  const run = (dir: string) => spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8",
    env: { PATH: process.env.PATH, NODE_ENV: "test", CAFECA_STANDALONE: "1" } });
  for (const [i, name] of ["", "data", "data-next", "migration-control", ".env.production", "document.env",
    "deployments/.cafeca-pilot-supply", "deployments/.cafeca-pilot-supply.tmp",
    "offline/store.json", "offline/store.json.tmp", "store.json.bak123", "offline/document.env", "offline/rp-key.json",
    "store.initialized.json", "store.rotated.json", "offline/identity.rotated", "keys-source.sealed", "keys-target.sealed"].entries()) {
    const dir = join(root, "build" + i);
    const out = join(dir, ".next/standalone");
    mkdirSync(out, { recursive: true });
    mkdirSync(join(out, "offline"), { recursive: true });
    mkdirSync(join(out, "deployments"));
    writeFileSync(join(out, "server.js"), "test");
    if (name) writeFileSync(join(out, name), "SYNTHETIC_PRIVATE_VALUE");
    const { status, stderr } = run(dir);
    if (!name) assert.equal(status, 0);
    else {
      assert.equal(status, 1);
      assert.match(stderr, /STANDALONE_UNSAFE_OUTPUT/);
      assert(!stderr.includes("SYNTHETIC_PRIVATE_VALUE") && !stderr.includes(name));
    }
  }
});

test("部署與自動修復只接受明確指定的登入模式及原站，拒絕多餘鏈資訊", () => {
  const script = fileURLToPath(new URL("../../scripts/check-signin.mjs", import.meta.url));
  const origin = "https://id.example";
  const run = (input: unknown, mode: string, issuer = origin) => spawnSync(process.execPath, [script, issuer, mode],
    { input: JSON.stringify(input), encoding: "utf8" }).status;
  const off = { protocol: "cafeca-private", enabled: false, versions: [] };
  const active = { ...off, enabled: true, versions: [2], issuer: origin, jwks_uri: origin + "/api/federation/jwks",
    authorization_endpoint: origin + "/authorize", require_pushed_authorization_requests: true, cafeca_modes_supported: ["A"] };
  assert.equal(run(off, ""), 0);
  assert.equal(run(active, "private"), 0);
  assert.equal(run(off, "private"), 1);
  assert.equal(run(active, "demo"), 1);
  assert.equal(run(active, "private", "https://other.example"), 1);
  assert.equal(run({ ...active, chain: {} }, "private"), 1);
  assert.equal(run({ ...active, cafeca_modes_supported: ["A", "B"] }, "private"), 1);
});

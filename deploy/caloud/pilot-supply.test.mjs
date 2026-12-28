import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// Info: (20261227 - Luphia) 僅使用 Compose 的離線 config 指令。空白環境、合成值、無站台設定，不啟動任何服務。
test("原範本不啟用供應，合併後只有網站可取得該環境的專用包裝金鑰", t => {
  const home = mkdtempSync(join(tmpdir(), "cafeca-pilot-compose-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: home, DOCKER_CONFIG: home };
  const command = spawnSync("docker-compose", ["version"], { env }).status === 0 ? ["docker-compose"] : ["docker", "compose"];
  function render(stage, key, enabled) {
    const args = ["--env-file", "/dev/null", "-p", "synthetic-pilot", "-f", ".caloud/compose.yml"];
    if (enabled) args.push("-f", "deploy/caloud/pilot-supply.compose.yml");
    const result = spawnSync(command[0], [...command.slice(1), ...args, "config", "--format", "json"], {
      cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", timeout: 15_000,
      env: { ...env, CALOUD_ENV: stage, CALOUD_GEN_CAFECA_PILOT_WRAP_KEY: key },
    });
    assert.equal(result.status, 0, "需要 Docker Compose");
    return JSON.parse(result.stdout);
  }
  const generate = () => randomBytes(16).toString("hex");
  const prod = generate();
  for (const stage of ["production", "verify", "staging"]) {
    const key = stage === "production" ? prod : generate();
    const original = render(stage, key, false);
    const expanded = render(stage, key, true);
    for (const compose of [original, expanded]) {
      for (const [source, target] of [["cafeca-orders", "/app/deployment-inbox"], ["cafeca-reward-status", "/app/funding-ledger"]]) {
        const mounts = Object.entries(compose.services).flatMap(([service, s]) =>
          (s.volumes ?? []).filter(v => v.source === source).map(v => [service, v.target, v.read_only]));
        assert.deepEqual(mounts, [["app", target, true]]);
      }
      assert(!/wallet-vault|cafeca-(deploy|claim)-wrap/.test(JSON.stringify(compose)));
    }
    assert(!JSON.stringify(original).includes(key));
    const e = expanded.services.app.environment;
    assert.equal(e.CAFECA_PILOT_SUPPLY, "sealed-v1");
    assert.equal(e.CALOUD_ENV, stage);
    assert(e.CAFECA_PILOT_WRAP_KEY === key);
    assert.equal(JSON.stringify(expanded).split(key).length, 2);
    if (stage !== "production") assert(!JSON.stringify(expanded).includes(prod));
    delete e.CAFECA_PILOT_SUPPLY;
    delete e.CAFECA_PILOT_WRAP_KEY;
    assert.deepEqual(expanded, original);
  }
});

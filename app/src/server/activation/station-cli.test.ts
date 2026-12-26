import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { syntheticPlans, testOrigin } from "@/test/pilot";
import { grantDigest, type Grant } from "./control";
import { certified, decodeSetting, hashOf } from "./trust";

test("離線工具原碼不上傳，兩名保管人不可共用簽章，錯用途或寬鬆檔案權限會拒簽", t => {
  const home = mkdtempSync(join(tmpdir(), "cafeca-station-cli-"));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const cwd = resolve(import.meta.dirname, "../../..");
  function run(args: string[], success = true, env = {}, script = "station") {
    const result = spawnSync(process.execPath, ["--conditions", "react-server", "--import", "tsx", "scripts/" + script + ".mts", ...args],
      { cwd, encoding: "utf8", timeout: 20_000, env: { HOME: home, NODE_ENV: "test", PATH: process.env.PATH, ...env } });
    assert.equal(result.status === 0, success, "station " + args[0]);
    return result.stdout.trim();
  }
  function create(args: string[]) {
    const before = new Set(readdirSync(home));
    const out = run(args);
    const fresh = readdirSync(home).filter(x => !before.has(x));
    assert.equal(fresh.length, 1);
    const path = join(home, fresh[0]);
    assert.equal(statSync(path).mode & 0o777, 0o700);
    return { out, path };
  }
  const custodian = () => {
    const { path, out } = create(["keygen"]);
    const key = join(path, "custodian.station-private.json");
    const { x, d } = JSON.parse(readFileSync(key, "utf8"));
    assert.ok(out.includes(x) && !out.includes(d));
    return { x, key };
  };
  const a = custodian(), b = custodian();
  const custodians = [a.x, b.x];
  const site = { v: 2, project: "cafeca", volume: "synthetic", generation: 1, environment: "production",
    purpose: "pilot", rpId: "pilot.example", origin: "https://pilot.example", custodians };
  const profile = join(home, "station.json");
  writeFileSync(profile, JSON.stringify(site));
  assert.deepEqual(decodeSetting(run(["profile", profile]).split("=")[1]), site);
  const { path, out } = create(["claim", hashOf("station"), hashOf("backup"), "first"]);
  const request = join(path, "request.json");
  const codePath = join(path, "one-time-code.txt");
  const code = readFileSync(codePath, "utf8").trim();
  assert.match(code, /^[\w-]{32}$/);
  assert.equal(statSync(codePath).mode & 0o777, 0o600);
  assert.ok(!out.includes(code) && !readFileSync(request, "utf8").includes(code));
  const sign = (key: string) => run(["sign", "claim", request, key]);
  const sig = sign(a.key);
  const result = run(["combine", "claim", request, profile, sig, sign(b.key)]);
  assert.ok(result.startsWith("CAFECA_ADMIN_SETUP=v2.") && !result.includes(code));
  const g = certified<Grant>("claim", decodeSetting(result.split("v2.")[1]), custodians);
  assert.equal(g.digest, grantDigest(g, code));
  run(["combine", "claim", request, profile, sig, sig], false);
  run(["sign", "release", request, a.key], false);
  run(["keygen"], false, { CALOUD_ENV: "production" });
  const write = (name: string, value: unknown) => {
    const file = join(home, name + ".json");
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    return file;
  };
  const pilotSite = write("pilot", { ...site, origin: testOrigin, rpId: new URL(testOrigin).hostname, environment: "production" });
  const plans = syntheticPlans();
  const roster = write("roster", { origin: testOrigin, project: site.project, anchor: hashOf(site), commit: "c".repeat(40),
    trust: hashOf("authorities"), operators: [hashOf("admin")], credentials: [hashOf(1), hashOf(2)].sort() });
  const evidence = write("review", { image: hashOf("image"), compose: hashOf("compose"), runner: hashOf("runner"),
    restore: hashOf("restore"), callbacks: [], scopes: ["openid"], expires: Date.now() + 600_000 });
  const sources = ["release", pilotSite, roster, evidence, write("wallet", plans.wallet), write("owner", plans.owner)];
  const policy = JSON.parse(run(sources, true, {}, "pilot"));
  const input = write("request", policy);
  assert.equal(JSON.parse(run(["review", pilotSite, input], true, {}, "pilot")).limits.maximum, "22055820050000000");
  run(sources, false, { CALOUD_ENV: "production" }, "pilot");
  run(["sign", "pilot-release", input, a.key, profile], false);
  run(["sign", "release", input, a.key], false);
  const signPilot = (key: string) => run(["sign", "pilot-release", input, key, pilotSite]);
  const one = signPilot(a.key), two = signPilot(b.key);
  const joined = run(["combine", "pilot-release", input, pilotSite, one, two]);
  assert.ok(joined.startsWith("CAFECA_RELEASE=") && joined.length <= 32768);
  assert.deepEqual(certified("pilot-release", decodeSetting(joined.split("=")[1]), custodians), policy);
  run(["combine", "pilot-release", input, pilotSite, one, one], false);
  chmodSync(a.key, 0o644);
  run(["sign", "claim", request, a.key], false);
});

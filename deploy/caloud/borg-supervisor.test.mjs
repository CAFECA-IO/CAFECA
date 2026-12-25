import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const compose = readFileSync(new URL("../../.caloud/compose.yml", import.meta.url), "utf8");
const script = compose.split("  borg-node:\n")[1].split("      - |\n")[1].split("\n  # Info:")[0]
  .replace(/^        /gm, "").replaceAll("$$", "$").replace("boot=/history-init; data=/history", "boot=.; data=.")
  .replaceAll(/sleep [0-9]+/g, "sleep 0.06");

// Info: (20261225 - Luphia) 以互斥的拋棄式假節點執行 Compose 的啟動命令。未取得鎖就啟動會留下 overlap。
const fake = `#!/usr/bin/env node
const fs = require("node:fs");
const log = item => fs.appendFileSync("trace", item + "\\n");
const warm = process.argv.includes("--rpc-storage");
if (!process.argv.includes("--archive") || !process.argv.includes("--node-key") || process.argv.includes("--key")) process.exit(4);
if (!process.argv.includes(warm ? "0.0.0.0:8556" : "0.0.0.0:8555")) process.exit(5);
try { fs.writeFileSync("using-db", "locked", {flag:"wx"}); } catch { log("overlap"); process.exit(7); }
const close = () => { fs.unlinkSync("using-db"); log("closed"); process.exit(0); };
process.on("SIGTERM", close);
process.on("SIGINT", close);
log(warm ? "warm" : "serve");
const calls = fs.readFileSync("trace", "utf8").trim().split("\\n").length;
const set = (path, value) => { fs.writeFileSync(path + ".tmp", value + "\\n"); fs.renameSync(path + ".tmp", path); };
if (calls === 1) {
  set("action", "other refill 1");
  setTimeout(() => { log("stale-ignored"); set("action", "local refill 2"); }, 180);
} else if (calls === 4 && warm) {
  set("action", "local refill 3");
} else if (calls === 6 && warm) {
  if (process.env.LEASE === "expired") set("heartbeat", "local 1");
  else set("action", "local follow 4");
} else {
  setTimeout(close, 160);
}
setTimeout(close, 2200);
`;
for (const lease of ["valid", "expired"]) {
  test("新舊 RPC 互斥且忽略過期發布命令，租約 " + lease, t => {
    const tmp = mkdtempSync(join(tmpdir(), "cafeca-borg-supervisor-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const put = (name, data) => writeFileSync(join(tmp, name), data, { mode: 0o700, flag: "wx" });
    put("genesis.json", readFileSync(new URL("../../app/scripts/borg/genesis.json", import.meta.url)));
    put("checkpoint", "genesis");
    put("prefetched", "genesis");
    put("action", "local refill 0\n");
    put("heartbeat", "local " + Math.floor(Date.now() / 1000) + "\n");
    put("borg-chain", fake);
    const out = spawnSync("/bin/sh", ["-ec", script], {
      env: { CALOUD_ENV: "production", CAFECA_PEER_DEPLOYMENT: "local", PATH: tmp + ":" + process.env.PATH, LEASE: lease },
      cwd: tmp, encoding: "utf8", timeout: 9000,
    });
    assert.equal(out.signal, null, out.stderr);
    assert.equal(out.status, 1, out.stderr);
    assert.equal(readFileSync(join(tmp, "trace"), "utf8").trim().replaceAll("\n", " "),
      "serve stale-ignored closed warm closed warm closed serve closed");
  });
}

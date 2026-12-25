import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Info: (20261225 - Luphia) 不繼承工作站或 Caloud 的部署、憑證與簽署設定。託管案例會自行建立臨時卷及合成設定。
const home = mkdtempSync(join(tmpdir(), "cafeca-tests-"));
try {
  const args = ["--conditions", "react-server", "--import", "tsx", "--test", ...process.argv.slice(2), "src/**/*.test.ts"];
  const run = spawnSync(process.execPath, args, {
    stdio: "inherit",
    env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), NODE_ENV: "test" },
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}

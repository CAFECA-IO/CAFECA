import { lstatSync, readFileSync } from "node:fs";
import { BORG_NODE } from "../src/server/borg-node";
import { projectReader } from "../src/server/activation/contract-chain";
import { finalized } from "../src/server/activation/contracts";
import { deliver, dispatchProof } from "../src/server/activation/worker";
import { digestPattern, requireCondition } from "../src/server/activation/trust";

// Info: (20261225 - Luphia) 獨立工作程序。預設僅核對，無 HTTP 收件端、任意 RPC、伺服器簽章、改設定或自動重試功能。
async function run() {
  const [mode, file, dir] = process.argv.slice(2);
  const anchor = process.env.CAFECA_WORKER_ANCHOR;
  requireCondition(process.argv.length === 5 && ["check", "submit"].includes(mode) && process.env.CAFECA_DEPLOY_WORKER === "1" &&
    anchor && digestPattern.test(anchor) && process.env.CAFECA_BORG_NODE === "1" &&
    !Object.entries(process.env).some(([k, v]) => v && /PRIVATE_KEY|SIGNING_KEY|SESSION_SECRET|VAULT_KEY|PKCS11|SIGNER_KEY|CRON_SECRET/.test(k)),
  "ISOLATION_REQUIRED");
  const st = lstatSync(file);
  requireCondition(st.isFile() && st.nlink === 1 && st.size <= 2_097_152 && (st.mode & 0o077) === 0 && st.uid === process.getuid?.(),
    "PRIVATE_PACKET_REQUIRED");
  const { b, built, steps, expires, pin } = await dispatchProof(JSON.parse(readFileSync(file, "utf8")), anchor);
  const client = projectReader();
  return deliver(client, built, BORG_NODE.chainId, b.completed, steps, dir, expires, async () => (await finalized()).height, mode === "submit", pin);
}
run().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error("DEPLOYMENT_STOPPED 請核對派送授權、節點、nonce、餘額、日誌與最終收據，結果不明時禁止重送");
  process.exitCode = 1;
});

import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { env } from "../src/server/env";
import { finishCapture, initialize, vaultKey } from "../src/server/federation/vault";
import { pairwiseMac } from "../src/server/keys";
import { readJson, validateStore } from "../src/server/migration/inventory";
import { localRotationReport, rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } from "../src/server/migration/identity-rotation";
import { check, paths } from "../src/server/migration/model";
import { HttpError } from "../src/server/http-error";
import { compareServiceKeys, serviceCheckPacket } from "../src/server/migration/service-key-check";

// Info: (20261222 - Luphia) 只讀指定的離線副本。輸出使用獨立檔名、拒絕覆寫，永遠不修改線上資料卷。
async function run() {
  const [op, input, extra] = process.argv.slice(2);
  check(input && !extra && ["inventory", "init-capture", "init-private", "private", "verify", "rotate",
    "keys-source", "keys-target", "keys-compare"].includes(op), "USAGE");
  const stat = lstatSync(input);
  check(stat.isDirectory() && (stat.mode & 0o077) === 0 && stat.uid === process.getuid?.(), "PRIVATE_DIRECTORY_REQUIRED");
  const folder = realpathSync(input);
  for (const path of Object.values(paths())) {
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    const active = realpathSync(path);
    check(folder !== active && !folder.startsWith(active + sep), "OFFLINE_COPY_REQUIRED");
  }
  const write = (name: string, body: string) => writeFileSync(join(folder, name), body, { flag: "wx", mode: 0o600, flush: true });
  if (op.startsWith("keys-")) {
    const key = vaultKey(process.env.CAFECA_ROTATION_CHECK_KEY ?? "");
    const packet = (name: string) => {
      const path = join(folder, name);
      const file = lstatSync(path);
      check(file.isFile() && file.nlink === 1 && !(file.mode & 0o077) && file.size <= 65_536, "CHECK_INVALID");
      return readFileSync(path, "utf8");
    };
    if (op === "keys-compare") return compareServiceKeys(packet("keys-source.sealed"), packet("keys-target.sealed"), key);
    const side = op === "keys-source" ? "source" : "target";
    write(op + ".sealed", await serviceCheckPacket(side, key));
    return { side, fullTransfer: false };
  }
  const s = readJson(join(folder, "store.json"));
  validateStore(s);
  if (op === "inventory") return localRotationReport(s);
  if (op === "init-capture" || op === "init-private" || op === "private") {
    if (op === "private") await finishCapture(s);
    else await initialize(s, op === "init-capture" ? "capture" : "private");
    write("store.initialized.json", JSON.stringify(s));
    return localRotationReport(s);
  }
  check(!process.stdin.isTTY, "PRIVATE_INPUT_REQUIRED");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    check(bytes <= 16 * 1024 ** 2, "SIZE_LIMIT");
    chunks.push(chunk);
  }
  const { documents, origins } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  check(Array.isArray(documents) && Array.isArray(origins), "INVALID_INPUT");
  const source = { vault: vaultKey(), record: env.recordSecret(), session: env.sessionSecret() };
  const target = op === "verify" ? temporaryKeys() : {
    vault: vaultKey(process.env.NEXT_IDENTITY_VAULT_KEY ?? ""),
    session: process.env.NEXT_SESSION_SECRET ?? "", record: process.env.NEXT_RECORD_SECRET ?? "",
  };
  const result = await rotateIdentityData(s, { source, target, legacy: pairwiseMac(), documents, origins });
  const packet = rotationPacket(s, result.projection, target);
  const isolated = verifyRotationPacket(s, packet, target);
  const report = localRotationReport(s);
  check(JSON.stringify(isolated.identityKeys) === JSON.stringify(s.identityKeys) &&
    JSON.stringify(isolated.staff) === JSON.stringify(s.staff), "CREDENTIAL_CHANGED");
  if (op === "rotate") write("identity.rotated", packet);
  return { ...result.verified, packetSaved: op === "rotate", unknownOrigins: report.unknownOrigins, fullTransfer: false };
}

try {
  console.log(JSON.stringify(await run()));
} catch (e) {
  const code = e instanceof HttpError && /^[a-zA-Z_]{1,64}$/.test(e.message) ? e.message : "CHECK_FAILED";
  console.error(code === "USAGE" ? "migration:identity inventory|init-capture|init-private|private|verify|rotate|keys-source|keys-target|keys-compare <offline-directory>" : code);
  process.exitCode = 1;
}

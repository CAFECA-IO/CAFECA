import { linkSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { join, sep } from "node:path";
import { env } from "../src/server/env";
import { initialize, vaultKey } from "../src/server/federation/vault";
import { storageKey } from "../src/server/document-storage";
import { emptyStore } from "../src/server/store";
import { checkFederation } from "../src/server/federation/startup";
import { validateStore } from "../src/server/rotation/snapshot";
import { localRotationReport, rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } from "../src/server/rotation/identity-rotation";
import { check } from "../src/server/rotation/check";
import { HttpError } from "../src/server/http-error";
import { compareServiceKeys, serviceCheckPacket } from "../src/server/rotation/service-key-check";

// Info: (20261222 - Luphia) 只讀指定的離線副本。輸出使用獨立檔名、拒絕覆寫，永遠不修改線上資料卷。
async function run() {
  const [op, input, extra] = process.argv.slice(2);
  check(input && !extra && ["inventory", "init-private", "verify", "rotate", "materialize",
    "keys-source", "keys-target", "keys-compare"].includes(op), "USAGE");
  const stat = lstatSync(input);
  check(stat.isDirectory() && (stat.mode & 0o077) === 0 && stat.uid === process.getuid?.(), "PRIVATE_DIRECTORY_REQUIRED");
  const folder = realpathSync(input);
  for (const path of ["data", "data-next", "migration-control"]) {
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    const active = realpathSync(path);
    check(folder !== active && !folder.startsWith(active + sep), "OFFLINE_COPY_REQUIRED");
  }
  const write = (name: string, body: string) => {
    const temp = join(folder, "." + randomUUID());
    writeFileSync(temp, body, { flag: "wx", mode: 0o600, flush: true });
    try {
      linkSync(temp, join(folder, name));
    } finally {
      unlinkSync(temp);
    }
  };
  const read = (name: string, limit = 512 * 1024 ** 2) => {
    const path = join(folder, name);
    const file = lstatSync(path);
    check(file.isFile() && file.nlink === 1 && file.uid === stat.uid && !(file.mode & 0o077) &&
      file.size > 0 && file.size <= limit, "PRIVATE_FILE_REQUIRED");
    return readFileSync(path, "utf8");
  };
  if (op.startsWith("keys-")) {
    const key = vaultKey(process.env.CAFECA_ROTATION_CHECK_KEY ?? "");
    const packet = (name: string) => read(name, 65_536);
    if (op === "keys-compare") return compareServiceKeys(packet("keys-source.sealed"), packet("keys-target.sealed"), key);
    const side = op === "keys-source" ? "source" : "target";
    write(op + ".sealed", await serviceCheckPacket(side, key));
    return { side, fullTransfer: false };
  }
  const fresh = op === "init-private" && !lstatSync(join(folder, "store.json"), { throwIfNoEntry: false });
  const s: unknown = fresh ? emptyStore() : JSON.parse(read("store.json"));
  validateStore(s);
  if (op === "inventory") return localRotationReport(s);
  check(process.env.CAFECA_FEDERATION === "private", "PRIVATE_MODE_REQUIRED");
  if (op === "init-private") {
    // Info: (20261224 - Luphia) 新站只接受空資料，避免遺失目錄時為既有帳戶另配機構代號。
    check(Object.values(s).every(v => v && typeof v === "object" && !Object.keys(v).length), "EMPTY_STORE_REQUIRED");
    check(!localRotationReport(s).blockers.length, "UNSUPPORTED_DATA");
    await initialize(s, "private");
    await checkFederation(s);
    write("store.initialized.json", JSON.stringify(s));
    return localRotationReport(s);
  }
  const documentsEnabled = !!process.env.CAFECA_DOCUMENT_STORAGE_KEY || !!Object.keys(s.documents ?? {}).length;
  const source = { vault: vaultKey(), record: env.recordSecret(), session: env.sessionSecret(),
    document: documentsEnabled ? storageKey() : undefined };
  if (op === "materialize") {
    // Info: (20261224 - Luphia) 只載入新設定即可重開。原始快照、站台及各把新密鑰必須全部相符。
    const result = verifyRotationPacket(s, read("identity.rotated"), source);
    validateStore(result);
    await checkFederation(result);
    write("store.rotated.json", JSON.stringify(result));
    return localRotationReport(result);
  }
  await checkFederation(s);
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
  const target = op === "verify" ? { ...temporaryKeys(), document: documentsEnabled ? randomBytes(32) : undefined } : {
    document: documentsEnabled ? storageKey(process.env.NEXT_DOCUMENT_STORAGE_KEY ?? "") : undefined,
    vault: vaultKey(process.env.NEXT_IDENTITY_VAULT_KEY ?? ""),
    session: process.env.NEXT_SESSION_SECRET ?? "", record: process.env.NEXT_RECORD_SECRET ?? "",
  };
  const result = await rotateIdentityData(s, { source, target, documents, origins });
  const packet = rotationPacket(s, result.projection, target);
  const isolated = verifyRotationPacket(s, packet, target);
  check(JSON.stringify(isolated.identityKeys) === JSON.stringify(s.identityKeys) &&
    JSON.stringify(isolated.staff) === JSON.stringify(s.staff), "CREDENTIAL_CHANGED");
  if (op === "rotate") write("identity.rotated", packet);
  return { ...result.verified, packetSaved: op === "rotate" };
}

try {
  console.log(JSON.stringify(await run()));
} catch (e) {
  const code = e instanceof HttpError && /^[a-zA-Z_]{1,64}$/.test(e.message) ? e.message : "CHECK_FAILED";
  console.error(code === "USAGE" ? "identity:rotate inventory|init-private|verify|rotate|materialize|keys-source|keys-target|keys-compare <offline-directory>" : code);
  process.exitCode = 1;
}

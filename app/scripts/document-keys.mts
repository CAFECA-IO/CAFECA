import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2];
const repo = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
function privateDestination(dir: string) {
  try {
    const parent = realpathSync(dirname(resolve(dir)));
    return isAbsolute(dir) && parent !== repo && !parent.startsWith(repo + sep);
  } catch { return false; }
}
if (!dir || !privateDestination(dir)) {
  console.error("請指定版本庫外尚未建立的私有資料夾絕對路徑");
  process.exitCode = 2;
} else {
  mkdirSync(dir, { mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signing = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
  const storage = randomBytes(32).toString("base64url");
  writeFileSync(join(dir, "document.env"), "CAFECA_DOCUMENT_STORAGE_KEY=" + storage + "\nCAFECA_DOCUMENT_SIGNING_KEY=" + signing + "\n",
    { mode: 0o600, flag: "wx" });
  writeFileSync(join(dir, "document-public.pem"), publicKey.export({ format: "pem", type: "spki" }), { flag: "wx" });
  console.log("已建立 document.env 與 document-public.pem。僅公鑰可供獨立查驗，請個別保管並備份保密設定。");
}

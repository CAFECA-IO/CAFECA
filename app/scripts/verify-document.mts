import { readFileSync, statSync } from "node:fs";
import { verifyPacket } from "../src/server/document-evidence";
import type { Packet } from "../src/lib/document";

const [file, pem, origin] = process.argv.slice(2);
if (!file || !pem || !origin) {
  console.error("用法 npm run document:verify -- 檔案.json 信任的公鑰.pem https://簽發網站");
  process.exitCode = 2;
} else {
  try {
    if (statSync(file).size > 2 * 1024 * 1024 || new URL(origin).origin !== origin) throw new Error();
    const packet = JSON.parse(readFileSync(file, "utf8")) as Packet;
    if (!verifyPacket(packet, readFileSync(pem), origin)) throw new Error();
    const { receipt: r } = packet;
    console.log(JSON.stringify({ status: "verified", digest: r.digest, version: r.manifest.version, signatures: r.signatures.length,
      company: !!r.manifest.company, serverTime: new Date(r.completedAt).toISOString(), currentAuthority: "not-checked" }));
  } catch {
    console.error("驗章未通過。請核對原始文件、證據完整性、簽發網站及獨立取得的公鑰。");
    process.exitCode = 1;
  }
}

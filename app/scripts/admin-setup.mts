import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupOrigin, setupVerifier } from "../src/server/admin-setup";

/** Info: (20261220 - Luphia) 註冊碼只寫入本機私有檔案。主控台顯示綁定網站的驗證設定，不能用它登入。 */
const origin = setupOrigin(process.argv[2] ?? "");
if (process.env.CALOUD_ENV || process.env.CAFECA_STATION || process.env.CAFECA_MODE === "production" || origin?.endsWith(".caloud.tw")) {
  console.error("託管站台請使用 npm run station 的保管鑰簽署流程");
  process.exit(1);
}
if (!origin || process.argv.length !== 3) {
  console.error("用法：npm run admin:setup -- https://你的網站網域");
  process.exit(1);
}
const code = randomBytes(24).toString("base64url");
const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
const verifier = setupVerifier(origin, expiresAt, code);
const file = join(mkdtempSync(join(tmpdir(), "cafeca-admin-")), "registration-code.txt");
writeFileSync(file, code + "\n", { flag: "wx", mode: 0o600 });
console.log(`首位管理員註冊頁：${origin}/admin`);
console.log(`註冊碼檔案：${file}`);
console.log(`截止時間：${new Date(expiresAt).toISOString()}`);
console.log("只將下列設定填入對應環境並重新部署。首次註冊完成後可移除這項設定。");
console.log(`CAFECA_ADMIN_SETUP=${verifier}`);

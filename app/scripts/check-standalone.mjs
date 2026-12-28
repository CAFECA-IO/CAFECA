import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Info: (20261224 - Luphia) 打包後再核對實際交付目錄。只檢查名稱，不將任何敏感路徑或內容寫入建置日誌。
if (process.env.CAFECA_STANDALONE === "1") {
  const root = ".next/standalone";
  const privateFile = /^(?:funding-ledger|deployment-(?:inbox|outbox|ledger|authority)|wallet-vault|account\.sealed|data|data-next|\.cafeca-.*|one-time-code\.txt|.*\.web-commission\.json|.*\.station-(?:private|packet|signed)\.json|migration-control|\.migration-.*|\.env(?:\..*)?|document\.env|rp-key\.json|borg-bootstrap|borg-history-init|store\.(?:(?:initialized|rotated)\.)?json(?:\.tmp|\.bak.*)?|identity\.rotated|keys-(?:source|target)\.sealed)$/i;
  const containsPrivateData = (dir) => readdirSync(dir, { withFileTypes: true }).some(entry =>
    privateFile.test(entry.name) || (entry.isDirectory() && entry.name !== "node_modules" && containsPrivateData(join(dir, entry.name))));
  if (!statSync(join(root, "server.js")).isFile() || containsPrivateData(root)) {
    throw new Error("STANDALONE_UNSAFE_OUTPUT 建置輸出不完整或包含執行期私有資料，請勿發布");
  }
}

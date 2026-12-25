import "server-only";
import { frozen } from "../data-root";
import { syncKeyDirectory } from "../passkey-auth/key-sync";
import { processOutbox } from "./outbox";

/**
 * Info: (20261207 - Luphia)
 * 背景工作（Node.js runtime 啟動時開始）：
 * - 每分鐘處理上鏈佇列；
 * - 每分鐘同步鏈下金鑰目錄（server/passkey-auth）。
 * 兩者失敗都只記錄，不影響登入與其他服務。
 */
let timer: NodeJS.Timeout | null = null;

export function startBackgroundJobs() {
  if (timer || process.env.CAFECA_BACKGROUND_JOBS === "off") return;
  const tick = () => {
    if (frozen()) return;
    processOutbox().catch((e) => console.warn("[anchor] 佇列處理失敗：", e instanceof Error ? e.message : e));
    syncKeyDirectory().catch(() => undefined);
  };
  timer = setInterval(tick, process.env.CAFECA_STATION ? 12_000 : 60_000);
  timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
}

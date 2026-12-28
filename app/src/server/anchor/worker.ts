import "server-only";
import { dedicated } from "@/lib/config";
import { frozen } from "../data-root";
import { syncKeyDirectory } from "../passkey-auth/key-sync";
import { processOutbox } from "./outbox";

/**
 * Info: (20261228 - Luphia)
 * 專用鏈每兩秒出塊，金鑰索引落後三塊時會停止核准。提高索引頻率，保留原有存證排程。
 */
let timer: NodeJS.Timeout | null = null;

export function startBackgroundJobs() {
  if (timer || process.env.CAFECA_BACKGROUND_JOBS === "off") return;
  const tick = () => {
    if (frozen()) return;
    processOutbox().catch((e) => console.warn("[anchor] 佇列處理失敗：", e instanceof Error ? e.message : e));
    if (!dedicated) syncKeyDirectory().catch(() => undefined);
  };
  timer = setInterval(tick, process.env.CAFECA_STATION ? 12_000 : 60_000);
  if (dedicated) {
    const sync = () => { if (!frozen()) void syncKeyDirectory().catch(() => undefined); };
    setInterval(sync, 2_000).unref();
    sync();
  }
  timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
}

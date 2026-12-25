import "server-only";
import { frozen } from "../data-root";
import { read, update } from "../store";
import { borgConfig } from "./config";
import { chainOwnerOf, unlinkDrone } from "./drones";

/**
 * Info: (20261210 - Luphia)
 * 背景工作（instrumentation 啟動；BORG_ENABLED=1 才執行）：每小時檢查一次，每個 drone 每 24 小時比對鏈上主人；
 * 主人已不是會員的主人合約（改派、撤銷、封禁）就停止對話並通知會員。CAFECA 不主動連到 drone。
 */

const CHECK_MS = 24 * 3600 * 1000;
const g = globalThis as unknown as { cafecaBorgWorker?: boolean };

async function checkOwners() {
  const s = await read();
  for (const d of Object.values(s.borgDrones ?? {})) {
    if (d.status !== "active" || (d.lastCheckAt ?? 0) > Date.now() - CHECK_MS) continue;
    const owner = s.borgOwners?.[d.account];
    const onChain = await chainOwnerOf(d.drone).catch(() => undefined);
    if (onChain === undefined) continue; // Info: (20261210 - Luphia) 鏈暫時無法讀取：下次再查
    if (!owner || !onChain || onChain.toLowerCase() !== owner.owner.toLowerCase()) {
      await unlinkDrone(d.drone, "這個區塊鏈智能代理在鏈上的主人已不是你的主人合約（改派、撤銷或封禁）");
      continue;
    }
    await update((st) => void (st.borgDrones![d.drone].lastCheckAt = Date.now()));
  }
}

export function startBorgWorker() {
  if (g.cafecaBorgWorker || process.env.CAFECA_BACKGROUND_JOBS === "off") return;
  g.cafecaBorgWorker = true;
  const tick = async () => {
    try {
      // Info: (20261210 - Luphia) 開關可能在後台切換：每次都重新讀設定
      if (!frozen() && (await borgConfig()).enabled) await checkOwners();
    } catch (e) {
      console.warn("[borg] worker", (e as Error).message);
    } finally {
      setTimeout(tick, 3600_000).unref?.();
    }
  };
  setTimeout(tick, 30_000).unref?.();
}

/** Info: (20261210 - Luphia) 測試用：立即比對一次鏈上主人 */
export const checkOwnersOnce = checkOwners;

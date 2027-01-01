import "server-only";
import { frozen } from "../data-root";
import { read, update } from "../store";
import { borgConfig } from "./config";
import { chainOwnerOf, unlinkDrone } from "./drones";

/**
 * Info: (20270102 - Luphia)
 * instrumentation 啟動後每小時讀取代理開關，每個已連結的代理每 24 小時比對鏈上主人。
 * 改派、撤銷或封禁會停止對話並通知會員。CAFECA 不主動連到代理。
 * 受管網站的收益工作另外每分鐘檢查一次，領獎不依賴代理開關。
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
    } catch {
      console.warn("[borg] owner check unavailable");
    } finally {
      setTimeout(tick, 3600_000).unref?.();
    }
  };
  setTimeout(tick, 30_000).unref?.();
  if (process.env.CAFECA_WEBSITE_POLICY && process.env.CALOUD_ENV === "production") {
    const income = async () => {
      try {
        const { monitorIncome } = await import("./income");
        await monitorIncome();
      } catch {
        console.warn("[borg] income unavailable");
      } finally {
        setTimeout(income, 60_000).unref?.();
      }
    };
    setTimeout(income, 15_000).unref?.();
  }
}

/** Info: (20261210 - Luphia) 測試用：立即比對一次鏈上主人 */
export const checkOwnersOnce = checkOwners;

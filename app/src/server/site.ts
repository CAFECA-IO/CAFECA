import "server-only";
import { writeAudit } from "./audit";
import { read, update } from "./store";

/**
 * Info: (20261210 - Luphia)
 * 全站顯示設定（後台 → 網站設定）。
 * testnet：開啟時所有畫面左上角顯示「測試網」緞帶；畫面文字本身不提測試網，由這個開關統一標示。
 */
export async function siteFlags() {
  const s = (await read()).siteSettings;
  return { testnet: !!s?.testnet, updatedAt: s?.updatedAt ?? null, updatedBy: s?.updatedBy ?? null };
}

export async function setTestnet(by: string, on: boolean) {
  await update((s) => {
    s.siteSettings = { ...(s.siteSettings ?? {}), testnet: on, updatedAt: Date.now(), updatedBy: by };
  });
  await writeAudit({ who: by, action: on ? "site.testnet.on" : "site.testnet.off" });
  return siteFlags();
}

import "server-only";
import type { Hex } from "viem";
import { PILOT_CHAIN } from "@/lib/config";
import type { Release } from "./approval";
import { parseSupply, readSupply } from "./pilot-file";
import { websiteOnly, websitePolicy } from "./website-policy";
import { certified, decodeSetting, requireCondition, station, withinWindow } from "./trust";

export const sharedGenesis = "0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c";

// Info: (20261228 - Luphia) 只有離線工具使用獨立核對的創世雜湊。受管網站從兩位保管人的授權取值，從不向待驗節點學習。
export function pilotGenesis(): Hex {
  try {
    const e = process.env;
    requireCondition(e.CAFECA_BORG_NODE === "1" && e.BORG_CHAIN_ID === String(PILOT_CHAIN));
    let pin = e.CAFECA_BORG_GENESIS;
    if (websiteOnly()) {
      const { data, previous } = readSupply();
      requireCondition(data);
      pin = websitePolicy(parseSupply(data), previous).policy.genesis;
    } else if (e.CAFECA_SUPERVISED === "1" || (e.CALOUD_ENV && e.CAFECA_MAINTENANCE_REVIEW !== "1" && e.CAFECA_DEPLOY_WORKER !== "1")) {
      const site = station();
      requireCondition(!pin && site.purpose === "pilot" && site.environment === "production" &&
        e.CAFECA_PILOT_SUPPLY === "sealed-v1");
      const { data } = readSupply();
      requireCondition(data);
      const release = certified<Release>("pilot-release", decodeSetting(parseSupply(data).release), site.custodians);
      const p = release.pilot;
      requireCondition(release.isolation === "synthetic-only" && release.commit === e.CALOUD_COMMIT &&
        withinWindow(release.issued, release.expires, 7 * 86_400_000) && p?.chainId === PILOT_CHAIN &&
        p.origin === site.origin && p.project === site.project);
      pin = p.genesis;
    }
    requireCondition(pin && /^0x(?!0{64}$)[0-9a-f]{64}$/.test(pin) && pin !== sharedGenesis);
    return pin as Hex;
  } catch {
    // Info: (20261228 - Luphia) 空值無法符合任何區塊。保留狀態頁，讓維運端能辨別待授權與斷線。
    return "0x";
  }
}

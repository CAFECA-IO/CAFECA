import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dedicated, PILOT_CHAIN } from "@/lib/config";
import type { Release } from "./approval";
import type { Supply } from "./pilot-file";
import { certified, decodeSetting, digestPattern, exact, hashOf, requireCondition, station, webDeployment, withinWindow } from "./trust";

// Info: (20261230 - Luphia) 網站讀取原目錄的同意與工單授權各自簽署。政策不含可派送的計畫，也不能充當 Release。
export type WebsitePolicy = {
  v: 1; scope: "existing-directory" | "pilot-registration"; branch: "main"; station: string; anchor: string;
  supply: string; source: string; genesis: string; trust: string; issued: number; expires: number | null;
};

export const websiteOnly = () => process.env.CAFECA_WEBSITE_POLICY !== undefined;

// Info: (20261230 - Luphia) Caloud 在建置和執行時都提供完整版本。只接受從同一版本晉升的原專案映像。
export function websitePolicy(packet: Supply, digest: string | null) {
  const e = process.env;
  const site = station();
  requireCondition(dedicated && webDeployment() && site.purpose === "pilot" && site.environment === "production" &&
    e.CALOUD_ENV === "production" && e.CALOUD_BRANCH === "main" && e.CAFECA_SUPERVISED === "1" &&
    e.CAFECA_BORG_NODE === "1" && e.CAFECA_BORG_PROFILE === "dedicated-v1" && e.BORG_CHAIN_ID === String(PILOT_CHAIN) &&
    e.CAFECA_PILOT_SUPPLY === "sealed-v1" && !e.CAFECA_RELEASE && !e.CAFECA_ADMIN_RECOVERY &&
    !e.CAFECA_MAINTENANCE_REVIEW && !e.CAFECA_DEPLOY_WORKER && !e.CAFECA_BORG_GENESIS &&
    !e.CAFECA_PREVIOUS_COMMIT && !e.CAFECA_PREVIOUS_SUPPLY && !e.CAFECA_PREVIOUS_GENESIS,
  "WEBSITE_ENVIRONMENT_INVALID", 503);
  const build = readFileSync(join(/*turbopackIgnore: true*/ process.cwd(), ".cafeca-build-commit"), "utf8");
  requireCondition(build === e.CALOUD_COMMIT && !/^0+$/.test(build), "WEBSITE_BUILD_MISMATCH", 503);
  const policy = certified<WebsitePolicy>("caloud-website-v1", decodeSetting(e.CAFECA_WEBSITE_POLICY), site.custodians);
  exact(policy, "v scope branch station anchor supply source genesis trust issued expires");
  const now = Date.now();
  requireCondition(policy.v === 1 && (policy.scope === "existing-directory" || policy.scope === "pilot-registration") &&
    policy.branch === e.CALOUD_BRANCH &&
    policy.station === hashOf(site) && digest && policy.supply === digest && packet.box && packet.ticket === null &&
    Number.isSafeInteger(policy.issued) && policy.issued > 0 && policy.issued <= now &&
    (policy.expires === null || withinWindow(policy.issued, policy.expires, 30 * 86_400_000, now)),
  "WEBSITE_POLICY_INVALID", 503);
  // Info: (20261230 - Luphia) 原發布僅識別封裝的來源，仍用原發布做 AAD。網站的有效期完全由新用途的雙簽決定。
  const source = certified<Release>("pilot-release", decodeSetting(packet.release), site.custodians);
  const p = source.pilot;
  requireCondition(policy.source === hashOf(source) && policy.anchor === source.anchor && policy.trust === source.trust &&
    digestPattern.test(policy.trust) && source.isolation === "synthetic-only" &&
    Number.isSafeInteger(source.issued) && source.issued > 0 && source.issued <= policy.issued &&
    Number.isSafeInteger(source.expires) && source.expires > source.issued && source.expires - source.issued <= 7 * 86_400_000 &&
    p?.origin === site.origin && p.project === site.project && p.chainId === PILOT_CHAIN && p.genesis === policy.genesis &&
    /^0x(?!0{64}$)[a-f0-9]{64}$/.test(policy.genesis) && p.scopes.length === 1 && p.scopes[0] === "openid" &&
    source.operators.length === 1, "WEBSITE_SOURCE_CHANGED", 503);
  return { policy, source };
}

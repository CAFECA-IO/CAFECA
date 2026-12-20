/**
 * Info: (20261207 - Luphia)
 * 腳本共用：
 * - 網路：CAFECA_NETWORK（預設 borgchain），定義在 deployments/networks.json。
 * - 環境：CAFECA_ENV＝development（預設）、staging、production。每個環境部署自己的合約、使用自己的金鑰。
 * - 部署結果：deployments/<network>.<env>.json（不進 git）。
 * - 金鑰檔：development 用 .env.local；staging／production 用 .env.deploy.<env>（不進 git）。
 *   可用 CAFECA_ENV_FILE 指定其他檔案（例如舊伺服器上的 .env.local）。
 */
import { existsSync, readFileSync } from "fs";
import path from "path";

export type Network = {
  key: string;
  chainId: number;
  name: string;
  rpc: string;
  explorer: string;
  native: { name: string; symbol: string; decimals: number };
  /** Info: (20261207 - Luphia) CafecaCreate3Factory（各鏈相同地址；npm run deploy -- --create3-factory 後寫入） */
  create3Factory?: string;
};

export const ENVIRONMENTS = ["development", "staging", "production"] as const;
export type CafecaEnv = (typeof ENVIRONMENTS)[number];

const DIR = path.join(process.cwd(), "deployments");

export function loadNetwork(): Network {
  const key = process.env.CAFECA_NETWORK ?? "borgchain";
  const all = JSON.parse(readFileSync(path.join(DIR, "networks.json"), "utf8")) as Record<string, Omit<Network, "key">>;
  const n = all[key];
  if (!n) throw new Error(`未知的 CAFECA_NETWORK：${key}`);
  return { key, ...n };
}

export const NETWORK = loadNetwork();
export const CAFECA_ENV = (process.env.CAFECA_ENV ?? "development") as CafecaEnv;
if (!ENVIRONMENTS.includes(CAFECA_ENV)) throw new Error(`未知的 CAFECA_ENV：${CAFECA_ENV}（可用：${ENVIRONMENTS.join("、")}）`);

export const DEPLOYMENT_FILE = path.join(DIR, `${NETWORK.key}.${CAFECA_ENV}.json`);
export const ENV_FILE = path.join(process.cwd(), process.env.CAFECA_ENV_FILE ?? (CAFECA_ENV === "development" ? ".env.local" : `.env.deploy.${CAFECA_ENV}`));

/** Info: (20261207 - Luphia) 目前環境的部署檔（不存在時為 undefined） */
export function deploymentFile(): string | undefined {
  return existsSync(DEPLOYMENT_FILE) ? DEPLOYMENT_FILE : undefined;
}

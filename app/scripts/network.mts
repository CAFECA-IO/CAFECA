/**
 * 腳本共用：依 CAFECA_NETWORK（預設 borgchain）讀 deployments/networks.json，
 * 部署檔為 deployments/<network>.local.json（本機）或 deployments/<network>.json（共用）。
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
};

const DIR = path.join(process.cwd(), "deployments");

export function loadNetwork(): Network {
  const key = process.env.CAFECA_NETWORK ?? "borgchain";
  const all = JSON.parse(readFileSync(path.join(DIR, "networks.json"), "utf8")) as Record<string, Omit<Network, "key">>;
  const n = all[key];
  if (!n) throw new Error(`未知的 CAFECA_NETWORK：${key}`);
  return { key, ...n };
}

export const NETWORK = loadNetwork();
export const SHARED_DEPLOYMENT = path.join(DIR, `${NETWORK.key}.json`);
export const LOCAL_DEPLOYMENT = path.join(DIR, `${NETWORK.key}.local.json`);

/** 目前使用的部署檔（本機優先） */
export function deploymentFile(): string | undefined {
  return [LOCAL_DEPLOYMENT, SHARED_DEPLOYMENT].find((f) => existsSync(f));
}

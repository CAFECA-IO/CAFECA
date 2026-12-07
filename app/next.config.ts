import { existsSync, readFileSync } from "fs";
import path from "path";
import type { NextConfig } from "next";

/**
 * 網路：CAFECA_NETWORK 指定（預設 borgchain），定義在 deployments/networks.json。
 * 部署位址：本機部署（npm run deploy）寫入的 <network>.local.json 優先，沒有就用 git 追蹤的 <network>.json。
 * 部署檔的 chainId 與網路不符時視為尚未部署。部署後需重新啟動 npm run dev 才會讀到新位址。
 */
const DIR = path.join(process.cwd(), "deployments");

function loadNetwork(): { key: string; chainId: number } & Record<string, unknown> {
  const key = process.env.CAFECA_NETWORK ?? "borgchain";
  const all = JSON.parse(readFileSync(path.join(DIR, "networks.json"), "utf8")) as Record<string, { chainId: number }>;
  const n = all[key];
  if (!n) throw new Error(`未知的 CAFECA_NETWORK：${key}（可用：${Object.keys(all).join("、")}）`);
  return { key, ...n };
}

function loadDeployment(network: { key: string; chainId: number }): string {
  for (const f of [`${network.key}.local.json`, `${network.key}.json`]) {
    const p = path.join(DIR, f);
    if (!existsSync(p)) continue;
    const d = JSON.parse(readFileSync(p, "utf8")) as { chainId?: number };
    if (d.chainId !== network.chainId) {
      console.warn(`[CAFECA] ${f} 的 chainId（${d.chainId}）與網路 ${network.key}（${network.chainId}）不符，視為尚未部署`);
      continue;
    }
    return JSON.stringify(d);
  }
  return JSON.stringify({ chainId: network.chainId, deployed: false });
}

const NETWORK = loadNetwork();

const nextConfig: NextConfig = {
  // Caloud：以獨立執行檔打包成容器映像（見 Dockerfile）
  output: "standalone",
  env: {
    NEXT_PUBLIC_CAFECA_NETWORK: JSON.stringify(NETWORK),
    NEXT_PUBLIC_CAFECA_DEPLOYMENT: loadDeployment(NETWORK),
  },
  // PKCS#11（HSM）原生模組只在伺服器執行時載入，不打包
  serverExternalPackages: ["pkcs11js"],
  // Sign in with CAFECA（規格 §15）：公開的探索文件
  async rewrites() {
    return [{ source: "/.well-known/cafeca-configuration", destination: "/api/signin/config" }];
  },
  // 瀏覽器 SDK 允許任何網站以 <script> 或 import 載入
  async headers() {
    return [{ source: "/sdk/:path*", headers: [{ key: "access-control-allow-origin", value: "*" }, { key: "cache-control", value: "public, max-age=300" }] }];
  },
};

export default nextConfig;

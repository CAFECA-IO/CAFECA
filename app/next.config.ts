import { existsSync, readFileSync } from "fs";
import path from "path";
import type { NextConfig } from "next";

/**
 * Info: (20261220 - Luphia)
 * 網路：CAFECA_NETWORK 指定（預設 borgchain），定義在 deployments/networks.json，建置時寫進程式。
 * 合約地址在啟動時載入後台版本，未設定時沿用 CAFECA_DEPLOYMENT（見 src/lib/config.ts）。
 * 本機 npm run dev／start 沒有設定 CAFECA_DEPLOYMENT 時，這裡從 deployments/<network>.<CAFECA_ENV>.json
 * （npm run deploy 寫入、不進 git；CAFECA_ENV 預設 development）載入到 process.env。
 * 容器（standalone）不會執行這段，可直接在 /admin/contracts 匯入。
 */
const DIR = path.join(process.cwd(), "deployments");

function loadNetwork(): { key: string; chainId: number } & Record<string, unknown> {
  const key = process.env.CAFECA_NETWORK ?? "borgchain";
  const all = JSON.parse(readFileSync(path.join(DIR, "networks.json"), "utf8")) as Record<string, { chainId: number }>;
  const n = all[key];
  if (!n) throw new Error(`未知的 CAFECA_NETWORK：${key}（可用：${Object.keys(all).join("、")}）`);
  return { key, ...n };
}

function loadLocalDeployment(network: { key: string }) {
  if (process.env.CAFECA_DEPLOYMENT) return;
  const env = process.env.CAFECA_ENV ?? "development";
  const p = path.join(DIR, `${network.key}.${env}.json`);
  if (existsSync(p)) process.env.CAFECA_DEPLOYMENT = JSON.stringify(JSON.parse(readFileSync(p, "utf8")));
}

const NETWORK = loadNetwork();
loadLocalDeployment(NETWORK);

// Info: (20261229 - Luphia) build:presentation 先產生頁面。僅執行 typegen 的乾淨目錄可能還沒有靜態檔。
const presentation = path.join(process.cwd(), "public/present/index.html");
const presentationBuild = existsSync(presentation)
  ? readFileSync(presentation, "utf8").match(/<meta name="cafeca-build" content="([0-9a-f]{20})">/)?.[1] : undefined;

// Info: (20261224 - Luphia) 掛載的身分資料、代表權佐證、文件和通訊紀錄只屬於執行中的環境。
const runtimeOnly = ["./funding-ledger/**/*", "./deployment-inbox/**/*", "./deployment-outbox/**/*", "./deployment-authority/**/*",
  "./deployment-ledger/**/*", "**/*.web-commission.json", "./wallet-vault/**/*", "**/account.sealed",
  "./data/**/*", "./data-next/**/*", "./migration-control/**/*", "./.migration-*/**/*",
  "**/.cafeca-*", "**/*.station-private.json", "**/one-time-code.txt", "**/*.station-packet.json", "**/*.station-signed.json",
  "**/store.json", "**/store.json.*", "**/document.env", "**/rp-key.json",
  "**/store.initialized.json", "**/store.rotated.json", "**/identity.rotated", "**/keys-*.sealed"];
const nextConfig: NextConfig = {
  outputFileTracingExcludes: { "/*": runtimeOnly, "next-server": runtimeOnly },
  // Info: (20261221 - Luphia) 只有容器會搬移 standalone 輸出。自管主機用 next start，工作目錄須保留原有資料卷與設定。
  ...(process.env.CAFECA_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  env: {
    NEXT_PUBLIC_CAFECA_NETWORK: JSON.stringify(NETWORK),
    NEXT_PUBLIC_PRESENTATION_BUILD: presentationBuild ?? "",
  },
  // Info: (20261004 - Luphia) PKCS#11（HSM）原生模組只在伺服器執行時載入，不打包
  serverExternalPackages: ["pkcs11js"],
  // Info: (20261220 - Luphia) standalone 只追蹤到 .node，仍需同目錄的 ONNX 共享函式庫。Whisper 有自己的相依版本。
  outputFileTracingIncludes: {
    "/api/kyc": [
      `./node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/*`,
      `./node_modules/@huggingface/transformers/node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/*`,
    ],
  },
  // Info: (20260927 - Luphia) Sign in with CAFECA（規格 §15）：公開的探索文件
  async rewrites() {
    return [
      { source: "/.well-known/cafeca-configuration", destination: "/api/signin/config" },
      { source: "/.well-known/openid-configuration", destination: "/api/federation/configuration" },
      // Info: (20261209 - Luphia) AI Agent（MCP）：OAuth 2.1 授權伺服器與受保護資源的中繼資料、MCP 端點
      { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-authorization-server/mcp", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth/resource" },
      { source: "/.well-known/oauth-protected-resource/mcp", destination: "/api/oauth/resource" },
      { source: "/mcp", destination: "/api/mcp" },
    ];
  },
  // Info: (20260927 - Luphia) 瀏覽器 SDK 允許任何網站以 <script> 或 import 載入
  async headers() {
    // Info: (20261209 - Luphia) MCP 端點與權杖端點：瀏覽器中的 MCP 用戶端（例如 MCP Inspector）需要 CORS；驗證一律靠 Bearer 權杖或 client_secret，不用 cookie
    const cors = [
      { key: "access-control-allow-origin", value: "*" },
      { key: "access-control-allow-methods", value: "GET, POST, DELETE, OPTIONS" },
      { key: "access-control-allow-headers", value: "authorization, content-type, mcp-protocol-version, mcp-session-id" },
      { key: "access-control-expose-headers", value: "www-authenticate, mcp-session-id, retry-after" },
    ];
    return [
      { source: "/present/:path*", headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
      ] },
      { source: "/present/sw.js", headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
      ] },
      { source: "/sdk/:path*", headers: [{ key: "access-control-allow-origin", value: "*" }, { key: "cache-control", value: "public, max-age=300" }] },
      { source: "/authorize", headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'self'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Cache-Control", value: "private, no-store" },
      ] },
      { source: "/mcp", headers: cors },
      { source: "/api/mcp", headers: cors },
      { source: "/api/oauth/:path(token|revoke)", headers: cors },
    ];
  },
};

export default nextConfig;

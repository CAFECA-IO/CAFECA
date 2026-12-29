import type { Metadata, Viewport } from "next";
import "./globals.css";
import { allowLegacy } from "@/server/federation/vault";
import { Providers } from "@/components/providers";
import { deploymentSnapshot } from "@/lib/config";
import { TestnetRibbon } from "@/components/testnet-ribbon";
import { siteFlags, testNetwork } from "@/server/site";

// Info: (20261207 - Luphia) 部署位址在執行時注入（每個環境各自的合約；見 src/lib/config.ts），所以每次請求都要重新產生
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CAFECA 數位身分證",
  description: "當面出示證明，獨立離線查驗。另可用 Passkey 登入，管理個人或企業簽署、私人文字與 AI 代理授權。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#77338a",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Info: (20261225 - Luphia) 託管節點仍在 BORG 測試網，即使網站設定暫時無法讀取也要標示。
  const { testnet } = await siteFlags().catch(() => ({ testnet: testNetwork() }));
  return (
    <html lang="zh-Hant" className="h-full antialiased">
      <head>
        <script
          // Info: (20261207 - Luphia) 必須在任何前端程式讀取 DEPLOYMENT 之前執行
          dangerouslySetInnerHTML={{ __html: `window.__CAFECA_DEPLOYMENT__=${JSON.stringify(deploymentSnapshot()).replace(/</g, "\\u003c")};` }}
        />
      </head>
      <body className="min-h-full">
        <Providers demo={await allowLegacy()}>{children}</Providers>
        {testnet && <TestnetRibbon />}
      </body>
    </html>
  );
}

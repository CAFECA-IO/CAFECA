import type { Metadata, Viewport } from "next";
import "./globals.css";
import { allowLegacy } from "@/server/federation/vault";
import { Providers } from "@/components/providers";
import { deploymentSnapshot } from "@/lib/config";
import { TestnetRibbon } from "@/components/testnet-ribbon";
import { siteFlags } from "@/server/site";

// Info: (20261207 - Luphia) 部署位址在執行時注入（每個環境各自的合約；見 src/lib/config.ts），所以每次請求都要重新產生
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CAFECA 數位身分證",
  description: "用 Passkey 登入，管理個人或企業簽署、私人文字與 AI 代理授權。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#8e3fa0",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Info: (20261210 - Luphia) 測試網緞帶由後台「網站設定」控制；讀不到設定時不顯示
  const { testnet } = await siteFlags().catch(() => ({ testnet: false }));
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

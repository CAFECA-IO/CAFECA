import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";
import { deploymentSnapshot } from "@/lib/config";

// 部署位址在執行時注入（每個環境各自的合約；見 src/lib/config.ts），所以每次請求都要重新產生
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CAFECA 數位身分錢包",
  description: "以 FIDO2 金鑰為根的數位身分證與錢包，整合聊天、支付與 AI 子錢包",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#8e3fa0",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-Hant" className="h-full antialiased">
      <head>
        <script
          // 必須在任何前端程式讀取 DEPLOYMENT 之前執行
          dangerouslySetInnerHTML={{ __html: `window.__CAFECA_DEPLOYMENT__=${JSON.stringify(deploymentSnapshot()).replace(/</g, "\\u003c")};` }}
        />
      </head>
      <body className="min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

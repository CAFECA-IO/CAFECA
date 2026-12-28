"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { CardProvider } from "./card-provider";
import { InboxProvider } from "./inbox-provider";
import { ChannelInbox } from "./channel-inbox";
import { ConfirmProvider } from "./admin-ui";
import { ToastProvider } from "./ui";
import { WalletProvider } from "./wallet-provider";

export function Providers({ children, demo }: { children: ReactNode; demo: boolean }) {
  // Info: (20261222 - Luphia) 隱私登入不啟動錢包同步、聊天室或網站簽章通道。
  const path = usePathname();
  if (path === "/authorize") return children;
  // Info: (20261228 - Luphia) 管理員核准期間不啟動個人錢包、訊息輪詢或會員簽章提示。
  if (path === "/admin/activation") return <ToastProvider><ConfirmProvider>{children}</ConfirmProvider></ToastProvider>;
  return (
    <ToastProvider>
      <WalletProvider>
        <CardProvider>
          <InboxProvider>
            {/* Info: (20261211 - Luphia) 確認對話框（會員端與管理後台共用；不用 window.confirm） */}
            <ConfirmProvider>
              {children}
              {demo && <ChannelInbox />}
            </ConfirmProvider>
          </InboxProvider>
        </CardProvider>
      </WalletProvider>
    </ToastProvider>
  );
}

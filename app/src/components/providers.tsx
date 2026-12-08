"use client";

import type { ReactNode } from "react";
import { CardProvider } from "./card-provider";
import { InboxProvider } from "./inbox-provider";
import { ChannelInbox } from "./channel-inbox";
import { ToastProvider } from "./ui";
import { WalletProvider } from "./wallet-provider";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <WalletProvider>
        <CardProvider>
          <InboxProvider>
            {children}
            <ChannelInbox />
          </InboxProvider>
        </CardProvider>
      </WalletProvider>
    </ToastProvider>
  );
}

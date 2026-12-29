"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { parseDeeplink } from "@/lib/deeplink";
import { presentationHref } from "@/lib/presentation-href";
import { AppShell } from "@/components/app-shell";
import { QrScanner } from "@/components/qr-scanner";
import { CafecaMark } from "@/components/cafeca-logo";
import { ScanIcon } from "@/components/icons";
import { Button, inputCls, Notice, Panel, errMsg } from "@/components/ui";

/**
 * Info: (20261229 - Luphia)
 * 掃描：讀取 CAFECA 的 QR code（聯絡方式、新裝置配對、驗票、網站登入、簽署請求），交給 /dl 深連結處理。
 * 只開啟對應畫面，任何變更仍需使用者在下一頁確認。
 */
export default function ScanPage() {
  return (
    <AppShell title="掃描">
      <ScanBody />
    </AppShell>
  );
}

const WHAT: Record<string, string> = {
  id: "聯絡方式：加為聯絡人、開始聊天，無法核實身分",
  pair: "新裝置配對：把新裝置加入你的身分",
  ticket: "票券：確認發行方簽章與持有人",
  auth: "網站登入：以 CAFECA 身分登入",
  sign: "網站簽署請求",
  recover: "身分恢復",
};

function ScanBody() {
  const router = useRouter();
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");

  const open = useCallback(
    (input: string) => {
      try {
        if (/^CF[EQRPS]1\./.test(input.trim())) {
          setText("");
          throw new Error("這是當面查驗用的 QR。請從離線工具選擇出示或查驗，重新開始。");
        }
        const link = parseDeeplink(input.trim(), window.location.origin);
        if (link.action === "pay") throw new Error("CAFECA 已不提供付款與轉帳功能");
        const u = new URL(input.trim());
        router.push(`/dl/${link.action}${u.search}`);
      } catch (e) {
        setScanning(false);
        setError(errMsg(e));
      }
    },
    [router],
  );

  return (
    <>
      {scanning ? (
        <QrScanner onResult={open} onClose={() => setScanning(false)} hint="將 CAFECA 的 QR code 放進框內" />
      ) : (
        <Button className="w-full" onClick={() => { setError(null); setScanning(true); }}>
          <ScanIcon className="size-5" /> 重新掃描
        </Button>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      <a href={presentationHref()} referrerPolicy="no-referrer" className="inline-flex items-center gap-2 text-sm font-semibold text-brand">
        <CafecaMark className="size-5" />開啟當面出示與查驗工具
      </a>

      <Panel title="可以掃描的 QR code">
        <ul className="space-y-1.5 text-sm text-ink-2">
          {Object.values(WHAT).map((w) => <li key={w}>・{w}</li>)}
        </ul>
        <div className="mt-3 flex gap-2">
          <input className={inputCls + " font-mono text-xs"} value={text} onChange={(e) => setText(e.target.value)} placeholder="或貼上 https://…/dl/… 連結" />
          <Button variant="secondary" onClick={() => open(text)} disabled={!text.trim()}>開啟</Button>
        </div>
      </Panel>
    </>
  );
}

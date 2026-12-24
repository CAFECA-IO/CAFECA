"use client";

import { useConfirm } from "@/components/admin-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/client";
import { DEPLOYMENT } from "@/lib/config";
import { upgradeBadge, type UpgradeStatus } from "@/lib/upgrade";
import { AppShell } from "@/components/app-shell";
import { EmailPanel } from "@/components/email-panel";
import { HandlePanel } from "@/components/handle-panel";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, short } from "@/components/ui";

/** Info: (20261207 - Luphia) 設定：個人資料與各項身分設定的入口 */
export default function SettingsPage() {
  return (
    <AppShell title="設定">
      <SettingsBody />
    </AppShell>
  );
}

function SettingsBody() {
  const { wallet, chain, logout } = useWallet();
  const router = useRouter();
  const w = wallet!;
  const confirm = useConfirm();

  const signOut = async () => {
    if ((await confirm({
      title: "登出這台裝置？",
      body: "金鑰仍保留在裝置上，之後可以直接用 Passkey 登入。",
      confirmLabel: "登出",
    })) === false) return;
    await logout();
    router.replace("/start");
  };

  return (
    <>
      <HandlePanel />
      <EmailPanel />

      <Group title="身分">
        <Item href="/kyc" title="實名驗證" desc="證件＋臉部影像，啟用平臺備援金鑰" right={chain.level >= 2 ? <Badge tone="ok">L2</Badge> : <Badge>未完成</Badge>} />
        <UpgradeItem />
        <Item href="/security" title="登入方式與裝置" desc="Passkey、新增或移除裝置、登入紀錄、資料揭露" />
        <Item href="/card" title="CAFECA 實體卡" desc="硬體金鑰：高風險操作確認、遺失手機時恢復" right={chain.masterMode ? <Badge tone="brand">已綁定</Badge> : <Badge>未持有</Badge>} />
        <Item href="/company" title="公司帳戶" desc="複核代表權、委任成員及管理範圍" />
      </Group>

      <Group title="簽署與通訊">
        <Item href="/documents" title="文件簽署" desc="閱讀定稿、代表公司覆核及下載證據" />
        <Item href="/private" title="私人文字" desc="邀請聯絡人，核對雙方裝置後加密傳送" />
      </Group>

      <Group title="智能代理">
        <Item href="/settings/agents" title="智能代理" desc="已連結的智能代理、權限與最近動作，可撤銷或封鎖" />
        <Item href="/notices" title="通知" desc="CAFECA 的系統通知：帳號、代稱、實名驗證等" />
        <Item href="/settings/borg" title="區塊鏈智能代理" desc="管理自己的 BORG 代理、撥入 BOLT 與查看狀態" />
      </Group>

      <Group title="其他">
        <Item href="/terms" title="服務條款" />
        <Item href="/privacy" title="隱私權告知" />
      </Group>

      <div className="px-1 text-xs text-ink-3">
        身分地址 <span className="font-mono">{short(w.address, 8)}</span>
      </div>
      <Button variant="secondary" className="w-full" onClick={signOut}>登出此裝置</Button>
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 px-1 text-xs font-medium text-ink-3">{title}</div>
      <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface">{children}</ul>
    </section>
  );
}

function Item({ href, title, desc, right }: { href: string; title: string; desc?: string; right?: ReactNode }) {
  return (
    <li>
      <Link href={href} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{title}</span>
          {desc && <span className="block text-xs text-ink-3">{desc}</span>}
        </span>
        {right}
        <span className="text-ink-3" aria-hidden>›</span>
      </Link>
    </li>
  );
}

/** Info: (20261211 - Luphia) 安全性升級（ERC-7739）：有需要處理的步驟時才顯示，點了到「安全」頁的升級區塊 */
function UpgradeItem() {
  const [st, setSt] = useState<UpgradeStatus | null>(null);
  useEffect(() => {
    if (!DEPLOYMENT.keyring2) return;
    api<UpgradeStatus>("/api/identity/upgrade")
      .then(setSt)
      .catch(() => undefined);
  }, []);
  const b = upgradeBadge(st);
  if (!b) return null;
  return <Item href="/security#upgrade" title="安全性升級" desc="讓簽署的內容綁定這個身分，無法被挪作他用；身分地址不變" right={<Badge tone={b.tone}>{b.label}</Badge>} />;
}

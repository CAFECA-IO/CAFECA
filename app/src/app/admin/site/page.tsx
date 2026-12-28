"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, useToast } from "@/components/admin-ui";
import { CHAIN_ID } from "@/lib/config";
import { TestnetRibbon } from "@/components/testnet-ribbon";
import { Panel, Switch } from "@/components/ui";

type Flags = { fixed: boolean; testnet: boolean; updatedAt: number | null; updatedBy: string | null };

/** Info: (20261210 - Luphia) 網站設定（admin）：全站顯示設定。畫面文字不提測試網，是否標示由這裡的緞帶開關決定 */
export default function SiteSettingsPage() {
  const [data, setData] = useState<Flags | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Flags>("/api/admin/site"));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else toast.error(e);
    }
  }, [toast]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="網站設定" onDone={load} />;

  const setTestnet = async (on: boolean) => {
    setBusy(true);
    try {
      setData(await authorizedCall<Flags>("/api/admin/site", "site", { testnet: on }));
      toast.ok(on ? "已開啟測試網緞帶，重新整理後所有畫面都會顯示" : "已關閉測試網緞帶，重新整理後不再顯示");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminPage title="網站設定" description="全站的顯示設定，所有會員與管理後台的畫面都會套用。" width="narrow">
      {!data ? (
        <AdminLoading variant="form" rows={1} />
      ) : (
        <Panel title="測試網緞帶">
          <div className="flex items-start gap-4">
            <div className="relative size-24 shrink-0 overflow-hidden rounded-xl border border-line bg-surface-2 [&>div]:absolute" aria-hidden="true">
              <TestnetRibbon />
            </div>
            <div className="min-w-0 flex-1 space-y-2 text-sm text-ink-2">
              <p>開啟後，所有畫面左上角會顯示「測試網」緞帶，提醒使用者這是測試網路、資產沒有實際價值。畫面上的文字本身不會提到測試網，只以這條緞帶標示。</p>
              <p className="text-xs text-ink-3">
                {data.fixed ? `託管節點連線至 BORG ${CHAIN_ID}，固定顯示測試網標示。` : data.updatedAt ? `最後由 ${data.updatedBy} 於 ${new Date(data.updatedAt).toLocaleString("zh-TW")} ${data.testnet ? "開啟" : "關閉"}` : "尚未設定（預設關閉）"}
              </p>
            </div>
            <Switch checked={data.testnet} disabled={busy || data.fixed} onChange={setTestnet} label="顯示測試網緞帶" testId="site-testnet" />
          </div>
        </Panel>
      )}
    </AdminPage>
  );
}

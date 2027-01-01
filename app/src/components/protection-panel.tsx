"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LocalWallet } from "@/lib/client";
import type { Purpose } from "@/lib/authorization";
import { approve } from "@/lib/approve";
import type { protection } from "@/server/protection";
import { useConfirm } from "./admin-ui";
import { Badge, Button, errMsg, Notice, Panel, short, useToast } from "./ui";

type View = ReturnType<typeof protection>;

const activity: Record<Purpose, string> = {
  "security.loss": "掛失裝置憑證", "security.logout": "結束其他登入", "security.add": "加入裝置", "security.remove": "移除裝置",
  "company.delegate": "建立企業委任", "company.revoke": "撤回企業委任",
  "document.sign": "簽署文件", "document.countersign": "代表企業覆核文件", "document.accept": "確認對方文件", "document.cancel": "取消文件",
  "private.enroll": "登記私人通訊裝置", "private.trust": "確認對方通訊裝置", "private.remove": "移除通訊裝置", "private.block": "停止私人通訊",
  "agent.connect": "同意代理連線", "agent.chat": "核准代理對話", "agent.manage": "管理企業代理", "agent.oauth": "核准代理工具連線",
  "federation.login": "核准網站登入", "federation.revoke": "撤回網站授權",
  "borg.owner": "建立 BORG 主人合約", "borg.credential": "簽發 BORG 代理憑證", "borg.messaging": "調整 BORG 代理通訊",
};

export function ProtectionPanel({ wallet, reload, devices }: { wallet: LocalWallet; reload: () => Promise<void>; devices: string }) {
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const latest = useRef(0);
  const load = useCallback(() => {
    const seq = ++latest.current;
    api<View>("/api/identity/protection").then(v => {
      if (seq === latest.current) { setView(v); setError(""); }
    }).catch(e => { if (seq === latest.current) setError(errMsg(e)); });
  }, []);
  useEffect(() => { load(); }, [load, devices]);
  const change = async (op: "loss" | "logout", ref: string, name: string) => {
    const loss = op === "loss";
    if ((await confirm({
      title: (loss ? "掛失憑證" : "結束登入") + " · " + name,
      body: loss ? "將停用這把 Passkey 的所有同步副本及登入，無法重新加入。撤回網站授權、調閱收據與個人 AI 連結，停用企業委任，並清除綁定此憑證的私人通訊裝置與站內密文。若你是代表人，代表權須重新核驗，所屬企業代理也須換鑰及重新授權。鏈上權限仍須另行移除。"
        : "這個登入會失效。對方仍持有有效 Passkey 時可以再次登入，裝置遺失請使用掛失。",
      confirmLabel: loss ? "掛失並停止登入" : "結束這次登入", tone: "danger",
    })) === false) return;
    setBusy(true);
    try {
      const proof = await approve(wallet, loss ? "security.loss" : "security.logout", { ref });
      const next = await api<View>("/api/identity/protection", { op, ref, proof });
      latest.current++;
      setView(next);
      setError("");
      toast(loss ? "線上掛失完成，請再核對鏈上權限" : "已結束登入", "ok");
      if (loss) void reload().catch(() => setError("線上已停用，鏈上權限待查"));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="掛失與登入紀錄" action={<Button size="sm" variant="ghost" onClick={load} disabled={busy}>重新查詢</Button>}>
      <p className="text-sm text-ink-2">請用另一把 Passkey 掛失遺失的憑證。同步到其他裝置的同一把憑證也會停用。</p>
      {error && <Notice tone="warn">{error}</Notice>}
      {view && <>
        <ul className="my-2 divide-y divide-line">
          {view.devices.map(d => <li key={d.keyId} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="min-w-0 text-sm"><div className="break-all font-medium">{d.label}</div><p className="text-xs text-ink-3">{short(d.keyId, 8)} · {new Date(d.addedAt).toLocaleDateString("zh-TW")}</p></div>
            {d.revoked ? <Badge tone="danger">{d.lostAt ? "已掛失" : "已停用"}</Badge> : d.keyId === view.keyId
              ? <Badge tone="ok">本次登入</Badge>
              : <Button variant="secondary" size="sm" disabled={busy} onClick={() => change("loss", d.keyId, d.label + " " + short(d.keyId, 8))}>掛失</Button>}
          </li>)}
        </ul>
        {view.devices.some(d => d.revoked) && <Notice tone="warn">網站已拒絕停用的憑證。請在下方檢查鏈上帳戶。
          {view.hasOwner && <Link href="/settings/borg" className="font-medium underline">另查 BORG 主人合約並移除仍有權限的憑證</Link>}</Notice>}
        <details className="mt-3 text-sm" data-testid="active-sessions">
          <summary className="cursor-pointer font-medium">有效登入（{view.sessions.length}）</summary>
          {view.sessions.map(x => <div key={x.ref} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{new Date(x.createdAt).toLocaleString("zh-TW")} · {short(x.keyId, 6)}</span>
            {x.current ? <Badge>目前</Badge> : <Button variant="ghost" size="sm" disabled={busy} onClick={() => change("logout", x.ref, new Date(x.createdAt).toLocaleString("zh-TW"))}>登出</Button>}
          </div>)}
        </details>
        <details className="mt-3 text-sm" data-testid="approval-history">
          <summary className="cursor-pointer font-medium">最近的 Passkey 核准</summary>
          <p className="my-2 text-xs text-ink-2">顯示最近八次本站核准與使用的憑證。文件完成狀態和鏈上交易結果請至各服務查詢。</p>
          {!view.events.length && <p className="text-ink-3">目前沒有核准紀錄</p>}
          <ol className="divide-y divide-line">
            {view.events.map(e => <li key={e.ref} className="flex flex-wrap justify-between gap-1 py-2">
              <span>{activity[e.kind] ?? "其他核准"}</span>
              <span className="text-ink-2">{new Date(e.at).toLocaleString("zh-TW")} · {short(e.keyId, 6)}</span>
            </li>)}
          </ol>
        </details>
      </>}
    </Panel>
  );
}

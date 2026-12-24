"use client";

import { useCallback, useEffect, useState } from "react";
import { getAddress } from "viem";
import { AppShell } from "@/components/app-shell";
import { useWallet } from "@/components/wallet-provider";
import { useConfirm } from "@/components/admin-ui";
import { Button, Field, inputCls, Panel, Notice, errMsg, short } from "@/components/ui";
import { DirectContacts } from "@/components/direct-contacts";
import { PrivateConversation } from "@/components/private-conversation";
import { api, type LocalWallet } from "@/lib/client";
import { approve } from "@/lib/approve";
import { localDevice, type LocalDevice } from "@/lib/private-storage";
import { channelId, createPrivateDevice, deviceId, safetyCode, trustFields, type PrivateIndex } from "@/lib/private-text";

export default function PrivatePage() {
  return <AppShell title="私人文字"><Account /></AppShell>;
}

function Account() {
  const { wallet } = useWallet();
  return wallet && <DeviceManager wallet={wallet} key={wallet.address} />;
}

function DeviceManager({ wallet }: { wallet: LocalWallet }) {
  const address = getAddress(wallet.address);
  const confirm = useConfirm();
  const [data, setData] = useState<PrivateIndex>();
  const [vault, setVault] = useState<LocalDevice>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const d = await api<PrivateIndex>("/api/private");
      if (d.me && d.me.account !== address) throw new Error("帳戶已變更，請重新登入");
      setData(d);
      setVault(await localDevice(address));
      setError("");
    } catch (e) { setData(undefined); setError(errMsg(e)); }
  }, [address]);
  useEffect(() => {
    const start = window.requestAnimationFrame(() => void refresh());
    return () => cancelAnimationFrame(start);
  }, [refresh]);

  const me = data?.me;
  const active = me && vault && data?.local && deviceId(vault.keys.public) === deviceId(me.device);
  const peer = data?.peers.find(p => p.address === selected);
  const remote = peer?.endpoint;
  const channel = me && remote && remote.account === selected ? channelId(me, remote) : "";
  const pin = vault?.pins[selected];
  const verified = !!(channel && channel === pin && peer?.trusted);
  async function action(op: "enroll" | "remove" | "trust" | "block") {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (op === "enroll") {
        if (await confirm({ title: "以這個瀏覽器接收私人文字？",
          body: "通訊金鑰只保留在這個瀏覽器。清除網站資料或換機後，你將無法讀取舊訊息。請先確認裝置只供本人使用。",
          confirmLabel: "登記這台裝置" }) === false) return;
        const keys = await createPrivateDevice();
        const device = keys.public;
        const proof = await approve(wallet, "private.enroll", { device: deviceId(device) });
        await localDevice(address, { keys, pins: {} });
        await api("/api/private", { op, device, proof });
      } else if (op === "remove" && me) {
        if (await confirm({ title: "移除通訊裝置？", tone: "danger", confirmLabel: "移除並清除密文",
          body: "平台會清除你所有私人對話的密文，雙方都無法再從此處讀取。對方已保存的內容無法收回。換機後雙方須重新核對。" }) === false) return;
        const proof = await approve(wallet, "private.remove", { ref: me.ref });
        await api("/api/private", { op, proof });
        await localDevice(address, null);
      } else if (op === "trust" && active && remote && channel) {
        const code = safetyCode(me, remote);
        if (await confirm({ title: "已從另一管道核對全部八組安全碼？",
          body: <span className="block break-all">{selected}<br />{code}<br />請比對整組安全碼，再輸入對方讀出的最後八碼。若任何一碼不符請取消。</span>,
          requireText: code.slice(-8), confirmLabel: "確認這台裝置" }) === false) return;
        const proof = await approve(wallet, "private.trust", trustFields(me, remote));
        await api("/api/private", { op, peer: selected, proof });
        await localDevice(address, { keys: vault.keys, pins: { ...vault.pins, [selected]: channel } });
      } else if (op === "block" && peer) {
        if (await confirm({ title: "封鎖聯絡人並清除這段對話？", tone: "danger",
          body: "這會停止後續私人通訊並移除雙方在本站的私人文字密文。已保存的副本及一般聊天室紀錄不受影響。",
          confirmLabel: "封鎖並清除" }) === false) return;
        const proof = await approve(wallet, "private.block", { peer: selected });
        await api("/api/private", { op, peer: selected, proof });
        setSelected("");
      }
      await refresh();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }
  return <div className="space-y-4">
    <Panel title="我的通訊裝置" action={<Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>重新整理</Button>}>
      <div className="space-y-3 text-sm leading-6 text-ink-2">
        <p>雙方各限一個瀏覽器。裝置在本機加密和解密文字。清除瀏覽器資料後無法還原舊訊息。請勿在公用裝置使用。</p>
        {data && !me && <Button onClick={() => action("enroll")} busy={busy}>以 Passkey 登記通訊裝置</Button>}
        {me && <>
          {active ? <Notice tone="ok">已綁定目前裝置 · {short(deviceId(me.device), 6)}</Notice> :
            <Notice tone="warn">此帳戶已綁定其他瀏覽器或 Passkey。請回原裝置使用，換機須先移除舊裝置。</Notice>}
          <Button variant="secondary" size="sm" onClick={() => action("remove")} disabled={busy}>移除通訊裝置</Button>
        </>}
      </div>
    </Panel>
    {error && <Notice tone="danger">{error}</Notice>}
    <DirectContacts refresh={refresh} />
    {data && <Panel title="已接受邀請的聯絡人">
      <div className="space-y-3">
        {!data.peers.length ? <p className="text-sm text-ink-2">先在上方送出或接受聯絡邀請。請勿透過陌生人提供的連結核對安全碼。</p> :
          <Field label="選擇對方">
            <select className={inputCls} disabled={busy} value={peer ? selected : ""} onChange={e => setSelected(e.target.value)}>
              <option value="">選擇聯絡人</option>
              {data.peers.map(p => <option key={p.address} value={p.address}>{p.label || "聯絡人"} · {short(p.address, 6)}</option>)}
            </select>
          </Field>}
        {peer && <>
          <p className="break-all font-mono text-xs text-ink-3">{selected}</p>
          {!remote && <Notice>對方還沒有登記通訊裝置。完成後請重新整理。</Notice>}
          {active && remote && channel && <>
            {pin && pin !== channel && <Notice tone="danger">對方的裝置已變更。請先透過本人或已知電話確認換機原因。</Notice>}
            <div className="rounded-xl bg-surface-2 px-3 py-4">
              <p className="mb-2 text-sm font-medium">雙方安全碼</p>
              <code className="block break-words text-sm leading-7 tracking-wide">{safetyCode(me, remote)}</code>
            </div>
            {verified ? <Notice tone={peer.room ? "ok" : "neutral"}>{peer.room ? "雙方已確認同一組安全碼。" : "你已核對，等待對方確認後請重新整理。"}</Notice> :
              <><p className="text-sm leading-6 text-ink-2">請當面或用已知的電話逐組核對。所有字元都相同才能開啟通訊。</p>
                <Button disabled={busy} onClick={() => action("trust")}>核對安全碼</Button></>}
          </>}
          <Button className="block" variant="ghost" size="sm" onClick={() => action("block")} disabled={busy}>封鎖並清除私人文字</Button>
        </>}
      </div>
    </Panel>}
    {active && verified && remote && peer?.room && <PrivateConversation key={peer.room} room={peer.room} keys={vault.keys} me={me} peer={remote} />}
  </div>;
}

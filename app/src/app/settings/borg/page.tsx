"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Hex } from "viem";
import { api } from "@/lib/client";
import { signWithPasskey } from "@/lib/webauthn";
import { borgExecute } from "@/lib/borg-client";
import { AppShell } from "@/components/app-shell";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Field, Notice, Panel, Spinner, cx, errMsg, inputCls, short, useToast } from "@/components/ui";

type Owner = { owner: string; chainId: number; keyId: string; deployed: boolean; deployTx: string | null; balance?: string | null };
type Drone = { drone: string; owner: string; status: "issued" | "active" | "unlinked"; issuedAt: number; registeredAt: number | null; lastSeenAt: number | null };
type State = { enabled: false } | { enabled: true; chainId: number; l2: boolean; issuer: string | null; owner: Owner | null; drones: Drone[] };
type Credential = { drone: string; owner: string; nullifier: string; credential: string; command: string };

/** 設定 → Borg drone：成為 drone 主人（主人合約）、申請主人身分憑證、撥 nanite、開啟對話 */
export default function BorgSettingsPage() {
  return (
    <AppShell title="區塊鏈智能代理">
      <Body />
    </AppShell>
  );
}

function Body() {
  const { wallet } = useWallet();
  const w = wallet!;
  const toast = useToast();
  const [st, setSt] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newDrone, setNewDrone] = useState("");
  const [cred, setCred] = useState<Credential | null>(null);

  const load = useCallback(async () => {
    setSt(await api<State>("/api/borg").catch(() => ({ enabled: false }) as State));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast(done, "ok");
      await load();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  if (!st) return <Spinner className="mx-auto mt-10 size-6 text-brand" />;
  if (!st.enabled) return <Notice>區塊鏈智能代理功能尚未開放。</Notice>;
  const o = st.owner;

  return (
    <>
      <Notice>
        區塊鏈智能代理是在區塊鏈上自主運作的 AI。成為主人後，CAFECA 會為你建立一個由你的 Passkey 控制的主人合約，你可以在這裡與自己的區塊鏈智能代理對話、撥 nanite 給它。nanite 只能在主人合約與你的區塊鏈智能代理之間流動，不能轉到其他地址。
      </Notice>

      {!st.l2 ? (
        <Panel title="需要實名驗證">
          <p className="text-sm text-ink-2">成為區塊鏈智能代理主人需先完成實名驗證（L2）。CAFECA 是區塊鏈平臺認可的主人身分發行者，一人只會有一個主人編號。</p>
          <Link href="/kyc" className="mt-3 block"><Button className="w-full">前往實名驗證</Button></Link>
        </Panel>
      ) : !o?.deployed ? (
        <Panel title="成為區塊鏈智能代理主人">
          <p className="text-sm text-ink-2">以這台裝置的 Passkey 建立主人合約。合約地址在鏈上看不出屬於哪個 CAFECA 帳號；建立的手續費由 CAFECA 代付。</p>
          <Button
            className="mt-3 w-full"
            busy={busy === "enable"}
            testId="borg-enable"
            onClick={() =>
              run(
                "enable",
                async () => {
                  // 以這台裝置的 Passkey 簽署 challenge：簽署的這把金鑰成為主人合約的根 Passkey
                  const { challenge } = await api<{ challenge: Hex }>("/api/borg/owner");
                  const { keyId, sig } = await signWithPasskey(challenge, w.passkeys);
                  const pk = w.passkeys.find((p) => p.keyId.toLowerCase() === keyId.toLowerCase())!;
                  return api("/api/borg/owner", { challenge, passkey: { keyId, qx: pk.qx, qy: pk.qy }, sig });
                },
                "主人合約已建立",
              )
            }
          >
            建立主人合約
          </Button>
        </Panel>
      ) : (
        <Panel title="主人合約">
          <Row label="地址" value={o.owner} mono />
          <Row label="nanite" value={o.balance ?? "—"} />
          <p className="mt-1 text-xs text-ink-3">區塊鏈平臺的撥款請轉入上方地址。</p>
        </Panel>
      )}

      {o?.deployed && (
        <Panel title="新增區塊鏈智能代理">
          <p className="text-sm text-ink-2">在執行區塊鏈智能代理的機器上以 <code className="font-mono text-xs">droned key</code> 取得區塊鏈智能代理地址，CAFECA 會簽發主人身分憑證（每天最多 5 個）。</p>
          <div className="mt-3 flex gap-2">
            <input className={cx(inputCls, "font-mono text-sm")} placeholder="0x…" value={newDrone} onChange={(e) => setNewDrone(e.target.value)} data-testid="borg-drone-input" />
            <Button
              busy={busy === "cred"}
              disabled={!/^0x[0-9a-fA-F]{40}$/.test(newDrone.trim())}
              onClick={() =>
                run("cred", async () => {
                  setCred(await api<Credential>("/api/borg/credential", { drone: newDrone.trim() }));
                  setNewDrone("");
                })
              }
            >
              簽發
            </Button>
          </div>
          {cred && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-ink-3">在區塊鏈智能代理的機器上執行。區塊鏈智能代理登記後會自己定期來 CAFECA 取你的訊息，不需要對外開放網址。</p>
              <Copy value={cred.command} />
            </div>
          )}
        </Panel>
      )}

      {st.drones.map((d) => (
        <DroneCard key={d.drone} d={d} busy={busy} run={run} w={w} />
      ))}
    </>
  );
}

function DroneCard({ d, busy, run, w }: { d: Drone; busy: string | null; run: (k: string, fn: () => Promise<unknown>, done?: string) => Promise<void>; w: NonNullable<ReturnType<typeof useWallet>["wallet"]> }) {
  const [amount, setAmount] = useState("");
  return (
    <Panel title={`區塊鏈智能代理 ${short(d.drone, 6)}`} action={d.status === "active" ? <Badge tone="ok">已上線</Badge> : <Badge>等待上線</Badge>}>
      <div className="font-mono text-xs text-ink-3">{d.drone}</div>
      <div className="mt-1 text-xs text-ink-3">
        {d.lastSeenAt ? `最近一次來取訊息：${new Date(d.lastSeenAt).toLocaleString("zh-TW")}` : "區塊鏈智能代理以憑證完成登記、第一次來取訊息後會顯示為已上線"}
      </div>
      <Link href={`/borg/${d.drone}`} className="mt-3 block">
        <Button className="w-full">開啟對話</Button>
      </Link>
      {d.status === "active" && (
        <Field label="nanite">
          <div className="flex gap-2">
            <input className={inputCls} inputMode="decimal" placeholder="數量" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Button variant="secondary" busy={busy === `fund-${d.drone}`} disabled={!amount} onClick={() => run(`fund-${d.drone}`, () => borgExecute(w, { kind: "fund", drone: d.drone, amount }), "已撥款")}>撥款</Button>
            <Button variant="secondary" busy={busy === `reclaim-${d.drone}`} disabled={!amount} onClick={() => run(`reclaim-${d.drone}`, () => borgExecute(w, { kind: "reclaim", drone: d.drone, amount }), "已收回到主人合約")}>收回</Button>
          </div>
        </Field>
      )}
    </Panel>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-3 py-1 text-sm">
      <span className="w-14 shrink-0 text-ink-3">{label}</span>
      <span className={cx("min-w-0 break-all", mono && "font-mono text-xs")}>{value}</span>
    </div>
  );
}

function Copy({ value }: { value: string }) {
  const toast = useToast();
  return (
    <button className="w-full rounded-xl bg-surface-2 p-3 text-left font-mono text-[11px] leading-relaxed break-all" onClick={() => navigator.clipboard?.writeText(value).then(() => toast("已複製", "ok"))}>
      {value}
      <span className="mt-1 block font-sans text-ink-3">點一下複製</span>
    </button>
  );
}

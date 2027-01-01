"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Address } from "viem";
import { DEPLOYMENT, NETWORK } from "@/lib/config";
import { knownIdentities, loginWithDevicePasskey, registerIdentity, saveWallet } from "@/lib/client";
import { registerPasskey, type PasskeyInfo } from "@/lib/webauthn";
import { CardPreviewTrigger } from "@/components/card-preview";
import { CafecaMark, CafecaWordmark } from "@/components/cafeca-logo";
import { LoginIcon } from "@/components/login-icon";
import { VerifyWithoutAccount } from "@/components/proof-actions";
import { useWallet } from "@/components/wallet-provider";
import { Button, Notice, Panel, Spinner, errMsg, short, useToast } from "@/components/ui";
import type { RegistrationMode } from "@/server/activation/private";

const noop = () => () => {};

/** Info: (20261211 - Luphia) 從深連結（第三方登入、智能代理連結頁、授權頁、區塊鏈智能代理配對頁）過來時，完成後回到原畫面；只接受這些站內路徑 */
function dest() {
  const n = new URLSearchParams(window.location.search).get("next");
  return n && /^\/(dl\/|agent\/|oauth\/|borg\/pair$|(?:documents|private|company|security|settings\/(?:agents|borg))$)/.test(n) && !n.startsWith("//") ? n : "/id";
}

export default function Onboarding({ mode }: { mode: RegistrationMode }) {
  const trial = mode === "public-pilot";
  const canCreate = trial || mode === "open";
  const { wallet, hydrated, refreshSession } = useWallet();
  const router = useRouter();
  const toast = useToast();
  const known = useSyncExternalStore(noop, () => knownIdentities().length > 0, () => false);
  const [busy, setBusy] = useState<"login" | "create" | null>(null);
  const [progress, setProgress] = useState<string[]>([]);
  /** Info: (20261207 - Luphia) 這把 Passkey 在目前網路沒有身分（例如 Boltchain 時期建立的）：可沿用同一把私鑰建立身分 */
  const [orphan, setOrphan] = useState<PasskeyInfo | null>(null);
  /** Info: (20261207 - Luphia) Boltchain 時期的原身分地址（同一把根金鑰在本鏈以舊工廠重建） */
  const [legacy, setLegacy] = useState<{ address: Address; data: string[] } | null>(null);

  useEffect(() => {
    if (hydrated && wallet) router.replace(dest());
  }, [hydrated, wallet, router]);

  // Info: (20261231 - Luphia) Caloud 換版後等監督程序與金鑰索引追上。只重讀頁面狀態，不重試 WebAuthn 或註冊請求。
  useEffect(() => {
    if (mode !== "syncing" || busy || wallet) return;
    const refresh = () => { if (document.visibilityState === "visible") router.refresh(); };
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [mode, busy, wallet, router]);

  const log = (s: string) => setProgress((p) => [...p, s]);

  /** Info: (20260927 - Luphia) 此裝置已有 FIDO2 金鑰：直接用它登入 */
  const login = async () => {
    setBusy("login");
    try {
      const found = await loginWithDevicePasskey(() => toast("請用同一把 Passkey 再確認一次", "neutral"));
      if (!found) return;
      if (found.kind === "orphan") {
        if (!canCreate && mode !== "pilot") return toast("這把 Passkey 尚未登記，目前暫停建立身分。", "neutral");
        setOrphan(found.passkey);
        setLegacy(found.legacy);
        return;
      }
      // Info: (20261207 - Luphia) 伺服器已以資料庫中的金鑰驗證並建立 session（不需要區塊鏈）
      saveWallet({ address: found.address, passkeys: [found.passkey], createdAt: Date.now() });
      await refreshSession();
      toast("已登入", "ok");
      router.replace(dest());
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  /**
   * Info: (20261208 - Luphia)
   * 建立身分（docs/identity-continuity-plan.md 第 1、4 階段）：
   * 1. 在資料庫登記身分（Passkey 簽章證明持有金鑰；不需要區塊鏈），立即可以登入使用；
   * 2. 錢包合約不在此時部署：第一次送出鏈上操作時由 submitOp 自動附上 initCode 部署。
   * existing：沿用裝置上已有的 Passkey（同一把私鑰），例如 Boltchain 時期建立的 Passkey；
   * legacy：Boltchain 時期的身分，以舊工廠回到原本的地址。
   */
  const create = async (existing?: PasskeyInfo, opts: { legacy?: boolean } = {}) => {
    if (!canCreate && !(mode === "pilot" && existing)) return;
    const kind = opts.legacy ? "legacy" : "v2";
    setBusy("create");
    setProgress([]);
    try {
      let pk: PasskeyInfo;
      if (existing) {
        log("沿用此裝置原有的 Passkey（同一把私鑰）…");
        pk = existing;
      } else {
        log("在此裝置建立 FIDO2 金鑰…");
        pk = await registerPasskey(`CAFECA ${trial ? "試辦" : "數位"}身分 ${new Date().toLocaleDateString("zh-TW")}`, "此裝置");
      }
      log(existing ? "登記身分…" : "請再用剛建立的金鑰確認一次，登記身分…");
      const address = await registerIdentity(pk, kind, { alreadyVerified: !!existing });
      log(`身分地址 ${address}`);
      saveWallet({ address, passkeys: [pk], createdAt: Date.now() });
      setOrphan(null);
      setLegacy(null);
      await refreshSession();

      toast(trial ? "試辦身分已建立" : "數位身分已建立", "ok");
      router.replace(trial ? "/id" : dest());
    } catch (e) {
      toast(errMsg(e), "danger");
      log("失敗：" + errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const loginBtn = (
    <Button key="login" className="w-full" variant={known || !canCreate ? "primary" : "secondary"} onClick={login} busy={busy === "login"} disabled={!!busy}>
      <LoginIcon /> 以此裝置的 Passkey 登入
    </Button>
  );
  const createBtn = canCreate && !orphan && (
    <Button key="create" className="w-full" variant={known ? "secondary" : "primary"} onClick={() => create()}
      testId={trial ? "pilot-register" : undefined} busy={busy === "create"} disabled={!!busy}>
      <CafecaMark className="size-5" /> {trial ? "用 Passkey 註冊試辦身分" : "建立新的數位身分"}
    </Button>
  );

  return (
    <div data-cafeca-registration={mode} className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pb-10 pt-10">
      <div className="mb-8">
        <Link href="/" className="inline-flex items-center gap-2">
          <CafecaWordmark />
        </Link>
        <h1 className="mt-2 text-[28px] font-bold leading-tight">你的數位身分證</h1>
        <p className="mt-2 text-[15px] text-ink-2">
          {trial ? "首次使用請建立一把新的 Passkey，再用同一把確認。已有試辦身分可直接登入。" :
            "用 Passkey 登入個人帳戶，管理裝置、簽署文件或與他人對話。"}
        </p>
        {!busy && <VerifyWithoutAccount />}
      </div>

      {trial && <div className="mb-4">
        <Notice tone="brand">本次只建立試辦身分，請勿填寫真實個資。註冊免費，不會送出鏈上交易或取得實名資格。</Notice>
      </div>}
      {mode === "syncing" && <div className="mb-4">
        <Notice>正在確認節點與金鑰同步狀態。這個頁面會自動更新，已有身分可直接登入。</Notice>
      </div>}

      {mode === "closed" && (
        <div className="mb-4">
          <Notice tone="warn">
            {DEPLOYMENT.deployed ? "目前暫停建立新身分。" : NETWORK.name + " 錢包合約尚未設定完成。"}已有帳戶仍可嘗試登入。
          </Notice>
        </div>
      )}
      {mode === "pilot" && (
        <div className="mb-4">
          <Notice tone="brand">本站僅供驗收。請用事先核准的測試 Passkey 登入，首次使用時再確認登記。</Notice>
        </div>
      )}

      {orphan && (
        <div className="mb-4 space-y-3" data-testid="orphan-passkey">
          {mode === "pilot" || trial ? (
            <Button className="w-full" onClick={() => create(orphan)} busy={busy === "create"} disabled={!!busy}>
              <CafecaMark className="size-5" /> {trial ? "用這把 Passkey 完成試辦註冊" : "登記核准的驗收身分"}
            </Button>
          ) : legacy && DEPLOYMENT.legacyFactory ? (
            <>
              <Notice tone="brand">
                這把 Passkey 在 {NETWORK.name} 之前建立的身分是 <span className="font-mono">{short(legacy.address, 6)}</span>。可以在 {NETWORK.name}{" "}
                恢復同一個身分地址，繼續使用同一把 Passkey
                {legacy.data.length ? `，並沿用原本的${legacy.data.join("、")}` : ""}。
                如果這把 Passkey 是後來才加入身分的裝置，請改用當初建立身分的那台裝置恢復，再把這台加回去。
              </Notice>
              <Button className="w-full" onClick={() => create(orphan, { legacy: true })} busy={busy === "create"} disabled={!!busy}>
                <CafecaMark className="size-5" /> 恢復原本的身分 {short(legacy.address, 4)}
              </Button>
            </>
          ) : (
            <>
              <Notice tone="brand">
                這把 Passkey 是在 {NETWORK.name} 之前建立的，原本的身分沒有搬過來。你可以繼續使用同一把 Passkey（同一把私鑰），在 {NETWORK.name}{" "}
                建立身分；代稱與實名驗證需要重新設定。
              </Notice>
              <Button className="w-full" onClick={() => create(orphan)} busy={busy === "create"} disabled={!!busy}>
                <CafecaMark className="size-5" /> 用這把 Passkey 建立身分
              </Button>
            </>
          )}
          <button type="button" className="block w-full text-center text-xs text-ink-3 hover:text-brand" onClick={() => { setOrphan(null); setLegacy(null); }}>
            改用其他方式
          </button>
        </div>
      )}

      <Panel className="rise">
        <div className="space-y-3">{known ? [loginBtn, createBtn] : [createBtn, loginBtn]}</div>
        <p className="mt-4 text-xs leading-relaxed text-ink-3">
          請在自己的裝置完成 Passkey 驗證。Passkey 可能透過你的密碼管理工具同步，請一併保護該帳戶與復原方式。
        </p>

        {progress.length > 0 && (
          <div className="mt-4 space-y-1 rounded-xl bg-surface-2 p-3 text-xs text-ink-2">
            {progress.map((p, i) => (
              <div key={i}>{p.startsWith("身分地址 ") ? `身分地址 ${short(p.slice(5), 6)}` : p}</div>
            ))}
            {busy === "create" && <Spinner className="mt-1 text-brand" />}
          </div>
        )}
      </Panel>

      <div className="mt-4"><CardPreviewTrigger disabled={!!busy} /></div>
      <div className="mt-4 space-y-2 text-center text-sm">
        <Link href="/link" className="block text-ink-2 hover:text-brand">已經有身分？連結既有身份</Link>
        <Link href="/recover" className="block text-ink-2 hover:text-brand">裝置都不見了？恢復身分</Link>
        <Link href="/" className="block text-xs text-ink-3 hover:text-brand">什麼是數位身分證？</Link>
      </div>
    </div>
  );
}

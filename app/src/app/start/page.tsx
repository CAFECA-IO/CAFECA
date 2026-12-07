"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { concat, encodeFunctionData, type Address, type Hex } from "viem";
import { DEPLOYMENT, NETWORK } from "@/lib/config";
import { deviceDirectoryAbi, identityAccountFactoryAbi } from "@/lib/contracts/abis";
import { api, knownIdentities, loginWithDevicePasskey, passkeySigner, registerIdentity, saveWallet, submitOp } from "@/lib/client";
import { ensureDeviceKey } from "@/lib/chat-crypto";
import { execCall } from "@/lib/userop";
import { registerPasskey, type PasskeyInfo } from "@/lib/webauthn";
import { CardFront } from "@/components/cafeca-card";
import { PasskeyIcon } from "@/components/icons";
import { CafecaMarkGradient } from "@/components/cafeca-logo";
import { useWallet } from "@/components/wallet-provider";
import { Button, Notice, Panel, Spinner, TxLink, errMsg, short, useToast } from "@/components/ui";

const noop = () => () => {};

/** 從深連結（例如第三方登入）過來時，完成後回到原畫面；只接受站內 /dl/ 路徑 */
function dest() {
  const n = new URLSearchParams(window.location.search).get("next");
  return n && n.startsWith("/dl/") ? n : "/wallet";
}

export default function Onboarding() {
  const { wallet, hydrated, refreshSession } = useWallet();
  const router = useRouter();
  const toast = useToast();
  const known = useSyncExternalStore(noop, () => knownIdentities().length > 0, () => false);
  const [busy, setBusy] = useState<"login" | "create" | null>(null);
  const [progress, setProgress] = useState<string[]>([]);
  const [tx, setTx] = useState<Hex | null>(null);
  /** 這把 Passkey 在目前網路沒有身分（例如 Boltchain 時期建立的）：可沿用同一把私鑰建立身分 */
  const [orphan, setOrphan] = useState<PasskeyInfo | null>(null);
  /** Boltchain 時期的原身分地址（同一把根金鑰在本鏈以舊工廠重建） */
  const [legacy, setLegacy] = useState<{ address: Address; data: string[] } | null>(null);

  useEffect(() => {
    if (hydrated && wallet) router.replace(dest());
  }, [hydrated, wallet, router]);

  const log = (s: string) => setProgress((p) => [...p, s]);

  /** 此裝置已有 FIDO2 金鑰：直接用它登入 */
  const login = async () => {
    setBusy("login");
    try {
      const found = await loginWithDevicePasskey(() => toast("請用同一把 Passkey 再確認一次", "neutral"));
      if (!found) return;
      if (found.kind === "orphan") {
        setOrphan(found.passkey);
        setLegacy(found.legacy);
        return;
      }
      // 伺服器已以資料庫中的金鑰驗證並建立 session（不需要區塊鏈）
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
   * 建立身分（docs/identity-continuity-plan.md 第 1、4 階段）：
   * 1. 在資料庫登記身分（Passkey 簽章證明持有金鑰；不需要區塊鏈），立即可以登入使用；
   * 2. 接著嘗試部署錢包合約；區塊鏈暫時不可用時略過，第一次用到資產時再部署。
   * existing：沿用裝置上已有的 Passkey（同一把私鑰），例如 Boltchain 時期建立的 Passkey；
   * legacy：Boltchain 時期的身分，以舊工廠回到原本的地址。
   */
  const create = async (existing?: PasskeyInfo, opts: { legacy?: boolean } = {}) => {
    const kind = opts.legacy ? "legacy" : "v2";
    const factory = (opts.legacy ? DEPLOYMENT.legacyFactory : DEPLOYMENT.factory) as Address;
    setBusy("create");
    setProgress([]);
    try {
      let pk: PasskeyInfo;
      if (existing) {
        log("沿用此裝置原有的 Passkey（同一把私鑰）…");
        pk = existing;
      } else {
        log("在此裝置建立 FIDO2 金鑰…");
        pk = await registerPasskey(`CAFECA 數位身分 ${new Date().toLocaleDateString("zh-TW")}`, "此裝置");
      }
      log(existing ? "登記身分…" : "請再用剛建立的金鑰確認一次，登記身分…");
      const address = await registerIdentity(pk, kind, { alreadyVerified: !!existing });
      log(`身分地址 ${address}`);
      saveWallet({ address, passkeys: [pk], createdAt: Date.now() });
      setOrphan(null);
      setLegacy(null);
      await refreshSession();

      // 錢包合約：能部署就現在部署；失敗不影響身分與登入
      try {
        const initCode = concat([
          factory,
          encodeFunctionData({ abi: identityAccountFactoryAbi, functionName: "createAccount", args: [pk.qx, pk.qy, pk.rpIdHash] }),
        ]);
        const dev = await ensureDeviceKey();
        const callData = execCall(
          DEPLOYMENT.deviceDirectory,
          encodeFunctionData({ abi: deviceDirectoryAbi, functionName: "registerDevice", args: [dev.deviceId, dev.pub] }),
        );
        log(`請用${existing ? "這把 Passkey" : "剛建立的金鑰"}簽署，部署錢包合約（gas 由平台贊助）…`);
        const res = await submitOp({ sender: address, validator: DEPLOYMENT.keyring, callData, initCode, signer: passkeySigner([pk]) });
        setTx(res.txHash);
        log("錢包合約已部署 ✓");
        saveWallet({ address, passkeys: [pk], deviceId: dev.deviceId, createdAt: Date.now() });
        log("領取測試用 TWDC…");
        await api("/api/faucet", { address }).catch(() => undefined);
      } catch (e) {
        log(`錢包合約稍後再建立（${errMsg(e)}）；身分已可正常使用`);
      }
      toast("數位身分已建立", "ok");
      router.replace(dest());
    } catch (e) {
      toast(errMsg(e), "danger");
      log("失敗：" + errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const loginBtn = (
    <Button key="login" className="w-full" variant={known ? "primary" : "secondary"} onClick={login} busy={busy === "login"} disabled={!!busy}>
      <PasskeyIcon className="size-5" /> 以此裝置的 Passkey 登入
    </Button>
  );
  const createBtn = (
    <Button key="create" className="w-full" variant={known ? "secondary" : "primary"} onClick={() => create()} busy={busy === "create"} disabled={!!busy}>
      建立新的數位身分
    </Button>
  );

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pb-10 pt-10">
      <div className="mb-8">
        <Link href="/" className="inline-flex items-center gap-2">
          <CafecaMarkGradient className="size-7" />
          <span className="text-gradient text-sm font-semibold tracking-[0.3em]">CAFECA</span>
        </Link>
        <h1 className="mt-2 text-[28px] font-bold leading-tight">你的數位身分證，也是錢包</h1>
        <p className="mt-2 text-[15px] text-ink-2">
          不需要帳號密碼，也不需要第三方登入：你裝置上的 FIDO2 金鑰就是你的身分。
        </p>
      </div>

      <div className="relative mx-auto mb-8 w-full max-w-[340px]">
        <CardFront className="-rotate-3" />
      </div>

      {!DEPLOYMENT.deployed && (
        <div className="mb-4">
          <Notice tone="warn">合約尚未部署到 {NETWORK.name}。請在專案目錄執行 npm run deploy。</Notice>
        </div>
      )}

      {orphan && (
        <div className="mb-4 space-y-3" data-testid="orphan-passkey">
          {legacy && DEPLOYMENT.legacyFactory ? (
            <>
              <Notice tone="brand">
                這把 Passkey 在 {NETWORK.name} 之前建立的身分是 <span className="font-mono">{short(legacy.address, 6)}</span>。可以在 {NETWORK.name}{" "}
                恢復同一個身分地址，繼續使用同一把 Passkey
                {legacy.data.length ? `，並沿用原本的${legacy.data.join("、")}` : ""}。
                如果這把 Passkey 是後來才加入身分的裝置，請改用當初建立身分的那台裝置恢復，再把這台加回去。
              </Notice>
              <Button className="w-full" onClick={() => create(orphan, { legacy: true })} busy={busy === "create"} disabled={!!busy}>
                <PasskeyIcon className="size-5" /> 恢復原本的身分 {short(legacy.address, 4)}
              </Button>
            </>
          ) : (
            <>
              <Notice tone="brand">
                這把 Passkey 是在 {NETWORK.name} 之前建立的，原本的身分沒有搬過來。你可以繼續使用同一把 Passkey（同一把私鑰），在 {NETWORK.name}{" "}
                建立身分；代稱與實名驗證需要重新設定。
              </Notice>
              <Button className="w-full" onClick={() => create(orphan)} busy={busy === "create"} disabled={!!busy}>
                <PasskeyIcon className="size-5" /> 用這把 Passkey 建立身分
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
          建立身分時，裝置會以指紋或臉部辨識產生一把私鑰，私鑰不會離開裝置的安全晶片。身分地址由這把金鑰的公鑰決定；之後可以加入其他裝置一起管理，完成實名驗證後還會有平台備援金鑰，也可以購買
          CAFECA 實體卡。
        </p>

        {progress.length > 0 && (
          <div className="mt-4 space-y-1 rounded-xl bg-surface-2 p-3 text-xs text-ink-2">
            {progress.map((p, i) => (
              <div key={i}>{p.startsWith("身分地址 ") ? `身分地址 ${short(p.slice(5), 6)}` : p}</div>
            ))}
            {busy === "create" && <Spinner className="mt-1 text-brand" />}
            {tx && <div>交易：<TxLink hash={tx} /></div>}
          </div>
        )}
      </Panel>

      <div className="mt-4 space-y-2 text-center text-sm">
        <Link href="/link" className="block text-ink-2 hover:text-brand">已經有身分？連結既有身份</Link>
        <Link href="/recover" className="block text-ink-2 hover:text-brand">裝置都不見了？恢復身分</Link>
        <Link href="/" className="block text-xs text-ink-3 hover:text-brand">什麼是數位身分證？</Link>
      </div>
    </div>
  );
}

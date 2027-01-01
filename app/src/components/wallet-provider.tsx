"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { zeroAddress, type Address } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { attestationRegistryAbi, identityRegistryAbi, keyringValidatorAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { api, checkLogin, clearWallet, loadWallet, publicClient, type LocalWallet } from "@/lib/client";

import { keyringOf, recoveryFor, sign1271 } from "@/lib/keyring";

type ChainState = {
  deployed: boolean;
  bolt: bigint;
  masterMode: boolean;
  level: number;
  /** Info: (20260929 - Luphia) v2 身分狀態（IdentityStatus）；舊部署沒有 v2 時為 null */
  identityStatus: number | null;
  recoveryPending: boolean;
  /** Info: (20260927 - Luphia) 平台備援金鑰（KYC 通過後安裝；零地址＝尚未啟用） */
  guardian: Address | null;
  loaded: boolean;
};

type Ctx = {
  wallet: LocalWallet | null;
  hydrated: boolean;
  session: Address | null;
  trial: boolean;
  handle: string | null;
  chain: ChainState;
  refresh: () => Promise<void>;
  refreshSession: () => Promise<void>;
  unlock: () => Promise<void>;
  /** Info: (20260927 - Luphia) 登出此裝置：清除 session 與本機錢包資料（金鑰仍在裝置上，之後可直接以 Passkey 登入） */
  logout: () => Promise<void>;
  /** Info: (20260927 - Luphia) 餘額預設隱藏；顯示只在本次開啟期間有效，重新整理或重新開啟後又會隱藏 */
  showBalance: boolean;
  setShowBalance: (v: boolean) => void;
};

const EMPTY: ChainState = { deployed: false, bolt: 0n, masterMode: false, level: 0, identityStatus: null, recoveryPending: false, guardian: null, loaded: false };

const WalletCtx = createContext<Ctx | null>(null);

function subscribe(cb: () => void) {
  window.addEventListener("cafeca-wallet", cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener("cafeca-wallet", cb);
    window.removeEventListener("storage", cb);
  };
}

let cachedRaw: string | null = null;
let cachedWallet: LocalWallet | null = null;
function snapshot(): LocalWallet | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem("cafeca.wallet.v1");
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedWallet = loadWallet();
  }
  return cachedWallet;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const wallet = useSyncExternalStore(subscribe, snapshot, () => null);
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const [session, setSession] = useState<Address | null>(null);
  const [trial, setTrial] = useState(false);
  const [handle, setHandle] = useState<string | null>(null);
  const [chain, setChain] = useState<ChainState>(EMPTY);
  const [showBalance, setShowBalance] = useState(false);

  const latest = useRef(0);
  const refreshSession = useCallback(async () => {
    const seq = ++latest.current;
    const me = await api<{ address: Address | null; keyId: string; handle: string | null; trial?: boolean }>("/api/auth/me").catch(() => null);
    if (seq !== latest.current) return;
    const local = loadWallet();
    const matches = me?.address && typeof local?.address === "string" && local.address.toLowerCase() === me.address.toLowerCase() &&
      Array.isArray(local.passkeys) && local.passkeys.some(k => typeof k?.keyId === "string" && k.keyId.toLowerCase() === me.keyId);
    setSession(matches ? me.address : null);
    setTrial(!!matches && me.trial === true);
    setHandle(matches ? me.handle : null);
    if (!matches) setShowBalance(false);
  }, []);

  // Info: (20261224 - Luphia) 遠端登出後，返回分頁或收到拒絕時重新核對本站登入，鎖住已開啟的受保護畫面。
  useEffect(() => {
    if (!session) return;
    const verify = () => { if (!document.hidden) void refreshSession(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) verify(); };
    document.addEventListener("visibilitychange", verify);
    window.addEventListener(checkLogin, verify);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", verify);
      window.removeEventListener(checkLogin, verify);
      window.removeEventListener("pageshow", restored);
    };
  }, [session, refreshSession]);

  const refresh = useCallback(async () => {
    if (trial || !wallet || !DEPLOYMENT.deployed) return;
    const a = wallet.address;
    try {
      const kr = await keyringOf(a);
      const rv = recoveryFor(kr);
      const [code, st, att, pending, guardian] = await Promise.all([
        publicClient.getCode({ address: a }),
        publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "accountState", args: [a] }),
        // Info: (20260929 - Luphia) 有 v2 時以 v2 的有效等級為準（撤銷、暫停都會降為 0）
        DEPLOYMENT.identityRegistry
          ? publicClient
              .readContract({ address: DEPLOYMENT.identityRegistry, abi: identityRegistryAbi, functionName: "statusOf", args: [a] })
              .then((r) => ({ level: r[2], status: r[3] as number | null }))
          : publicClient
              .readContract({ address: DEPLOYMENT.attestation, abi: attestationRegistryAbi, functionName: "levelOf", args: [a] })
              .then((level) => ({ level, status: null as number | null })),
        publicClient.readContract({ address: rv, abi: recoveryValidatorAbi, functionName: "isPending", args: [a] }),
        publicClient.readContract({ address: rv, abi: recoveryValidatorAbi, functionName: "guardianOf", args: [a] }),
      ]);
      setChain({
        deployed: !!code && code !== "0x",
        bolt: 0n,
        masterMode: st[1] > 0,
        level: att.level,
        identityStatus: att.status,
        recoveryPending: pending,
        guardian: guardian === zeroAddress ? null : guardian,
        loaded: true,
      });
    } catch (e) {
      console.warn("refresh failed", e);
      setChain((c) => ({ ...c, loaded: true }));
    }
  }, [trial, wallet]);

  const unlock = useCallback(async () => {
    if (!wallet) throw new Error("尚未建立身分");
    const { hash } = await api<{ hash: `0x${string}` }>(`/api/auth/challenge?address=${wallet.address}`);
    const { signature } = await sign1271(wallet, { hash });
    await api("/api/auth/verify", { signature });
    await refreshSession();
  }, [wallet, refreshSession]);

  const logout = useCallback(async () => {
    await api("/api/auth/logout", {}).catch(() => undefined);
    latest.current++;
    setSession(null);
    setTrial(false);
    setHandle(null);
    setChain(EMPTY);
    setShowBalance(false);
    clearWallet();
  }, []);

  useEffect(() => {
    // Info: (20260927 - Luphia) 首次載入時同步伺服器 session 與鏈上狀態（外部系統同步）
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (trial) return;
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh, trial]);

  const value = useMemo(
    () => ({ wallet, hydrated, session, trial, handle, chain, refresh, refreshSession, unlock, logout, showBalance, setShowBalance }),
    [wallet, hydrated, session, trial, handle, chain, refresh, refreshSession, unlock, logout, showBalance],
  );
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}

export function useWallet() {
  const c = useContext(WalletCtx);
  if (!c) throw new Error("WalletProvider missing");
  return c;
}

import { defineChain, type Address } from "viem";
import { publicDeployment } from "./deployment";

export type Deployment = {
  chainId: number;
  deployed: boolean;
  entryPoint: Address;
  accountImpl: Address;
  factory: Address;
  keyring: Address;
  recovery: Address;
  channelValidator: Address;
  channelManager: Address;
  attestation: Address;
  /** Info: (20260929 - Luphia) IdentityRegistry v2（規格 §16.2）；舊部署沒有時為 undefined，程式退回讀 v1 */
  identityRegistry?: Address;
  deviceDirectory: Address;
  /** Info: (20260929 - Luphia) 法人帳戶（規格 §16.4）；舊部署沒有時為 undefined（npm run deploy -- --entity 增量部署） */
  memberValidator?: Address;
  auditAnchor?: Address;
  /** Info: (20261207 - Luphia) 通用存證合約（資產 epoch、資料證明、稽核紀錄；見 server/anchor） */
  cafecaAnchor?: Address;
  /** Info: (20261224 - Luphia) 舊部署已登記的唯讀地址參照。新站不自動重建歷史工廠。 */
  legacyFactory?: Address;
  legacyAccountImpl?: Address;
  multisig?: Address;
  /** Info: (20261215 - Luphia) 共同帳戶（CafecaSharedAccount 實作與工廠；npm run deploy -- --shared-account 增量部署） */
  sharedAccountImpl?: Address;
  sharedAccountFactory?: Address;
  /**
   * Info: (20261211 - Luphia)
   * ERC-7739 世代（docs/erc7739-deploy.md；npm run deploy -- --erc7739 增量部署）：
   * 新身分由 factory3 建立（身分種類 v3），第一代身分可遷移到 keyring2。沒有時為 undefined，一切維持第一代。
   */
  keyring2?: Address;
  recovery2?: Address;
  factory3?: Address;
  erc7739Hasher?: Address;
  entityFactory?: Address;
  paymaster: Address;
  startBlock: number;
  /**
   * Info: (20261214 - Luphia)
   * 部署時鏈的創世區塊雜湊（npm run deploy 自動寫入；舊部署沒有）。
   * 鏈重置後 chainId 不變、CREATE3 合約地址也相同，只有創世區塊不同：
   * 伺服器以此判斷鏈是否已重置（server/chain-guard.ts），鏈下的同步進度也以它區分部署（deploymentTag）。
   */
  genesisHash?: `0x${string}`;
};

/** Info: (20261207 - Luphia) 網路設定（deployments/networks.json，由 next.config.ts 依 CAFECA_NETWORK 選定，預設 borgchain） */
export type Network = {
  key: string;
  chainId: number;
  name: string;
  rpc: string;
  explorer: string;
  native: { name: string; symbol: string; decimals: number };
  deprecated?: boolean;
};

const BORGCHAIN: Network = {
  key: "borgchain",
  chainId: 28222,
  name: "BorgChain",
  rpc: "https://borg-rpc.caloud.tw",
  explorer: "https://borg-explorer.caloud.tw",
  native: { name: "BOLT", symbol: "BOLT", decimals: 18 },
};

// Info: (20261228 - Luphia) 同一映像可供不同環境使用。瀏覽器只採用根頁提供的鏈號，不接受請求參數或外部 RPC。
export const PILOT_CHAIN = 0xcafeca;
export const dedicated = typeof window === "undefined"
  ? process.env.CAFECA_BORG_PROFILE === "dedicated-v1"
  : window.__CAFECA_DEPLOYMENT__?.chainId === PILOT_CHAIN;
const origin = typeof window === "undefined" ? process.env.PUBLIC_ORIGIN ?? "" : window.location.origin;
export const NETWORK: Network = dedicated ? {
  key: "cafeca-borg", chainId: PILOT_CHAIN, name: "CAFECA BORG", native: BORGCHAIN.native,
  rpc: origin + "/api/rpc", explorer: origin + "/chain",
} : { ...BORGCHAIN, ...(JSON.parse(process.env.NEXT_PUBLIC_CAFECA_NETWORK ?? "{}") as Partial<Network>) };

/** Info: (20261207 - Luphia) 執行環境：development（本機）、staging（預備）、production（正式），各自部署自己的合約 */
export type CafecaEnv = "development" | "staging" | "production";

declare global {
  interface Window {
    /** Info: (20261207 - Luphia) 由根 layout 在每次請求時注入（見 src/app/layout.tsx） */
    __CAFECA_DEPLOYMENT__?: Deployment;
  }
}

/**
 * Info: (20261220 - Luphia)
 * 部署位址（合約地址）**不進 git、也不在建置時寫進程式**，而是在執行時讀取，
 * 讓同一個映像可以部署到不同環境、各自使用自己的合約：
 * - 伺服器：啟動時由後台版本填入 CAFECA_DEPLOYMENT，沒有後台版本才沿用原環境設定或本機部署檔。
 * - 瀏覽器：根 layout 把伺服器的值注入為 window.__CAFECA_DEPLOYMENT__。
 * chainId 與網路不符時視為尚未部署。
 */
function loadDeployment(): Deployment {
  const empty = { chainId: NETWORK.chainId, deployed: false } as Deployment;
  let d: Partial<Deployment> | null = null;
  if (typeof window !== "undefined") d = window.__CAFECA_DEPLOYMENT__ ?? null;
  else {
    try {
      d = JSON.parse(process.env.CAFECA_DEPLOYMENT || "null");
    } catch {
      console.error("[CAFECA] CAFECA_DEPLOYMENT 不是合法的 JSON，視為尚未部署");
    }
  }
  if (!d) return empty;
  if (d.chainId !== NETWORK.chainId) {
    console.warn(`[CAFECA] 部署位址的 chainId（${d.chainId}）與網路 ${NETWORK.key}（${NETWORK.chainId}）不符，視為尚未部署`);
    return empty;
  }
  return publicDeployment({ ...empty, ...d } as Deployment);
}

let deploymentCache: Deployment | null = null;

// Info: (20261228 - Luphia) 開站初始化可能先讀到尚未部署的設定。只在 Node 啟動讀回已核准版本後重建快取，請求途中不切換版本。
export function initializeDeployment() {
  if (typeof window === "undefined") deploymentCache = loadDeployment();
}
/** Info: (20261207 - Luphia) 讀取時才載入（瀏覽器端要等 layout 注入的值） */
export const DEPLOYMENT: Deployment = new Proxy({} as Deployment, {
  get: (_t, k) => (deploymentCache ??= loadDeployment())[k as keyof Deployment],
  has: (_t, k) => k in (deploymentCache ??= loadDeployment()),
  ownKeys: () => Reflect.ownKeys((deploymentCache ??= loadDeployment())),
  getOwnPropertyDescriptor: (_t, k) => ({ enumerable: true, configurable: true, value: (deploymentCache ??= loadDeployment())[k as keyof Deployment] }),
});

/** Info: (20261220 - Luphia) 只將公開部署欄位交給根 layout 和後台。 */
export function deploymentSnapshot(): Deployment {
  return { ...(deploymentCache ??= loadDeployment()) };
}

/**
 * Info: (20261220 - Luphia)
 * 部署識別：鏈下保存的同步進度（金鑰目錄、恢復處理等）只對同一個部署有效。
 * 鏈重置或換驗證合約時，進度要作廢、從頭同步。只停用 factory3 不影響既有身分。
 */
export function deploymentTag(d: Pick<Deployment, "chainId" | "startBlock" | "genesisHash" | "keyring" | "keyring2"> = DEPLOYMENT): string {
  const base = [d.chainId, d.startBlock ?? 0, (d.genesisHash ?? "").toLowerCase(), (d.keyring ?? "").toLowerCase()].join(":");
  return d.keyring2 ? base + ":" + d.keyring2.toLowerCase() : base;
}

export const CHAIN_ID = NETWORK.chainId;

/** Info: (20261214 - Luphia) 原生幣代號（BorgChain：BOLT；networks.json 的 native.symbol） */
export const NATIVE_SYMBOL = NETWORK.native.symbol;

/** Info: (20260927 - Luphia) 瀏覽器一律經由 /api/rpc 代理（避免 CORS 與 mixed content），伺服器直連 RPC_URL */
export const cafecaChain = defineChain({
  id: CHAIN_ID,
  name: NETWORK.name,
  nativeCurrency: NETWORK.native,
  rpcUrls: { default: { http: [NETWORK.rpc] } },
  blockExplorers: { default: { name: `${NETWORK.name} Explorer`, url: NETWORK.explorer } },
});

/**
 * Deprecated: (20261207 - Luphia)
 * @deprecated 改用 cafecaChain；保留給尚未改名的程式
 */
export const boltchain = cafecaChain;

export const EXPLORER = NETWORK.explorer;


/** Info: (20260927 - Luphia) 金鑰類別、權限需求（對應 KeyringValidator 的 enum）：DAILY＝裝置金鑰（所有裝置同級），MASTER＝實體卡 */
export const KeyClass = { NONE: 0, DAILY: 1, MASTER: 2 } as const;
export const Req = { REJECT: 0, DAILY: 1, MASTER: 2 } as const;
export const Action = { ADD_DAILY: 0, REMOVE_KEY: 1, SET_LIMITS: 2, MODULE: 3 } as const;
export const ChannelType = { AGENT: 0, CARD: 1, MERCHANT: 2 } as const;

export const OP_KIND_LABEL: Record<number, string> = {
  0: "未知合約操作",
  1: "轉帳",
  2: "授權",
  3: "新增裝置金鑰",
  4: "綁定卡片",
  5: "移除金鑰",
  6: "排程變更",
  7: "執行排程",
  8: "取消排程",
  9: "調降額度",
  10: "調升額度",
  11: "建立支出通道",
  12: "放寬通道權限",
  13: "收緊通道權限",
  14: "核准 AI 請求",
  15: "模組變更",
  16: "聊天裝置",
  17: "取消恢復",
  18: "恢復：新增裝置",
  19: "啟用平臺備援金鑰",
};

/** Info: (20260929 - Luphia) v2 身分狀態（IdentityRegistry.Status） */
export const IdentityStatus = { NONE: 0, ACTIVE: 1, SUSPENDED: 2, REVOKED: 3 } as const;
export const SignerClass = { NONE: 0, PROTOTYPE: 1, PRODUCTION: 2 } as const;
/** Info: (20260929 - Luphia) 撤銷／暫停原因碼（與合約一致） */
export const IdentityReason = {
  USER_REQUEST: 1,
  EVIDENCE_INVALID: 2,
  ENTITY_DISSOLVED: 3,
  REPRESENTATIVE_CHANGED: 4,
  RECOVERED: 5,
  SIGNER_RETIRED: 6,
  OTHER: 255,
} as const;

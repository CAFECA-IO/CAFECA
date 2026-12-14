import { defineChain, type Address } from "viem";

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
  /** IdentityRegistry v2（規格 §16.2）；舊部署沒有時為 undefined，程式退回讀 v1 */
  identityRegistry?: Address;
  deviceDirectory: Address;
  /** 法人帳戶（規格 §16.4）；舊部署沒有時為 undefined（npm run deploy -- --entity 增量部署） */
  memberValidator?: Address;
  auditAnchor?: Address;
  /** 通用存證合約（資產 epoch、資料證明、稽核紀錄；見 server/anchor） */
  cafecaAnchor?: Address;
  /** Boltchain 時期身分的工廠與帳戶實作，在本鏈以相同地址重建（npm run legacy:replay；docs/identity-continuity-plan.md） */
  legacyFactory?: Address;
  legacyAccountImpl?: Address;
  multisig?: Address;
  /**
   * ERC-7739 世代（docs/erc7739-deploy.md；npm run deploy -- --erc7739 增量部署）：
   * 新身分由 factory3 建立（身分種類 v3），第一代身分可遷移到 keyring2。沒有時為 undefined，一切維持第一代。
   */
  keyring2?: Address;
  recovery2?: Address;
  factory3?: Address;
  erc7739Hasher?: Address;
  entityFactory?: Address;
  paymaster: Address;
  /** 額度計價代幣（KeyringValidator、工廠的預設額度）；新部署＝CTWD */
  twdc: Address;
  /** 管理者鑄造的法幣計價代幣（CafecaStable）；舊部署以 npm run deploy -- --tokens 增量加上 */
  ctwd?: Address;
  cusd?: Address;
  startBlock: number;
  /**
   * 部署時鏈的創世區塊雜湊（npm run deploy 自動寫入；舊部署沒有）。
   * 鏈重置後 chainId 不變、CREATE3 合約地址也相同，只有創世區塊不同：
   * 伺服器以此判斷鏈是否已重置（server/chain-guard.ts），鏈下的同步進度也以它區分部署（deploymentTag）。
   */
  genesisHash?: `0x${string}`;
};

/** 網路設定（deployments/networks.json，由 next.config.ts 依 CAFECA_NETWORK 選定，預設 borgchain） */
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
  native: { name: "nanite", symbol: "nanite", decimals: 18 },
};

export const NETWORK: Network = { ...BORGCHAIN, ...(JSON.parse(process.env.NEXT_PUBLIC_CAFECA_NETWORK ?? "{}") as Partial<Network>) };

/** 執行環境：development（本機）、staging（預備）、production（正式），各自部署自己的合約 */
export type CafecaEnv = "development" | "staging" | "production";

declare global {
  interface Window {
    /** 由根 layout 在每次請求時注入（見 src/app/layout.tsx） */
    __CAFECA_DEPLOYMENT__?: Deployment;
  }
}

/**
 * 部署位址（合約地址）**不進 git、也不在建置時寫進程式**，而是在執行時讀取，
 * 讓同一個映像可以部署到不同環境、各自使用自己的合約：
 * - 伺服器：環境變數 CAFECA_DEPLOYMENT（JSON）。Caloud 在 App 的 env 設定；
 *   本機 npm run dev／start 由 next.config.ts 從 deployments/<network>.<env>.json 載入（該檔不進 git）。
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
  return { ...empty, ...d } as Deployment;
}

let deploymentCache: Deployment | null = null;
/** 讀取時才載入（瀏覽器端要等 layout 注入的值） */
export const DEPLOYMENT: Deployment = new Proxy({} as Deployment, {
  get: (_t, k) => (deploymentCache ??= loadDeployment())[k as keyof Deployment],
  has: (_t, k) => k in (deploymentCache ??= loadDeployment()),
  ownKeys: () => Reflect.ownKeys((deploymentCache ??= loadDeployment())),
  getOwnPropertyDescriptor: (_t, k) => ({ enumerable: true, configurable: true, value: (deploymentCache ??= loadDeployment())[k as keyof Deployment] }),
});

/** 伺服器端：目前的部署位址（給根 layout 注入瀏覽器） */
/** 交給瀏覽器的部署資訊：不含代幣合約位址（App 不提供代幣功能，也不對外公布代幣地址） */
export function deploymentSnapshot(): Deployment {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { twdc, ctwd, cusd, ...rest } = (deploymentCache ??= loadDeployment());
  return rest as Deployment;
}

/**
 * 部署識別：鏈下保存的同步進度（金鑰目錄、恢復處理等）只對同一個部署有效。
 * 鏈重置（同 chainId、CREATE3 同地址）或重新部署時 startBlock／genesisHash 會不同，進度就要作廢、從頭同步。
 */
export function deploymentTag(d: Pick<Deployment, "chainId" | "startBlock" | "genesisHash" | "keyring"> = DEPLOYMENT): string {
  return [d.chainId, d.startBlock ?? 0, (d.genesisHash ?? "").toLowerCase(), (d.keyring ?? "").toLowerCase()].join(":");
}

export const CHAIN_ID = NETWORK.chainId;

/** 原生幣代號（BorgChain：nanite） */
export const NATIVE_SYMBOL = NETWORK.native.symbol;

/** 瀏覽器一律經由 /api/rpc 代理（避免 CORS 與 mixed content），伺服器直連 RPC_URL */
export const cafecaChain = defineChain({
  id: CHAIN_ID,
  name: NETWORK.name,
  nativeCurrency: NETWORK.native,
  rpcUrls: { default: { http: [NETWORK.rpc] } },
  blockExplorers: { default: { name: `${NETWORK.name} Explorer`, url: NETWORK.explorer } },
});

/** @deprecated 改用 cafecaChain；保留給尚未改名的程式 */
export const boltchain = cafecaChain;

export const EXPLORER = NETWORK.explorer;

export const TWDC_DECIMALS = 6;


/** 實體卡售價（測試網以 TWDC 支付給發卡方） */
export const CARD_PRICE_TWDC = "1200";
/** 代稱設定後即固定；每次變更的費用 */
export const HANDLE_CHANGE_PRICE_TWDC = "150";

/** 金鑰類別、權限需求（對應 KeyringValidator 的 enum）：DAILY＝裝置金鑰（所有裝置同級），MASTER＝實體卡 */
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

/** v2 身分狀態（IdentityRegistry.Status） */
export const IdentityStatus = { NONE: 0, ACTIVE: 1, SUSPENDED: 2, REVOKED: 3 } as const;
export const SignerClass = { NONE: 0, PROTOTYPE: 1, PRODUCTION: 2 } as const;
/** 撤銷／暫停原因碼（與合約一致） */
export const IdentityReason = {
  USER_REQUEST: 1,
  EVIDENCE_INVALID: 2,
  ENTITY_DISSOLVED: 3,
  REPRESENTATIVE_CHANGED: 4,
  RECOVERED: 5,
  SIGNER_RETIRED: 6,
  OTHER: 255,
} as const;

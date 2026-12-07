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
  multisig?: Address;
  entityFactory?: Address;
  paymaster: Address;
  twdc: Address;
  startBlock: number;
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

/**
 * 部署位址由 next.config.ts 在啟動時讀入（優先 deployments/<network>.local.json，
 * 沒有才用 git 追蹤的 deployments/<network>.json），避免每個人部署後改到共用檔案。
 */
export const DEPLOYMENT = JSON.parse(process.env.NEXT_PUBLIC_CAFECA_DEPLOYMENT ?? "{}") as Deployment;

export const CHAIN_ID = DEPLOYMENT.chainId ?? NETWORK.chainId;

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
  19: "啟用平台備援金鑰",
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

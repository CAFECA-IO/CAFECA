import type { Address, Hex } from "viem";

export const validatorIds = [1, 2, 3, 4] as const;
export type SeatId = typeof validatorIds[number];
export const rewardGas = 120_000n;
export const recipientGas = 120_000n;
export const relayGas = 5_000_000n;
export const permitPurpose = "caloud-borg-v1";

export type BorgBinding = {
  site: string; origin: string; chainId: number; genesis: Hex; factory: Address; validatorOwner: Address;
  deployer: Address; website: string; evidence: string;
};

export type BorgPermit = {
  v: 1; binding: BorgBinding; previous: string | null; issued: number; expires: number;
  agents: boolean; issuer: Address | null; payer: Address;
  seats: SeatId[]; recipients: Address[]; maxFeePerGasWei: string; maxDailyWei: string; maxTotalWei: string;
};

export type BorgCertificate = { body: BorgPermit; proofs: string[] };
export type FeeLimits = { maxFeePerGasWei: string; priorityWei: string; dailyWei: string };
export type SeatRule = { seat: SeatId; recipient: Address; automatic: boolean; minimumWei: string };
export type IncomeSettings = FeeLimits & { intervalMinutes: number; rules: SeatRule[] };
export type SeatStatus = { seat: SeatId; recipient: Address; active: boolean; stakeWei: string; pendingWei: string };
export type Payout = {
  seat: SeatId; block: number; tx: Hex; recipient: Address; amountWei: string; feeWei: string; payer: Address; at: number;
};

export type Payment = {
  kind: "claim" | "recipient" | "deploy" | "execute"; seat?: SeatId; recipient?: Address;
  tx: Hex; payer: Address; nonce: number; limitWei: string; at: number; status: "pending" | "confirmed" | "reverted" | "review";
  feeWei?: string; block?: number; amountWei?: string;
};
export type RecipientDraft = {
  chainId: number; genesis: Hex; seat: SeatId; previous: Address; recipient: Address; from: Address; to: Address;
  nonce: number; data: Hex; value: "0"; gas: string; maxFeePerGasWei: string; priorityWei: string;
};

export type PublicRequest = {
  v: 1; binding: BorgBinding; previous: string | null; custodians: string[];
  key: string | null; expires: number; nonce: string; payer: Address | null; issuer: Address | null;
};
export type BorgPackage = { permit: BorgCertificate; request: PublicRequest; encrypted: string | null };
export type IncomeTotals = { receivedWei: string; feeWei: string; count: number };
export type IncomeWindow = IncomeTotals & { days: number };
export type BorgChange =
  | { type: "install"; packet: BorgPackage }
  | { type: "settings"; settings: IncomeSettings }
  | { type: "enable"; relayPerDay: number; credentialsPerDay: number }
  | { type: "claim"; seat: SeatId; recipient: Address; nonce: number }
  | { type: "recipient"; draft: RecipientDraft; raw: Hex };
export type BorgSafety = {
  revision: string; agents: boolean; automatic: boolean; canRevoke: boolean;
  stableSeconds: number; ready: boolean;
};
export type AgentStats = {
  owners: number; pendingPairs: number; issued: number; active: number; paused: number; unlinked: number;
  relays24h: number; fees24hWei: string;
};
export type BorgDashboard = {
  binding: BorgBinding; height: number; hash: Hex; revision: string; seats: SeatStatus[];
  grant: BorgPermit | null; active: boolean; agents: boolean; disabled: boolean; status: string;
  automaticHeld: boolean; agentStats: AgentStats; limits: { relayPerDay: number; credentialsPerDay: number };
  settings: IncomeSettings | null; scanned: number; periods: IncomeWindow[]; totals: Record<number, IncomeTotals>; payouts: Payout[];
  payments: Payment[]; reservedWei: string; settledTodayWei: string; paidTodayWei: string; committedWei: string; balanceWei: string | null;
  baseWei: string | null; payerNonce: number | null; issue: string | null; checkedAt: number; agentEndpoint: string;
};

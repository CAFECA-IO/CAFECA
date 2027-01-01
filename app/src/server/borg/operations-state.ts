import "server-only";
import type { Address, Hex } from "viem";
import type { BorgCertificate, IncomeSettings, IncomeTotals, Payment, Payout } from "@/lib/borg-operations";

export type LedgerEntry = Payment & {
  permit: string; to: Address; dataHash: Hex; gas: string; maxFeePerGasWei: string; priorityWei: string;
};
export type IncomeIndex = {
  genesis: Hex; height: number; hash: Hex; totals: Record<number, IncomeTotals>; recent: Payout[];
  byDay: Record<number, IncomeTotals>;
};
export type BorgOperations = {
  certificate?: BorgCertificate; revoked?: boolean; settings?: IncomeSettings;
  keyPin?: string; entries: LedgerEntry[]; index?: IncomeIndex;
  issue?: string; lastTick?: number; lastSeat?: number; version?: number;
  autoHold?: boolean; seen?: Record<string, number>;
  pending?: { digest: string; id: string; key: string; staff: string; session: string; expires: number };
};

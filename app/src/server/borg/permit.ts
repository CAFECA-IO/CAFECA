import "server-only";
import { getAddress, isAddress, type Address } from "viem";
import {
  permitPurpose, recipientGas, rewardGas, validatorIds, type BorgBinding, type BorgPermit,
  type IncomeSettings, type SeatId,
} from "@/lib/borg-operations";
import { certified, digestPattern, exact, hashOf, requireCondition as check, withinWindow } from "../activation/trust";

export const day = 86_400_000;
export const canonicalAddress = (value: unknown): value is Address => typeof value === "string" &&
  isAddress(value) && BigInt(value) > 65535n && !/^0xb0170{30}/i.test(value) && getAddress(value) === value;
export const seatId = (id: unknown): id is SeatId => validatorIds.some(n => id === n);
export const wei = (n: unknown): n is string => typeof n === "string" && /^[1-9]\d{0,37}$/.test(n);
const distinct = (values: unknown[]) => new Set(values).size === values.length;

export function validatePermit(p: BorgPermit, binding: BorgBinding, previous: string | null, now = Date.now()) {
  exact(p, "v binding previous issued expires agents issuer payer seats recipients maxFeePerGasWei maxDailyWei maxTotalWei");
  check(p.v === 1 && hashOf(p.binding) === hashOf(binding) && p.previous === previous &&
    (previous === null || digestPattern.test(previous)) && withinWindow(p.issued, p.expires, 30 * day, now),
  "BORG_PERMIT_CHANGED", 403);
  check(typeof p.agents === "boolean" && (p.agents ? canonicalAddress(p.issuer) : p.issuer === null) &&
    canonicalAddress(p.payer) && distinct([p.payer, p.issuer, binding.factory, binding.validatorOwner, binding.deployer]),
  "BORG_SIGNER_INVALID");
  check(Array.isArray(p.seats) && p.seats.every(seatId) && distinct(p.seats) && (p.agents || p.seats.length > 0) &&
    Array.isArray(p.recipients) && p.recipients.length <= 16 && !!p.seats.length === !!p.recipients.length &&
    p.recipients.every(a => canonicalAddress(a) && a !== p.issuer && a !== p.payer && a !== binding.factory) &&
    distinct(p.recipients), "BORG_SEATS_INVALID");
  check(wei(p.maxFeePerGasWei) && wei(p.maxDailyWei) && wei(p.maxTotalWei) &&
    BigInt(p.maxFeePerGasWei) <= 1_000_000_000n && BigInt(p.maxDailyWei) >= BigInt(p.maxFeePerGasWei) * rewardGas &&
    BigInt(p.maxDailyWei) <= BigInt(p.maxTotalWei) && BigInt(p.maxTotalWei) <= 10n ** 18n, "BORG_FEE_LIMIT_INVALID");
  return p;
}

export function verifyPermit(input: unknown, custodians: readonly string[], binding: BorgBinding, previous: string | null) {
  return validatePermit(certified<BorgPermit>(permitPurpose, input, custodians), binding, previous);
}

// Info: (20270102 - Luphia) 網站只能調低站外簽定的上限。收款地址必須逐席核對鏈上狀態，不能由領獎者臨時指定。
export function validateIncome(value: IncomeSettings, p: BorgPermit) {
  exact(value, "rules intervalMinutes maxFeePerGasWei priorityWei dailyWei");
  check(wei(value.maxFeePerGasWei) && BigInt(value.maxFeePerGasWei) <= BigInt(p.maxFeePerGasWei) &&
    (value.priorityWei === "0" || wei(value.priorityWei)) && BigInt(value.priorityWei) <= BigInt(value.maxFeePerGasWei) &&
    wei(value.dailyWei) && BigInt(value.dailyWei) <= BigInt(p.maxDailyWei) &&
    BigInt(value.dailyWei) >= BigInt(value.maxFeePerGasWei) * recipientGas, "BORG_FEE_LIMIT_INVALID");
  check(Number.isSafeInteger(value.intervalMinutes) && value.intervalMinutes >= 1 && value.intervalMinutes <= 1440 &&
    Array.isArray(value.rules) && value.rules.length <= p.seats.length, "BORG_INTERVAL_INVALID");
  for (const row of value.rules) {
    exact(row, "seat recipient automatic minimumWei");
    check(p.seats.includes(row.seat) && p.recipients.includes(row.recipient) &&
      typeof row.automatic === "boolean" && wei(row.minimumWei) &&
      BigInt(row.minimumWei) > rewardGas * BigInt(value.maxFeePerGasWei), "BORG_RULE_INVALID");
  }
  check(distinct(value.rules.map(r => r.seat)), "BORG_DUPLICATE_SEAT");
  return value;
}

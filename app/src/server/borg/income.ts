import "server-only";
import type { AgentStats, BorgBinding, BorgDashboard, IncomeSettings, SeatStatus } from "@/lib/borg-operations";
import { projectReader } from "../activation/contract-chain";
import { PendingScan, verifyBorgSite } from "../activation/contracts";
import { hashOf, requireCondition as check } from "../activation/trust";
import { websiteOnly } from "../activation/website-policy";
import { frozen } from "../data-root";
import { HttpError } from "../session";
import { read, update, type Store } from "../store";
import { grantPin, requirePermit, revision } from "./authority";
import { dispatchReward } from "./dispatch";
import { availableNonce, publicPayment, reconcilePayments, spent, unsettled } from "./ledger";
import { day, validateIncome } from "./permit";
import { advanceIncome, incomeWindows, seatSnapshot } from "./revenue";
import type { IncomeIndex } from "./operations-state";
import type { FundingHead } from "../activation/funding";

// Info: (20270102 - Luphia) 未啟用時，跨多次唯讀查詢延續歷史，不在 GET 寫入資料卷。只保留本站一份，續讀前仍核對舊高度。
let observation: { key: string; index: IncomeIndex } | undefined;
export async function observeIncome(client: Parameters<typeof advanceIncome>[0], binding: BorgBinding, head: FundingHead,
  persisted?: IncomeIndex) {
  const key = hashOf(binding);
  const previous = observation?.key === key ? observation.index : undefined;
  const from = previous && previous.height > (persisted?.height ?? 0) ? previous : persisted;
  const index = await advanceIncome(client, binding, head, from);
  if (observation?.key !== key || observation.index.height < index.height) observation = { key, index };
  return index;
}

export function nextAutomatic(cfg: IncomeSettings, live: SeatStatus[], previous = 0) {
  const candidates = cfg.rules.filter(rule => {
    const row = live.find(r => r.seat === rule.seat);
    return rule.automatic && row?.active && row.recipient === rule.recipient &&
      BigInt(row.pendingWei) >= BigInt(rule.minimumWei);
  }).sort((a, b) => a.seat - b.seat);
  return candidates.find(r => r.seat > previous) ?? candidates[0];
}

// Info: (20270102 - Luphia) 管理頁只需要統計數量，不傳回會員地址、配對代號、訊息或實名資料。
export function agentStats(s: Store, now = Date.now()): AgentStats {
  const agents = Object.values(s.borgDrones ?? {});
  const relays = (s.borgOperations?.entries ?? []).filter(e => (e.kind === "deploy" || e.kind === "execute") &&
    e.at > now - day && !unsettled(e));
  return {
    owners: Object.values(s.borgOwners ?? {}).filter(o => o.deployedAt).length,
    pendingPairs: Object.values(s.borgPairs ?? {}).filter(p => p.status === "pending" && !p.silent && p.expiresAt > now).length,
    issued: agents.filter(d => d.status === "issued").length,
    active: agents.filter(d => d.status === "active").length,
    paused: agents.filter(d => d.status !== "unlinked" && d.messagingPaused).length,
    unlinked: agents.filter(d => d.status === "unlinked").length,
    relays24h: relays.length,
    fees24hWei: String(relays.reduce((a, e) => a + BigInt(e.feeWei!), 0n)),
  };
}

// Info: (20270102 - Luphia) 僅等候同一部署的背景索引，重讀時重新查核整份站台。此處不簽署、不送交易。
async function indexedSite(s: Store) {
  for (let i = 0; ; i++) {
    try {
      return { s, ...await verifyBorgSite(s) };
    } catch (error) {
      if (!(error instanceof PendingScan) || i === 6) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
      s = await read();
    }
  }
}

export async function incomeDashboard(): Promise<BorgDashboard> {
  const { s, binding, head } = await indexedSite(await read());
  const client = projectReader();
  const op = s.borgOperations;
  const [seats, index] = await Promise.all([seatSnapshot(client, binding, head),
    observeIncome(client, binding, head, op?.index)]);
  let active = false, status = "尚未授權";
  const grant = op?.certificate?.body ?? null;
  if (grant) {
    try {
      const p = requirePermit(s, "admin");
      validateIncome(op!.settings!, p);
      active = true;
      status = "授權有效";
    } catch {
      status = op?.revoked ? "已撤銷" : grant.expires <= Date.now() ? "授權到期" : "授權或金鑰已變更";
    }
  }
  const entries = op?.entries ?? [];
  const commitments = spent(entries, grantPin(s));
  const reserved = entries.filter(unsettled).reduce((sum, e) => sum + BigInt(e.limitWei), 0n);
  const base = (await client.getBlock({ blockNumber: BigInt(head.height) })).baseFeePerGas;
  const payerNonce = active && grant ?
    await availableNonce(client, grant.payer, BigInt(head.height)).catch(() => null) : null;
  const balance = active && grant ? await client.getBalance({ address: grant.payer, blockNumber: BigInt(head.height) }) : null;
  return { binding, height: head.height, hash: head.hash, revision: revision(s), seats,
    grant, active, agentStats: agentStats(s), agents: !!(active && grant?.agents && s.borgSettings?.enabled), status,
    automaticHeld: !!op?.autoHold || process.env.CAFECA_BACKGROUND_JOBS === "off",
    disabled: !active || !!op?.entries.some(unsettled), settings: active ? op!.settings! : null,
    limits: { relayPerDay: s.borgSettings?.relayPerDay ?? 20, credentialsPerDay: s.borgSettings?.credentialsPerDay ?? 5 },
    scanned: index.height, periods: incomeWindows(index), totals: index.totals, payouts: index.recent,
    baseWei: base == null ? null : String(base), reservedWei: String(reserved), settledTodayWei: String(commitments.daily - reserved),
    payments: (op?.entries ?? []).slice(-50).reverse().map(publicPayment), paidTodayWei: String(commitments.daily),
    committedWei: String(commitments.total), balanceWei: balance === null ? null : String(balance), payerNonce,
    issue: op?.issue ?? null, checkedAt: Date.now(), agentEndpoint: binding.origin + "/api/borg/registration" };
}

// Info: (20270102 - Luphia) 每輪先處理未決收據。索引落後、狀態不符或費率過高時不送交易。
export async function incomeTick() {
  if (!websiteOnly() || frozen() || process.env.CALOUD_ENV !== "production" || process.env.CAFECA_BACKGROUND_JOBS === "off") return;
  const before = await read(), old = before.borgOperations;
  if (!old?.certificate && !old?.entries.length) return;
  const { binding, head, s: checked } = await indexedSite(before);
  if (revision(before) !== revision(checked)) return;
  const client = projectReader();
  if (old.entries.some(unsettled)) await reconcilePayments(client, head, binding.chainId);
  const s = await read(), op = s.borgOperations!;
  if (op.entries.some(unsettled) || op.revoked || !op.certificate || op.certificate.body.expires <= Date.now()) return;
  const p = requirePermit(s, "admin");
  if (!p.seats.length) return;
  const settings = validateIncome(op.settings!, p);
  const index = await advanceIncome(client, binding, head, op.index);
  const expected = revision(s);
  const checkNow = await update(st => {
    const state = st.borgOperations;
    if (!state || revision(st) !== expected || hashOf([state.index]) !== hashOf([op.index])) return false;
    state.index = index;
    if (state.autoHold || index.height < head.height || state.entries.some(unsettled) ||
        !settings.rules.some(rule => rule.automatic) ||
        (state.lastTick ?? 0) + settings.intervalMinutes * 60000 > Date.now()) return false;
    state.lastTick = Date.now();
    return true;
  });
  if (!checkNow) return;
  const seats = await seatSnapshot(client, binding, head);
  const job = nextAutomatic(settings, seats, op.lastSeat);
  if (!job) {
    const mismatch = settings.rules.some(rule => rule.automatic &&
      !seats.some(row => row.seat === rule.seat && row.active && row.recipient === rule.recipient));
    return update(st => {
      if (revision(st) === expected) st.borgOperations!.issue = mismatch ? "BORG_RECIPIENT_NOT_READY" : undefined;
    });
  }
  const nonce = await availableNonce(client, p.payer, BigInt(head.height));
  await dispatchReward({ type: "claim", seat: job.seat, recipient: job.recipient, nonce }, expected, true);
  await update(st => {
    if (revision(st) !== expected || st.borgOperations!.autoHold) return;
    st.borgOperations!.lastSeat = job.seat;
    delete st.borgOperations!.issue;
  });
}

export async function monitorIncome() {
  try {
    await incomeTick();
  } catch (error) {
    if (frozen()) return;
    const issue = error instanceof HttpError && /^BORG_[A-Z_]+$/.test(error.message) ? error.message : "BORG_CHAIN_UNAVAILABLE";
    const s = await read();
    if (!s.borgOperations?.certificate || s.borgOperations.issue === issue || s.borgOperations.autoHold) return;
    await update(current => {
      check(current.borgOperations && revision(s) === revision(current), "BORG_PAYMENT_CHANGED", 409);
      current.borgOperations.issue = issue;
    });
  }
}

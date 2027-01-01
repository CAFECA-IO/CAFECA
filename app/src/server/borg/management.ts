import "server-only";
import { randomBytes } from "node:crypto";
import type { BorgChange } from "@/lib/borg-operations";
import { relayGas } from "@/lib/borg-operations";
import { verifyBorgSite } from "../activation/contracts";
import { projectReader } from "../activation/contract-chain";
import { currentApprover, type StaffIntent } from "../activation/intent";
import { exact, hashOf, requireCondition as check } from "../activation/trust";
import { writeAudit } from "../audit";
import { read, update, type Store } from "../store";
import { grantPin, requirePermit, revision } from "./authority";
import { authorizedSeat, checkRecipientSignature, dispatchReward, recipientDraft } from "./dispatch";
import { availableNonce, unsettled } from "./ledger";
import { canonicalAddress, seatId, validateIncome } from "./permit";
import { checkIssuer, installPackage, validatePackage } from "./provision";
import { seatSnapshot } from "./revenue";

export const operationsScope = "borg-operations";
const minute = 60_000;
const digest = (base: string, change: BorgChange) => hashOf([operationsScope, base, change]);

export async function validateChange(s: Store, change: BorgChange) {
  check(!s.borgOperations?.entries.some(unsettled), "BORG_PAYMENT_PENDING", 409);
  const { binding, head } = await verifyBorgSite(s);
  const client = projectReader();
  const height = BigInt(head.height);
  if (change.type === "install") {
    exact(change, "type packet");
    const { p } = validatePackage(s, change.packet);
    await checkIssuer(client, p, height);
    const code = await client.getCode({ address: p.payer, blockNumber: height });
    check(!code || code === "0x", "BORG_SIGNER_INVALID");
    if (p.seats.length) await seatSnapshot(client, binding, head);
    return;
  }
  const p = requirePermit(s, "admin");
  const cfg = validateIncome(s.borgOperations!.settings!, p);
  switch (change.type) {
    case "enable": {
      exact(change, "type relayPerDay credentialsPerDay");
      check(p.agents && Number.isInteger(change.relayPerDay) && change.relayPerDay >= 1 && change.relayPerDay <= 1000 &&
        Number.isInteger(change.credentialsPerDay) && change.credentialsPerDay >= 1 && change.credentialsPerDay <= 50,
      "BORG_AGENT_LIMIT_INVALID");
      await checkIssuer(client, p, height);
      const balance = await client.getBalance({ address: p.payer, blockNumber: height });
      check(balance > 0n && BigInt(cfg.dailyWei) >= BigInt(cfg.maxFeePerGasWei) * relayGas, "BORG_FEE_UNAVAILABLE", 409);
      break;
    }
    case "settings": {
      exact(change, "type settings");
      const proposed = validateIncome(change.settings, p);
      const live = await seatSnapshot(client, binding, head);
      for (const row of proposed.rules) {
        if (!row.automatic) continue;
        check(process.env.CAFECA_BACKGROUND_JOBS !== "off" && live.some(seat => seat.active && seat.seat === row.seat &&
          seat.recipient === row.recipient), "BORG_RECIPIENT_NOT_READY", 409);
      }
      break;
    }
    case "claim": {
      exact(change, "type seat recipient nonce");
      check(seatId(change.seat) && canonicalAddress(change.recipient), "BORG_RULE_INVALID");
      const { rule } = authorizedSeat(cfg, await seatSnapshot(client, binding, head), change.seat, true);
      check(rule.recipient === change.recipient && change.nonce === await availableNonce(client, p.payer, height),
        "BORG_PAYMENT_CHANGED", 409);
      break;
    }
    case "recipient": {
      exact(change, "type draft raw");
      check(seatId(change.draft.seat) && hashOf(change.draft) === hashOf(await recipientDraft(s, change.draft.seat, client)),
        "BORG_RECIPIENT_CHANGED", 409);
      await checkRecipientSignature(change.draft, change.raw);
      break;
    }
    default: check(false, "BORG_ACTION_INVALID");
  }
}

export function recordProposal(s: Store, base: string, change: BorgChange, staff: string, session: string, key: string) {
  const op = s.borgOperations ??= { entries: [] };
  check(base === revision(s), "BORG_PAYMENT_CHANGED", 409);
  const id = randomBytes(16).toString("hex"), expires = Date.now() + 5 * minute;
  op.pending = { digest: digest(base, change), id, expires, key: hashOf(key), staff, session: hashOf(session) };
  return { proposal: id, digest: op.pending.digest, expires };
}

export function takeProposal(s: Store, base: string, change: BorgChange, id: unknown, staff: string, session: string, key: string) {
  const pending = s.borgOperations?.pending;
  check(pending && pending.id === id && pending.expires > Date.now() && pending.staff === staff &&
    pending.session === hashOf(session) && pending.key !== hashOf(key) && pending.digest === digest(base, change) &&
    base === revision(s), "BORG_SECOND_KEY_REQUIRED", 403);
  delete s.borgOperations!.pending;
}

export async function manageBorg(intent: StaffIntent, payload: Record<string, unknown>) {
  const { action, base, proposal } = payload;
  check(typeof base === "string" && base === revision(await read()), "BORG_PAYMENT_CHANGED", 409);
  if (action === "pause" || action === "revoke" || action === "disable") {
    exact(payload, "action base");
    await update(async s => {
      await currentApprover(s, intent, operationsScope, payload);
      const op = s.borgOperations;
      check(revision(s) === base && op?.certificate, "BORG_PAYMENT_CHANGED", 409);
      if (action !== "disable") {
        op.autoHold = true;
        if (op.settings) for (const row of op.settings.rules) row.automatic = false;
      }
      if (action !== "pause" && s.borgSettings) s.borgSettings.enabled = false;
      if (action === "revoke") op.revoked = true;
      delete op.pending;
      op.version = (op.version ?? 0) + 1;
    });
    await writeAudit({ who: intent.staff.id, action: "borg.ops." + action, base });
    return { ok: true };
  }
  exact(payload, "action base proposal change");
  check((action === "propose" && proposal === null) || (action === "confirm" && typeof proposal === "string"),
    "BORG_ACTION_INVALID");
  const change = payload.change as BorgChange;
  check(change && typeof change === "object" && !Array.isArray(change) && JSON.stringify(change).length < 24_576,
    "BORG_ACTION_INVALID");
  await validateChange(await read(), change);
  const result = await update(async s => {
    const actor = await currentApprover(s, intent, operationsScope, payload);
    check(revision(s) === base && !s.borgOperations?.entries.some(unsettled), "BORG_PAYMENT_CHANGED", 409);
    const identity = [actor.id, intent.session, intent.proof.credentialId] as const;
    if (action === "propose") return recordProposal(s, base, change, ...identity);
    takeProposal(s, base, change, proposal, ...identity);
    if (change.type === "install") {
      await installPackage(s, change.packet, actor.id);
    } else {
      const permit = requirePermit(s, change.type === "enable" ? "agents" : "admin");
      const op = s.borgOperations!;
      if (change.type === "settings") {
        op.settings = validateIncome(change.settings, permit);
        op.autoHold = false;
        delete op.issue;
        delete op.lastTick;
      } else if (change.type === "enable") {
        const { relayPerDay, credentialsPerDay } = change;
        Object.assign(s.borgSettings!, { enabled: true, relayPerDay, credentialsPerDay, updatedAt: Date.now(), updatedBy: actor.id });
      }
    }
    const state = s.borgOperations!;
    state.version = (state.version ?? 0) + 1;
    return { digest: digest(base, change), revision: revision(s), permit: grantPin(s) };
  });
  await writeAudit({ who: intent.staff.id, action: "borg.ops." + action, type: change.type, digest: result.digest });
  if ("proposal" in result) return result;
  if (change.type === "claim" || change.type === "recipient") {
    const tx = await dispatchReward(change, result.revision);
    return { ...result, tx };
  }
  return result;
}

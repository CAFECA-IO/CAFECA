import "server-only";
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Hex, PublicClient } from "viem";
import { signedRelease } from "./approval";
import { planPin } from "./pilot";
import { hexDigest } from "./contracts";
import { dispatchDeadline, preflight, verifiedOrder, type WorkOrder } from "./deployment";
import { finalizedStep, verifyRaw, type Compiled } from "./transactions";
import { awaitIssued, deploymentCertificate, executionPlan } from "./web-mandate";
import { exact, hashOf, requireCondition, webDeployment, withinWindow } from "./trust";

type Dispatch = { order: string; anchor: string; release: string; issued: number; expires: number; hashes: Hex[] };

// Info: (20261225 - Luphia) 檔案只存步驟與雜湊，派送前先落盤。即使網路回應遺失，任何重跑也必須先釐清該筆交易。
function claim(dir: string, key: string, digest: string, hash: Hex) {
  const file = join(dir, key + ".json");
  const row = JSON.stringify({ digest, hash });
  if (lstatSync(file, { throwIfNoEntry: false })) {
    requireCondition(readFileSync(file, "utf8") === row, "RECOVER_PREVIOUS_TRANSACTION");
    return false;
  }
  writeFileSync(file, row, { flag: "wx", mode: 0o600, flush: true });
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return true;
}

export async function dispatchProof(payload: unknown, anchor: string) {
  exact(payload, "order authorization signed");
  const order = payload.order as WorkOrder;
  const r = signedRelease(anchor);
  const { b, built, d } = verifiedOrder(order, r);
  const auth = deploymentCertificate<Dispatch>("dispatch", payload.authorization, r);
  exact(auth, "order anchor release issued expires hashes");
  if (webDeployment()) await awaitIssued(auth.issued);
  const raw = payload.signed;
  requireCondition(d.approved <= auth.issued && auth.order === hashOf(order) && auth.release === d.release && auth.anchor === anchor &&
    withinWindow(auth.issued, auth.expires, 300_000) && auth.expires <= dispatchDeadline(order, r) &&
    Array.isArray(raw) && Array.isArray(auth.hashes) && auth.hashes.length === raw.length &&
    raw.length + b.completed.length === built.steps.length, "DISPATCH_UNVERIFIED");
  const steps = [];
  for (const [i, transaction] of raw.entries()) {
    const hash = await verifyRaw(built, b.completed.length + i, b.chainId, transaction);
    requireCondition(hexDigest(auth.hashes[i]) && auth.hashes[i] === hash, "SIGNED_ORDER_CHANGED");
    steps.push({ raw: transaction as Hex, hash });
  }
  const scope = executionPlan(r);
  return { built, b, steps, expires: auth.expires, pin: scope && planPin(scope) };
}

export type Delivery = { raw: Hex; hash: Hex };

export async function deliver(client: PublicClient, built: Compiled, chainId: number, prefix: Hex[], steps: Delivery[],
  dir: string, expires: number, ready: () => Promise<number>, submit: boolean, pin?: string, onReceipt?: (done: readonly Hex[]) => void, beforeSend?: () => void) {
  const stat = lstatSync(dir);
  requireCondition(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0, "LEDGER_PRIVATE_REQUIRED");
  // Info: (20261226 - Luphia) 使用站台專屬的持久日誌保留兩張計畫的共同摘要，換版、逾時或重啟不重設預算。
  if (pin) {
    const name = join(dir, "pilot-plan.json");
    if (lstatSync(name, { throwIfNoEntry: false })) {
      requireCondition(readFileSync(name, "utf8") === JSON.stringify({ pin }), "PILOT_PLAN_LOCKED");
    } else if (submit) {
      requireCondition(Date.now() < expires, "DISPATCH_EXPIRED");
      writeFileSync(name, JSON.stringify({ pin }), { flag: "wx", mode: 0o600, flush: true });
      const fd = openSync(dir, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
  }
  const done = prefix.slice();
  const height = await ready();
  if (!submit) {
    await preflight(client, built, done, height, chainId);
    return { sent: 0, checked: steps.length };
  }
  let sent = 0;
  for (const { raw, hash } of steps) {
    const i = done.length;
    const step = built.steps[i];
    const key = hashOf([chainId, built.plan.roles.deployer.toLowerCase(), step.nonce]);
    requireCondition(await verifyRaw(built, i, chainId, raw) === hash, "SIGNED_ORDER_CHANGED");
    const exists = lstatSync(join(dir, key + ".json"), { throwIfNoEntry: false });
    if (!exists) {
      await preflight(client, built, done, await ready(), chainId);
      requireCondition(Date.now() < expires, "DISPATCH_EXPIRED");
      beforeSend?.();
      requireCondition(claim(dir, key, built.digest, hash), "RECOVER_PREVIOUS_TRANSACTION");
      requireCondition(Date.now() < expires, "RECOVER_PREVIOUS_TRANSACTION");
      beforeSend?.();
      const result = await client.sendRawTransaction({ serializedTransaction: raw });
      requireCondition(result === hash, "RECONCILE_BROADCAST");
      sent++;
    } else {
      claim(dir, key, built.digest, hash);
    }
    // Info: (20261225 - Luphia) 未知結果不重送。若中斷後已有收據，僅核對此筆；必須為剩餘交易另行核准。
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 30_000, pollingInterval: 700, retryCount: 0 });
    let height = await ready();
    for (let attempt = 0; attempt < 10 && receipt.blockNumber > BigInt(height); attempt++) {
      await delay(1000);
      height = await ready();
    }
    await finalizedStep(client, built, i, hash, chainId, height);
    done.push(hash);
    onReceipt?.(done);
    if (exists && done.length < built.steps.length) throw new Error("REAPPROVE_REMAINDER");
  }
  return { sent, receipts: done, applied: false };
}

import "server-only";
import { deploymentIssues, deploymentPhases, heartbeatLifetime, type Progress } from "@/lib/deployment-progress";
import type { Release } from "./approval";
import { digestPattern, exact, hashOf, requireCondition } from "./trust";
import { inbox, readEntry, writeEntry } from "./web-files";
import { mandate, type Batch, type WebMandate } from "./web-mandate";

type Frame = Progress & { scope: string };
const file = "status.json";
export type Report = Pick<Progress, "kind" | "phase" | "confirmed"> & Partial<Pick<Progress, "digest" | "issue">>;
export const total = (kind: Batch) => kind === "wallet" ? 29 : 1;
export function report(m: WebMandate, input: Report) {
  const row: Frame = { scope: hashOf(m), at: Date.now(), kind: input.kind, phase: input.phase,
    issue: input.issue ?? "none", confirmed: input.confirmed, total: total(input.kind), digest: input.digest ?? null };
  writeEntry(inbox(), file, row);
}

export function stopped(kind: Batch, issue: Progress["issue"], confirmed = 0): Progress {
  return { kind, phase: "stopped", issue, confirmed, total: total(kind), at: Date.now(), digest: null };
}

// Info: (20261228 - Luphia) 心跳只供進度與停止條件使用，不能代替鏈上收據或兩次 Passkey。過期不再提供核准按鈕。
export function progress(m: WebMandate, fallback: Batch, now = Date.now()): Progress {
  const v = readEntry<Frame>(inbox(), file);
  if (!v) return { ...stopped(fallback, "station"), phase: "offline" };
  exact(v, "scope at kind phase issue confirmed total digest");
  const { scope, at, kind, phase, issue, confirmed, total: size, digest } = v;
  requireCondition(scope === hashOf(m) && (kind === "wallet" || kind === "owner") && deploymentPhases.includes(phase) &&
    deploymentIssues.includes(issue) && Number.isSafeInteger(at) && at <= now + 2000 && size === total(kind) &&
    Number.isSafeInteger(confirmed) && confirmed >= 0 && confirmed <= size &&
    (digest === null || (typeof digest === "string" && digestPattern.test(digest))), "WEB_PROGRESS");
  if (now - at >= heartbeatLifetime) return { ...stopped(kind, "station", confirmed), phase: "offline", at };
  return { at, kind, phase, issue, confirmed, total: size, digest };
}

export function requireDeliveryReady(r: Release, topic: string, candidate: unknown) {
  const m = mandate(r);
  const p = progress(m, "wallet");
  requireCondition(p.issue === "none" && p.digest === hashOf(candidate) &&
    (topic === "deploy" ? (p.phase === "review" || p.phase === "resume") :
      p.phase === "import" && (p.kind === "owner" ? topic === "borg" : topic === "import")), "WEB_NOT_READY", 409);
  return m;
}

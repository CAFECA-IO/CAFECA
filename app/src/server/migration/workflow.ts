import "server-only";
import { join } from "node:path";
import { deploymentSnapshot } from "@/lib/config";
import { BORG_NODE, inspectNode } from "../borg-node";
import { checkContracts } from "../contract-checks";
import { atomic, change, commit, controlFor, directory, regular, replay, requirePhase, type Change } from "./control";
import { keyRecipient, receiveKeys, sendKeys, type Material } from "./continuity";
import { history, requireHistory, rpc } from "./history";
import { contractFile, inspect } from "./inventory";
import {
  check,
  issue,
  origin,
  pairTag,
  paths,
  sha,
  ticket,
  type Control,
  type Kind,
  type Pair,
  type Paths,
  type Report,
  type TargetCheck,
} from "./model";
import { diskSpace, encryptedLimit, manifestSize, pack, readPart, restore } from "./package";
import { checkReferences, cleanTarget, configTag, keyProof, productionGate, storedKeyProof } from "./readiness";
import { message, peer, type Envelope } from "./transport";
import { requireFinalTransfer } from "./identity-rotation";

export type Schedule = (task: () => Promise<void>) => void;
const reportAge = 6 * 60 * 60 * 1000;
export const current = controlFor;
export const reload = () => {
  process.send?.("cafeca:reload-contracts");
};

async function preflight(p: Pair, dir: Paths, final = false) {
  check(!p.rehearsalOnly || !final, "REHEARSAL_ONLY", 403);
  if (final) requireFinalTransfer();
  const inv = inspect(dir.original, Date.now(), deploymentSnapshot(), false, p);
  checkReferences(inv.store, inv.deployment);
  directory(dir.control);
  check(diskSpace(dir.control) >= inv.summary.bytes * 1.5, "SPACE_INSUFFICIENT");
  const local = await keyProof(p);
  const storeKeys = await storedKeyProof(p, inv.store);
  const probe = message(
    await peer(
      p,
      "probe",
      JSON.stringify({
        deployment: inv.deployment,
        bytes: inv.summary.bytes,
        final,
        credentials: await sendKeys(p, "probe", !!inv.summary.sourceOnlyBorgKeys),
      }),
    ),
  );
  check(probe.binding === pairTag(p) && probe.keys === local.keys && probe.session !== local.session, "KEY_MISMATCH");
  check(!inv.summary.sourceOnlyOperators || probe.operatorReferences === true, "OPERATOR_TARGET_UPDATE");
  check(!inv.summary.sourceOnlyBorgKeys || probe.borgReferences === true, "BORG_TARGET_UPDATE");
  const target = probe.check as TargetCheck;
  check(
    target &&
      Number.isSafeInteger(target.height) &&
      target.height >= 100801 &&
      target.codes === inv.summary.contracts &&
      Number.isSafeInteger(target.available) &&
      target.available >= inv.summary.bytes &&
      (!final || target.ready === true),
    "PREFLIGHT_CHANGED",
  );
  const version = regular(join(dir.original, contractFile)) ? sha(inv.settings) : configTag(inv.deployment);
  const binding = sha(
    JSON.stringify([version, local.keys, storeKeys, local.session, probe.binding, probe.session, probe.codes]),
  );
  return { binding, target, storeKeys };
}

function failure(p: Pair, current: Control, e: unknown, dir: Paths) {
  try {
    commit(
      p,
      change("failed", "worker", current.revision),
      (s) => {
        s.error = issue(e);
      },
      dir,
    );
  } catch {
    // Info: (20261221 - Luphia) 作業已取消或被更新的 revision 接手，舊工作不可覆寫新結果。
  }
}

async function dispatch(p: Pair, s: Control) {
  check(s.report, "REPORT_MISSING");
  const { kind, digest } = s.report;
  check(!p.rehearsalOnly || kind === "rehearsal", "REHEARSAL_ONLY", 403);
  const credentials = await sendKeys(p, "receive", !!s.report.summary.sourceOnlyBorgKeys);
  return peer(p, "receive", JSON.stringify({ kind, digest, credentials }), s.revision);
}

async function runExport(p: Pair, state: Control, dir: Paths, kind: Kind) {
  let active = state;
  try {
    const proof = await keyProof(p);
    const { digest, bundle } = await pack(
      dir,
      p,
      kind,
      state.revision,
      proof.keys,
      proof.session,
      deploymentSnapshot(),
      Date.now(),
      () => current(p, dir).revision === state.revision,
      state.preflightStoreKeys,
    );
    active = commit(
      p,
      change("exported", "worker", state.revision),
      (s) => {
        requirePhase(s, kind === "final" ? "FROZEN" : "EXPORTING");
        s.report = { kind, digest, summary: bundle.summary, at: bundle.at };
        s.phase = kind === "final" ? "TRANSFERRING" : "REHEARSING";
        delete s.error;
      },
      dir,
    );
    await dispatch(p, active);
  } catch (e) {
    failure(p, active, e, dir);
  }
}

export async function sourceAction(p: Pair, c: Change, schedule: Schedule, reason: string, dir = paths()) {
  check(p.side === "source", "WRONG_ENVIRONMENT", 403);
  check(!p.rehearsalOnly || c.action !== "freeze", "REHEARSAL_ONLY", 403);
  const old = current(p, dir);
  if (replay(old, c)) return old;
  check(old.revision === c.revision, "STALE_REVISION", 409);
  const op = c.action;
  if (op === "retry" && ["FROZEN", "TRANSFERRING"].includes(old.phase)) requireFinalTransfer();
  check(["preflight", "rehearse", "freeze", "cancel", "retry"].includes(op), "INVALID_ACTION", 400);
  if (op === "retry") check(old.error || Date.now() - old.updated >= 300_000, "IN_PROGRESS", 409);
  // Info: (20261221 - Luphia) 重啟後重送舊快照也會重新送驗服務金鑰。先排除配置衝突及原站保管金鑰的重複使用。
  if (
    op === "retry" &&
    old.phase === "REHEARSING" &&
    (old.report?.summary.sourceOnlyBorgKeys || old.report?.summary.sourceOnlyOperators)
  ) {
    const inv = inspect(dir.original, Date.now(), deploymentSnapshot(), false, p);
    check(old.preflightStoreKeys === (await storedKeyProof(p, inv.store)), "PREFLIGHT_CHANGED", 409);
  }
  let verified: Awaited<ReturnType<typeof preflight>> | undefined;
  if (op === "preflight" || op === "rehearse" || op === "freeze") {
    requirePhase(old, "PREFLIGHT", "PREPARED");
    if (op === "freeze") {
      requirePhase(old, "PREPARED");
      check(old.preparedAt && Date.now() - old.preparedAt <= reportAge && old.rehearsal?.chain, "REHEARSAL_EXPIRED");
    }
    verified = await preflight(p, dir, op === "freeze");
    check(op === "preflight" || verified.binding === old.preflight, "PREFLIGHT_CHANGED", 409);
  }
  const next = commit(
    p,
    c,
    (s) => {
      delete s.error;
      s.reason = reason;
      if (verified) s.targetCheck = verified.target;
      if (op === "cancel") {
        requirePhase(s, "PREFLIGHT", "PREPARED", "EXPORTING", "REHEARSING");
        s.phase = "ABORTED";
      } else if (op === "preflight") {
        s.phase = "PREFLIGHT";
        s.preflight = verified!.binding;
        s.preflightStoreKeys = verified!.storeKeys;
        delete s.rehearsal;
        delete s.report;
        delete s.preparedAt;
      } else if (op === "freeze") {
        s.phase = "FREEZING";
        s.boot = process.env.CAFECA_PROCESS_ID;
        delete s.report;
      } else if (op === "rehearse") {
        s.phase = "EXPORTING";
        s.started = Date.now();
        delete s.report;
      } else requirePhase(s, "EXPORTING", "REHEARSING", "TRANSFERRING", "FROZEN");
    },
    dir,
  );
  if (next.phase === "FREEZING") schedule(async () => reload());
  if (next.phase === "EXPORTING" || next.phase === "FROZEN")
    schedule(() => runExport(p, next, dir, next.phase === "EXPORTING" ? "rehearsal" : "final"));
  if (next.phase === "TRANSFERRING" || next.phase === "REHEARSING")
    schedule(async () => {
      try {
        await dispatch(p, next);
      } catch (e) {
        failure(p, next, e, dir);
      }
    });
  return next;
}

export async function sealSource(p: Pair, c: Change, schedule: Schedule, dir = paths()) {
  check(!p.rehearsalOnly, "REHEARSAL_ONLY", 403);
  check(p.side === "source", "WRONG_ENVIRONMENT", 403);
  const old = current(p, dir);
  requirePhase(old, "FREEZING");
  check(old.preflight && old.preflight === (await preflight(p, dir, true)).binding, "PREFLIGHT_CHANGED", 409);
  const s = commit(
    p,
    c,
    (v) => {
      requirePhase(v, "FREEZING");
      check(process.env.CAFECA_PROCESS_ID && v.boot !== process.env.CAFECA_PROCESS_ID, "RESTART_REQUIRED", 409);
      check(v.rehearsal?.chain && v.preparedAt && Date.now() - v.preparedAt <= reportAge, "REHEARSAL_EXPIRED");
      v.sealedAt = Date.now();
      v.phase = "FROZEN";
      v.epoch++;
    },
    dir,
  );
  schedule(() => runExport(p, s, dir, "final"));
  return s;
}

async function receive(p: Pair, s: Control, dir: Paths, material?: Material) {
  let active = s;
  try {
    const expected = s.incoming!;
    cleanTarget(dir, p);
    const proof = await keyProof(p, material);
    const copy = await restore(
      dir,
      p,
      expected.kind,
      expected.digest,
      (type, id) =>
        peer(
          p,
          type,
          id,
          expected.revision,
          type === "manifest" ? encryptedLimit(manifestSize) : encryptedLimit(512 * 1024),
        ),
      proof.keys,
      proof.session,
      () => current(p, dir).revision === s.revision,
    );
    check(copy.bundle.revision < expected.revision, "STALE_REVISION");
    active = commit(
      p,
      change("restored", "worker", s.revision),
      (v) => {
        v.phase = "VERIFYING";
      },
      dir,
    );
    const { report: chain } = await history(
      copy.deployment,
      await inspectNode(),
      rpc(BORG_NODE.rpc),
      copy.dir,
      rpc(origin + "/api/rpc"),
    );
    checkReferences(copy.store, copy.deployment, chain.height, material);
    cleanTarget(dir, p);
    const report: Report = {
      kind: expected.kind,
      digest: expected.digest,
      summary: copy.bundle.summary,
      at: Date.now(),
      chain,
    };
    check(current(p, dir).revision === active.revision, "STALE_REVISION", 409);
    atomic(join(copy.dir, ".verified"), report.digest);
    active = commit(
      p,
      change("verified", "worker", active.revision),
      (v) => {
        v.phase = expected.kind === "final" ? "VERIFIED" : "PREPARED";
        v.report = report;
        delete v.error;
        if (expected.kind === "rehearsal") {
          v.rehearsal = report;
          v.preparedAt = Date.now();
        }
      },
      dir,
    );
    await peer(p, "receipt", JSON.stringify(report), expected.revision);
  } catch (e) {
    failure(p, active, e, dir);
    await peer(p, "failure", issue(e), s.incoming!.revision).catch(() => undefined);
  }
}

export async function peerAction(p: Pair, req: Envelope, schedule: Schedule, dir = paths()): Promise<string> {
  const s = current(p, dir);
  const c = { ...change(req.action, "peer", req.revision, req.request, req.payload), revision: s.revision };
  if (replay(s, c)) return p.side === "target" ? "accepted" : "ok";
  if (p.side === "target") {
    if (req.action === "key-recipient") {
      requirePhase(s, "PREFLIGHT", "PREPARED", "TRANSFERRING", "VERIFYING");
      cleanTarget(dir, p);
      return JSON.stringify(await keyRecipient(p, req.payload));
    }
    if (req.action === "probe") {
      requirePhase(s, "PREFLIGHT", "PREPARED");
      cleanTarget(dir, p);
      const height = requireHistory(await inspectNode(), 235);
      const { deployment, bytes, final, credentials } = message(req.payload);
      check(!p.rehearsalOnly || final === false, "REHEARSAL_ONLY", 403);
      let ready = false;
      try {
        productionGate();
        requireFinalTransfer();
        ready = !p.rehearsalOnly;
      } catch (e) {
        if (final === true) throw e;
      }
      check(Number.isSafeInteger(bytes) && Number(bytes) >= 0, "INVALID_REQUEST");
      directory(dir.control);
      directory(dir.candidate);
      const available = Math.floor(Math.min(diskSpace(dir.control) / 1.5, diskSpace(dir.candidate) / 1.2));
      check(available >= Number(bytes), "SPACE_INSUFFICIENT");
      const { parseDeployment } = await import("@/lib/deployment");
      const d = parseDeployment(deployment, 28222);
      const checked = await checkContracts(d);
      const evidence: TargetCheck = {
        at: Date.now(),
        height,
        ready,
        available,
        codes: checked.codes.length,
        links: checked.links,
      };
      const material = await receiveKeys(p, "probe", credentials);
      return JSON.stringify({
        ...(await keyProof(p, material)),
        codes: checked.codes,
        binding: pairTag(p),
        operatorReferences: p.rehearsalOnly,
        borgReferences: p.rehearsalOnly,
        check: evidence,
      });
    }
    check(req.action === "receive", "INVALID_ACTION", 403);
    const { kind, digest, credentials } = message(req.payload);
    check(!p.rehearsalOnly || kind === "rehearsal", "REHEARSAL_ONLY", 403);
    check(
      (kind === "rehearsal" || kind === "final") && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest),
      "INVALID_MESSAGE",
    );
    requirePhase(s, "PREFLIGHT", "PREPARED", "TRANSFERRING", "VERIFYING", "VERIFIED");
    if (s.incoming && s.incoming.revision >= req.revision) {
      check(s.incoming.digest === digest && s.incoming.revision === req.revision, "STALE_REVISION", 409);
      return "accepted";
    }
    if (s.incoming?.kind === "final") check(kind === "final" && digest === s.incoming.digest, "PACKAGE_CONFLICT", 409);
    // Info: (20261221 - Luphia) 只有回執遺失時，重送已完成的同一份報告，不能再度替換已掛載的候選資料。
    const prior = s.report;
    if (prior && prior.digest === digest && prior.kind === kind && (s.phase === "PREPARED" || s.phase === "VERIFIED")) {
      schedule(async () => {
        await peer(p, "receipt", JSON.stringify(prior), req.revision).catch(() => undefined);
      });
      return "accepted";
    }
    if (kind === "final") {
      requireFinalTransfer();
      productionGate();
      check(s.rehearsal?.chain && s.preparedAt && Date.now() - s.preparedAt <= reportAge, "REHEARSAL_REQUIRED");
    }
    cleanTarget(dir, p);
    const material = await receiveKeys(p, "receive", credentials);
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "TRANSFERRING";
        v.incoming = { kind, digest, revision: req.revision };
        v.attempt = ticket();
        v.started = Date.now();
        delete v.error;
      },
      dir,
    );
    schedule(() => receive(p, next, dir, material));
    return "accepted";
  }
  requirePhase(s, "REHEARSING", "TRANSFERRING");
  check(req.revision === s.revision && s.report, "STALE_REVISION", 409);
  if (req.action === "manifest" || req.action === "chunk") {
    if (req.action === "manifest") check(req.payload === s.report.digest, "INVALID_DIGEST", 403);
    return readPart(dir, p, req.action, req.payload);
  }
  if (req.action === "failure") {
    commit(
      p,
      c,
      (v) => {
        v.error = /^[A-Z_]{2,60}$/.test(req.payload) ? req.payload : "PEER_UNAVAILABLE";
      },
      dir,
    );
    return "ok";
  }
  check(req.action === "receipt", "INVALID_ACTION", 403);
  const r = message(req.payload) as unknown as Report;
  check(
    Number.isSafeInteger(r.at) &&
      r.at >= s.report.at - 60_000 &&
      r.at <= Date.now() + 60_000 &&
      r.digest === s.report.digest &&
      r.kind === s.report.kind &&
      r.chain?.historyBase === 0 &&
      r.chain.height >= 100801 &&
      r.chain.startBlock === 235 &&
      r.chain.events >= 2 &&
      r.chain.codes === s.report.summary.contracts &&
      /^0x[0-9a-f]{64}$/.test(r.chain.hash) &&
      /^[0-9a-f]{64}$/.test(r.chain.digest) &&
      sha(JSON.stringify(r.summary)) === sha(JSON.stringify(s.report.summary)),
    "RECEIPT_MISMATCH",
  );
  commit(
    p,
    c,
    (v) => {
      v.report = r;
      delete v.error;
      if (r.kind === "rehearsal") {
        v.phase = "PREPARED";
        v.preparedAt = Date.now();
        v.rehearsal = r;
      } else v.phase = "VERIFIED";
    },
    dir,
  );
  return "ok";
}

import "server-only";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { BORG_NODE, inspectNode } from "../borg-node";
import { writeAudit } from "../audit";
import { candidate, change, commit, ensureVolume, regular, replay, requirePhase } from "./control";
import { inspect } from "./inventory";
import { history, requireHistory, rpc } from "./history";
import { manifest, readPart } from "./package";
import { checkReferences, cleanTarget, diagnoseTarget, keyProof, productionGate, storedKeyProof } from "./readiness";
import { requireFinalTransfer } from "./identity-rotation";
import { check, issue, paths, type Control, type Pair, type Paths } from "./model";
import { message, seal, unseal, type Envelope } from "./transport";
import { current, reload, sealSource, sourceAction, type Schedule } from "./workflow";

export function view(s: Control) {
  return {
    id: s.id,
    side: s.side,
    phase: s.phase,
    revision: s.revision,
    updated: s.updated,
    epoch: s.epoch,
    error: s.error,
    report: s.report,
    adminProofAt: s.adminProofAt,
    userProofAt: s.userProofAt,
    activatedAt: s.activatedAt,
  };
}

// Info: (20261221 - Luphia) 啟用前重新讀原始清單，逐檔驗證。只重建可推導的事件索引，避免以驗收後遭變更的候選目錄開站。
export async function verifyCandidate(p: Pair, s: Control, dir: Paths) {
  check(s.side === "target" && s.report?.kind === "final", "REPORT_MISSING");
  productionGate();
  requireFinalTransfer();
  cleanTarget(dir, p);
  const root = ensureVolume(dir, s);
  const { digest } = s.report;
  const bundle = await manifest(p, digest, readPart(dir, p, "manifest", digest), "final");
  const proof = await keyProof(p);
  check(proof.keys === bundle.keys && proof.session !== bundle.session, "KEY_MISMATCH");
  const inv = inspect(root, bundle.at, undefined, true);
  check(bundle.storeKeys === (await storedKeyProof(p, inv.store)), "KEY_MISMATCH");
  check(inv.files.size === bundle.files.length && inv.proof.head === bundle.auditHead, "INVENTORY_MISMATCH");
  for (const f of bundle.files) {
    check(inv.files.has(f.name), "FILE_MISMATCH");
    const hash = createHash("sha256");
    for await (const part of createReadStream(join(root, f.name))) hash.update(part);
    check(hash.digest("hex") === f.hash, "FILE_MISMATCH");
  }
  const node = await inspectNode();
  const height = requireHistory(node, 235);
  checkReferences(inv.store, inv.deployment, height);
  return (await history(inv.deployment, node, rpc(BORG_NODE.rpc), root)).report;
}

export function allowRelease(s: Control, dir: Paths) {
  requirePhase(s, "VERIFIED");
  check(
    s.side === "source" &&
      s.report?.kind === "final" &&
      s.report.chain &&
      s.sealedAt &&
      readFileSync(join(dir.original, ".migration-fence"), "utf8") === s.id,
    "SOURCE_NOT_FENCED",
  );
}

function recentProofs(s: Pick<Control, "adminProofAt" | "userProofAt">) {
  const now = Date.now();
  for (const at of [s.adminProofAt, s.userProofAt])
    check(at && Number.isSafeInteger(at) && at >= now - 30 * 60_000 && at <= now + 60_000, "PASSKEY_CHECK_REQUIRED");
}

async function cancellation(p: Pair, s: Control) {
  check(s.side === "source" && s.phase === "ABORTED" && !s.release, "SOURCE_RELEASED", 409);
  const abort = await seal(p, "cancel", Buffer.from(JSON.stringify({ id: s.id, phase: s.phase, epoch: s.epoch })));
  return { ...view(s), abort };
}

export async function operator(p: Pair, req: Envelope, schedule: Schedule, dir = paths()) {
  const s = current(p, dir);
  if (req.action === "status") {
    if (!p.rehearsalOnly) return view(s);
    const problems: string[] = [];
    if (p.side === "target") {
      try {
        cleanTarget(dir, p);
      } catch (e) {
        problems.push(issue(e));
      }
    }
    const occupied = problems.length ? diagnoseTarget(dir, p) : undefined;
    return {
      ...view(s),
      rehearsalOnly: true,
      expires: p.expires,
      problems,
      occupied,
      preservedAudit: s.preservedAudit,
    };
  }
  check(!p.rehearsalOnly || ["abort", "retire", "preserve-audit"].includes(req.action), "REHEARSAL_ONLY", 403);
  const c = change(req.action, "operator", req.revision, req.request, req.payload);
  if (req.action === "abort" && replay(s, c)) return cancellation(p, s);
  if (req.action === "preserve-audit" && replay(s, c)) return { ...view(s), preservedAudit: s.preservedAudit };
  if (replay(s, c))
    return {
      ...view(s),
      grant: req.action === "release" && s.phase === "RELEASED" ? s.release : undefined,
      route: req.action === "route" && s.phase === "ROUTED" ? s.route : undefined,
    };
  check(req.revision === s.revision, "STALE_REVISION", 409);
  const payload = message(req.payload);
  // Info: (20261221 - Luphia) 簽署核對過的原檔摘要，檔案留在原卷。同一作業不得更換摘要或將其用於正式移交。
  if (req.action === "preserve-audit") {
    const digest = payload.digest;
    check(p.side === "target" && p.rehearsalOnly, "REHEARSAL_ONLY", 403);
    check(
      payload.hostname === "cafeca.io" &&
        payload.confirm === req.action &&
        typeof digest === "string" &&
        /^[a-f0-9]{64}$/.test(digest),
      "CONFIRMATION_REQUIRED",
      403,
    );
    const next = commit(
      p,
      c,
      (v) => {
        requirePhase(v, "PREFLIGHT");
        check(!v.preservedAudit && !v.incoming && !v.report, "JOB_CONFLICT", 409);
        cleanTarget(dir, p, digest);
        v.preservedAudit = digest;
      },
      dir,
    );
    return { ...view(next), preservedAudit: next.preservedAudit };
  }
  check(
    payload.hostname === "cafeca.io" && payload.confirm === req.action && payload.digest === (s.report?.digest ?? null),
    "CONFIRMATION_REQUIRED",
    403,
  );
  if (p.side === "source") {
    if (req.action === "seal") {
      check(payload.drained === true && payload.backup === true, "DRAIN_REQUIRED");
      return view(await sealSource(p, c, schedule, dir));
    }
    if (req.action === "retry") return view(await sourceAction(p, c, schedule, "復原中斷作業", dir));
    if (req.action === "abort") {
      requirePhase(
        s,
        "PREFLIGHT",
        "EXPORTING",
        "REHEARSING",
        "PREPARED",
        "FREEZING",
        "FROZEN",
        "TRANSFERRING",
        "VERIFIED",
        "ABORTED",
      );
      check(payload.originalRoute === true && !s.release, "SOURCE_RELEASED", 409);
      if (s.phase === "ABORTED") return cancellation(p, s);
      const next = commit(
        p,
        c,
        (v) => {
          v.phase = "ABORTED";
          v.epoch++;
        },
        dir,
      );
      schedule(async () => reload());
      return cancellation(p, next);
    }
    check(req.action === "release", "INVALID_ACTION", 403);
    if (s.phase === "RELEASED" && s.release) return { ...view(s), grant: s.release };
    allowRelease(s, dir);
    check(typeof payload.route === "string", "ROUTING_REQUIRED");
    const proof = message((await unseal(p, "route", payload.route, 2048)).toString("utf8"));
    check(
      proof.id === s.id &&
        proof.digest === s.report!.digest &&
        Number(proof.at) >= s.report!.at - 60_000 &&
        Number(proof.at) <= Date.now() + 60_000,
      "ROUTING_REQUIRED",
    );
    recentProofs({ adminProofAt: Number(proof.adminProofAt), userProofAt: Number(proof.userProofAt) });
    requireFinalTransfer();
    // Info: (20261221 - Luphia) 租約或配對過期不能復原原站。先持久化不可回切的 RELEASED，才交付綁定這一份最終快照的接管憑證。
    const grant = await seal(
      p,
      "release",
      Buffer.from(JSON.stringify({ id: s.id, digest: s.report!.digest, epoch: s.epoch + 1, at: Date.now() })),
    );
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "RELEASED";
        v.release = grant;
        v.epoch++;
      },
      dir,
    );
    return { ...view(next), grant };
  }
  if (req.action === "retire") {
    requirePhase(s, "PREFLIGHT", "PREPARED", "TRANSFERRING", "VERIFYING", "VERIFIED", "ROUTED");
    check(typeof payload.abort === "string", "CANCELLATION_REQUIRED");
    const proof = message((await unseal(p, "cancel", payload.abort, 2048)).toString("utf8"));
    check(proof.id === s.id && proof.phase === "ABORTED", "CANCELLATION_REQUIRED");
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "ABORTED";
        v.epoch++;
      },
      dir,
    );
    schedule(async () => reload());
    return view(next);
  }
  if (req.action === "route") {
    requirePhase(s, "VERIFIED", "ROUTED");
    check(payload.tls === true && payload.oauth === true && payload.dns === true, "ROUTING_REQUIRED");
    check(process.env.CAFECA_MIGRATION_MOUNT === p.id, "RESTART_REQUIRED", 409);
    recentProofs(s);
    const chain = await verifyCandidate(p, s, dir);
    recentProofs(s);
    const route = await seal(
      p,
      "route",
      Buffer.from(
        JSON.stringify({
          id: s.id,
          digest: s.report!.digest,
          adminProofAt: s.adminProofAt,
          userProofAt: s.userProofAt,
          at: Date.now(),
        }),
      ),
    );
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "ROUTED";
        v.report!.chain = chain;
        v.route = route;
      },
      dir,
    );
    return { ...view(next), route };
  }
  if (req.action === "activate") {
    requirePhase(s, "ROUTED");
    check(
      typeof payload.grant === "string" && payload.traffic === true && process.env.CAFECA_MIGRATION_MOUNT === p.id,
      "RELEASE_REQUIRED",
    );
    const grant = message((await unseal(p, "release", payload.grant, 2048)).toString("utf8"));
    check(
      grant.id === s.id &&
        grant.digest === s.report?.digest &&
        grant.epoch === 2 &&
        Number(grant.at) >= s.report!.at - 60_000 &&
        Number(grant.at) <= Date.now() + 60_000,
      "RELEASE_REQUIRED",
    );
    recentProofs(s);
    const chain = await verifyCandidate(p, s, dir);
    recentProofs(s);
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "OPENING";
        v.epoch = Number(grant.epoch);
        v.report!.chain = chain;
        v.boot = process.env.CAFECA_PROCESS_ID;
      },
      dir,
    );
    schedule(async () => reload());
    return view(next);
  }
  if (req.action === "halt") {
    requirePhase(s, "OPENING", "ACTIVE", "COMPLETE");
    const next = commit(
      p,
      c,
      (v) => {
        v.phase = "RECOVERY_REQUIRED";
        v.epoch++;
      },
      dir,
    );
    schedule(async () => reload());
    return view(next);
  }
  if (req.action === "finish") {
    requirePhase(s, "ACTIVE");
    requireFinalTransfer();
    check(payload.restored === true && payload.reconciled === true, "BACKUP_REQUIRED");
    requireHistory(await inspectNode(), 235);
    return view(
      commit(
        p,
        c,
        (v) => {
          v.phase = "COMPLETE";
        },
        dir,
      ),
    );
  }
  check(false, "INVALID_ACTION", 403);
}

export async function openCandidate(p: Pair, s: Control, dir = paths()) {
  requirePhase(s, "OPENING");
  check(
    process.env.CAFECA_PROCESS_ID &&
      s.boot !== process.env.CAFECA_PROCESS_ID &&
      process.env.CAFECA_MIGRATION_MOUNT === p.id &&
      regular(join(candidate(dir, s, "final"), ".verified")),
    "RESTART_REQUIRED",
  );
  const chain = await verifyCandidate(p, s, dir);
  const next = commit(
    p,
    change("open", "startup", s.revision),
    (v) => {
      v.phase = "ACTIVE";
      v.activatedAt = Date.now();
      v.report!.chain = chain;
    },
    dir,
  );
  try {
    await writeAudit({
      who: "migration",
      action: "migration.activated",
      job: next.id,
      epoch: next.epoch,
      digest: next.report!.digest,
    });
  } catch {
    commit(
      p,
      change("halt", "startup", next.revision),
      (v) => {
        v.phase = "RECOVERY_REQUIRED";
      },
      dir,
    );
    check(false, "AUDIT_MISMATCH");
  }
}

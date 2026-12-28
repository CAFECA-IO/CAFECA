import "server-only";
import { closeSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyAudit } from "../audit";
import { dataRoot, directoryMaintenance } from "../data-root";
import { checkFederation } from "../federation/startup";
import { jwks } from "../federation/tokens";
import { directory, initialize, vaultKey } from "../federation/vault";
import { backendName, disclosureSigner } from "../keys";
import { read, update, type Store } from "../store";
import { decisionValid, operatorFingerprint, release, type Release, type Review } from "./approval";
import { controlRecord, emptyForOpening } from "./control";
import { directoryValue } from "./directory-material";
import { certified, decodeSetting, digestPattern, exact, hashOf, requireCondition, station, withinWindow } from "./trust";

export async function keyVersion() {
  const keys = await jwks();
  const disclosure = await disclosureSigner()?.publicXY();
  const version = directoryValue("CAFECA_KEY_VERSION");
  const record = directoryValue("CAFECA_RECORD_SECRET");
  requireCondition(version && /^[\w.-]{1,80}$/.test(version) && record, "KEY_VERSION_REQUIRED", 503);
  return hashOf(["private", version, backendName(), keys, disclosure ? [Array.from(disclosure.x), Array.from(disclosure.y)] : null,
    vaultKey().toString("hex"), record]);
}

export function directoryRetry(s: Store, r?: Release | null) {
  const prior = s.activation?.directory;
  return !!r?.pilot && !!prior?.decision.confirmationKey && !prior.installed && !s.federation &&
    (prior.decision.release !== hashOf(r) || prior.decision.approved + 86_400_000 <= Date.now());
}

export function directoryReview(s: Store, candidate: unknown): Review {
  exact(candidate, "keys");
  const r = release();
  const prior = s.activation?.directory;
  const retry = prior && prior.keys === candidate.keys && directoryRetry(s, r);
  requireCondition(typeof candidate.keys === "string" && digestPattern.test(candidate.keys) &&
    (!prior || retry) && !s.federation && emptyForOpening(s, true), "DIRECTORY_NOT_EMPTY", 409);
  const staff = Object.values(s.staff ?? {});
  requireCondition((r.pilot ? staff.length === 1 : staff.length >= (r.operatorKeys ? 1 : 2)) && staff.every(st => st.passkeys.length > 0 && st.passkeys.every(k => !!k.publicKey && !!k.verifiedAt)),
    r.pilot ? "請確認試辦名冊和裝置驗證" : "請確認核准名冊及所有人員的裝置驗證", 409);
  return {
    topic: "directory", summary: (retry ? "重新核准未安裝的目錄，" : "") + "保留 " + staff.length + " 名人員與原有權限，首次建立加密私密目錄",
    evidence: candidate.keys, expires: r.expires,
    base: hashOf([r.anchor, r.restore, s.activation?.claimed, s.siteSettings, staff.map(operatorFingerprint), candidate.keys, ...(retry ? [prior.decision.id] : [])]),
  };
}

type Install = { anchor: string; operation: string; snapshot: string; audit: string; restore: string;
  keys: string; issued: number; expires: number; verified: "stopped-and-restored" };

// Info: (20261226 - Luphia) 停機後由保管雙簽核對最新還原、稽核尾端及與當版名冊相符的站內決議。
export async function checkInstallation(s: Store, input: string, r?: Release) {
  const site = station();
  const t = certified<Install>("directory", decodeSetting(input), site.custodians);
  exact(t, "anchor operation snapshot audit restore keys issued expires verified");
  const d = s.activation?.directory;
  requireCondition(!d?.supply || d.supply === process.env.CAFECA_PILOT_SUPPLY, "DIRECTORY_SUPPLY_CHANGED", 503);
  if (d?.installed && d.operation === hashOf(t)) return null;
  requireCondition(d && !d.installed && controlRecord().anchor === t.anchor && d.decision.id === t.operation &&
    t.verified === "stopped-and-restored" && t.snapshot === hashOf(s) && t.keys === d.keys &&
    typeof t.restore === "string" && digestPattern.test(t.restore) && !/^0+$/.test(t.restore) &&
    !s.activation?.audit?.length && !s.activation?.recovery?.active && emptyForOpening(s, true) && !s.federation &&
    t.issued >= d.decision.approved && t.issued - d.decision.approved < 86_400_000 &&
    withinWindow(t.issued, t.expires, 3_600_000), "MAINTENANCE_UNVERIFIED", 503);
  decisionValid(s, d.decision, r ?? release());
  const audit = await verifyAudit();
  requireCondition(audit.ok && audit.count && audit.head === t.audit, "AUDIT_CHANGED", 503);
  return { t, d, site };
}

export async function installDirectory(input = process.env.CAFECA_INSTALL_DIRECTORY) {
  if (!input || process.env.CALOUD_ENV === "verify") return;
  const s = await read();
  const checked = await checkInstallation(s, input);
  if (!checked) return;
  const { t, d, site } = checked;
  requireCondition(process.env.CAFECA_FEDERATION === "private" && t.keys === await keyVersion(), "KEY_VERSION_CHANGED", 503);
  const preview = structuredClone(s);
  await initialize(preview, "private");
  await checkFederation(preview);
  const lock = join(dataRoot(), ".cafeca-directory.lock");
  const sync = () => {
    const fd = openSync(dataRoot(), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  };
  writeFileSync(lock, t.operation, { flag: "wx", mode: 0o600, flush: true });
  sync();
  await directoryMaintenance.run(true, async () => {
    await update(async current => {
      const now = Date.now(), latest = await verifyAudit();
      requireCondition(t.expires > now && t.snapshot === hashOf(current) && latest.ok && latest.head === t.audit &&
        t.keys === await keyVersion(), "MAINTENANCE_CHANGED", 503);
      current.federation = preview.federation;
      const record = current.activation!.directory!;
      record.installed = now;
      record.operation = hashOf(t);
      if (process.env.CAFECA_PILOT_SUPPLY === "sealed-v1") record.supply = "sealed-v1";
      current.activation!.audit = [{ operation: t.operation + ".installed", staff: d.decision.approver,
        action: "directory.initialized", at: now }];
    });
    const installed = await read();
    requireCondition(installed.activation?.directory?.operation === hashOf(t) &&
      hashOf(installed.staff) === hashOf(s.staff) && hashOf(installed.federation) === hashOf(preview.federation) &&
      directory(installed).issuer === site.origin && readFileSync(lock, "utf8") === t.operation, "DIRECTORY_READBACK_FAILED", 503);
    await checkFederation(installed);
    unlinkSync(lock);
    sync();
  });
}

export async function confirmDirectory(s: Store) {
  if (!process.env.CAFECA_STATION) return;
  const installed = s.activation?.directory?.installed;
  requireCondition(!!installed === !!s.federation, "RECOVER_EXISTING_DIRECTORY", 503);
  if (installed || s.activation?.directory?.supply) {
    requireCondition(s.activation!.directory!.supply === (process.env.CAFECA_PILOT_SUPPLY || undefined),
      "DIRECTORY_SUPPLY_CHANGED", 503);
  }
  if (installed) {
    requireCondition(s.activation!.directory!.keys === await keyVersion() && directory(s).issuer === station().origin,
      "RECHECK_KEY_VERSION", 503);
  }
}

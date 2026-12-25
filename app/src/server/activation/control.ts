import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataRoot, requireWritable } from "../data-root";
import type { Store } from "../store";
import { certified, decodeSetting, digestPattern, exact, guarded, hashOf, requireCondition, station, withinWindow } from "./trust";

type Reservation = { id: string; old: string | null; next: string; snapshot: string; claimed: boolean };
type Control = {
  anchor: string; head: string; claimed: boolean; serial?: string; issued?: number; armed?: number;
  grant?: string; pending?: Reservation;
};
export type Grant = {
  anchor: string; serial: string; previous: string; issued: number; expires: number;
  restore: string; verified: "empty-site-restored"; digest: string;
};
const day = 86_400_000;
const paths = () => {
  const data = dataRoot();
  const control = join(/*turbopackIgnore: true*/ process.cwd(), "deployments");
  return {
    data, control, file: join(data, "store.json"), marker: join(data, ".cafeca-station"),
    seed: join(control, ".cafeca-seed"), record: join(control, ".cafeca-control"),
  };
};
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const readFile = (p: string, size?: number) => {
  const s = stat(p);
  requireCondition(s?.isFile() && s.nlink === 1 && (!size || s.size === size), "CONTROL_FILE_INVALID", 503);
  return readFileSync(p);
};
function flushDir(dir: string) {
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function exclusive(p: string, value: string | Buffer) {
  writeFileSync(p, value, { mode: 0o600, flag: "wx", flush: true });
  flushDir(dirname(p));
}
function binding() {
  const p = paths();
  const site = station();
  requireCondition(stat(p.data)?.isDirectory() && stat(p.control)?.isDirectory(), "VOLUME_MISSING", 503);
  const seed = readFile(p.seed, 32);
  const origin = join(p.data, ".cafeca-initialized");
  const seal = stat(origin) ? digest(readFile(origin, 64)) : null;
  requireCondition(site.volume !== "app-data-v2" || seal, "VOLUME_PROOF_MISSING", 503);
  return {
    site, seed, anchor: hashOf(["station", site, seal, digest(readFile(p.marker, 32)), digest(seed)]),
  };
}
const mac = (value: Control, seed: Buffer) => createHmac("sha256", seed).update(JSON.stringify(value)).digest("hex");

function saveRecord(value: Control) {
  requireWritable();
  const { seed, anchor } = binding();
  requireCondition(value.anchor === anchor, "STATION_CHANGED", 503);
  const file = paths().record;
  const tmp = file + ".tmp";
  exclusive(tmp, JSON.stringify({ value, mac: mac(value, seed) }));
  renameSync(tmp, file);
  flushDir(dirname(file));
}

export function controlRecord(recover = false): Control {
  const { seed, anchor } = binding();
  const file = paths().record;
  requireCondition(!stat(file + ".tmp"), "RECOVER_CONTROL_JOURNAL", 503);
  const data = JSON.parse(readFile(file).toString("utf8"));
  const value: Control = data.value;
  requireCondition(value?.anchor === anchor && digestPattern.test(data.mac) &&
    timingSafeEqual(Buffer.from(mac(value, seed)), Buffer.from(data.mac)) && (!value.pending || recover),
  "CONTROL_RECOVERY_REQUIRED", 503);
  return value;
}

// Info: (20261225 - Luphia) 未出現會員、授權、受邀人員或私密目錄的站台，仍須由兩名站外保管人確認備份及實際卷。
export function emptyForOpening(s: Store, withStaff = false) {
  const empty = ["handles", "profiles", "agents", "visa", "visaChannels", "kyc", "kycChallenges", "cardOrders",
    "pairings", "tickets", "keyDirectory", "identities", "identityKeys", "federationGrants", "staffInvites"];
  return Object.entries(s).every(([k, v]) => {
    if (withStaff && (k === "staff" || k === "activation")) return true;
    if (k === "staffInvites" && withStaff) return Object.values(s.staffInvites ?? {}).every(i => i.used || i.exp <= Date.now());
    if (withStaff && k === "siteSettings") {
      const cfg = s.siteSettings;
      return !!cfg && typeof cfg.testnet === "boolean" && Number.isSafeInteger(cfg.updatedAt) &&
        typeof cfg.updatedBy === "string" && Object.keys(cfg).every(name => ["updatedBy", "updatedAt", "testnet"].includes(name));
    }
    return empty.includes(k) && v && typeof v === "object" && Array.isArray(v) === (k === "visa") && Object.keys(v).length === 0;
  });
}

export function grantDigest(grant: Omit<Grant, "digest">, code: string) {
  const { anchor, serial, previous, issued, expires, restore, verified } = grant;
  return hashOf(["cafeca-admin-v2", anchor, serial, previous, issued, expires, restore, verified, code]);
}

function configuredGrant(anchor: string) {
  const v = process.env.CAFECA_ADMIN_SETUP;
  requireCondition(v && v.startsWith("v2."), "GRANT_MISSING");
  const g = certified<Grant>("claim", decodeSetting(v.slice(3)), station().custodians);
  exact(g, "anchor serial previous issued expires restore verified digest");
  requireCondition(g.anchor === anchor && /^[a-f0-9]{32}$/.test(g.serial) &&
    (g.previous === "" || /^[a-f0-9]{32}$/.test(g.previous)) && digestPattern.test(g.restore) &&
    digestPattern.test(g.digest) && g.verified === "empty-site-restored", "GRANT_INVALID");
  return g;
}

export function controlledSetup() {
  if (!process.env.CAFECA_ADMIN_SETUP) return { state: "missing" as const };
  try {
    const c = controlRecord();
    const g = configuredGrant(c.anchor);
    requireCondition(!c.claimed && c.serial === g.serial && c.grant === hashOf(g) && c.armed && c.armed >= g.issued, "GRANT_REVOKED");
    const expiresAt = Math.min(g.expires, c.armed + 900_000);
    if (!withinWindow(g.issued, g.expires, day) || c.armed > Date.now() || Date.now() >= expiresAt) return { state: "expired" as const };
    return {
      state: "ready" as const, serial: g.serial, expiresAt,
      accepts: (code: string) => /^[\w-]{32}$/.test(code) &&
        timingSafeEqual(Buffer.from(grantDigest(g, code)), Buffer.from(g.digest)),
    };
  } catch { return { state: "invalid" as const }; }
}

export function currentFileDigest() {
  const file = paths().file;
  return stat(file) ? digest(readFile(file)) : null;
}
function finish(c: Control) {
  const r = c.pending!;
  requireCondition(currentFileDigest() === r.next, "CONTROL_RECOVERY_REQUIRED", 503);
  saveRecord({ ...c, claimed: r.claimed, head: r.snapshot, pending: undefined });
}

// Info: (20261225 - Luphia) 僅續做原操作。原卷、已落盤的候選檔或控制卷不符即停寫，禁止另發首次註冊碼。
function recoverPending(c: Control) {
  const p = paths();
  const r = c.pending!;
  const h = currentFileDigest();
  if (h !== r.next) {
    requireCondition(h === r.old && digest(readFile(p.file + ".tmp")) === r.next, "CONTROL_RECOVERY_REQUIRED", 503);
    renameSync(p.file + ".tmp", p.file);
    flushDir(p.data);
  }
  finish(c);
}

export async function startStation(read: () => Promise<Store>) {
  if (process.env.CALOUD_ENV === "verify") return;
  const p = paths();
  requireCondition(!stat(p.record + ".tmp"), "RECOVER_CONTROL_JOURNAL", 503);
  const installed = !!(stat(p.marker) || stat(p.seed) || stat(p.record));
  requireCondition(!installed || guarded(), "PROFILE_REQUIRED", 503);
  if (!installed && !process.env.CAFECA_STATION) return;
  requireWritable();
  const site = station();
  if (!installed) {
    requireCondition(process.env.CAFECA_PREPARE_STATION === "1" && !process.env.CAFECA_ADMIN_SETUP &&
      !stat(p.file + ".tmp") && stat(p.data)?.isDirectory() && stat(p.control)?.isDirectory() &&
      emptyForOpening(await read()), "STATION_PREPARATION_REQUIRED", 503);
    const head = hashOf(await read());
    exclusive(p.marker, randomBytes(32));
    exclusive(p.seed, randomBytes(32));
    saveRecord({ anchor: binding().anchor, head, claimed: false });
  }
  const saved = controlRecord(true);
  if (saved.pending) recoverPending(saved);
  requireCondition(!stat(p.file + ".tmp"), "RECOVER_WRITE_JOURNAL", 503);
  const c = controlRecord();
  const s = await read();
  requireCondition(c.head === hashOf(s) && c.claimed === !!s.activation?.claimed, "SNAPSHOT_CHANGED", 503);
  if (c.claimed) {
    requireCondition(c.serial === s.activation?.claimed.serial, "CLAIM_CHANGED", 503);
    return;
  }
  requireCondition(process.env.CAFECA_ALLOW_NO_BOOTSTRAP !== "1", "ADMIN_MISSING", 503);
  requireCondition(emptyForOpening(s), "STATION_NOT_EMPTY", 503);
  if (!process.env.CAFECA_ADMIN_SETUP) {
    if (c.grant) saveRecord({ ...c, grant: undefined });
    console.info("[CAFECA] STATION_REQUEST", site.environment, c.anchor, c.serial ?? "first");
    return;
  }
  const g = configuredGrant(c.anchor);
  if (c.serial === g.serial) return;
  requireCondition(!c.grant, "REVOKE_PRIOR_GRANT_FIRST", 503);
  requireCondition((c.serial ?? "") === g.previous && (!c.issued || g.issued > c.issued) &&
    withinWindow(g.issued, g.expires, day), "GRANT_SEQUENCE_INVALID", 503);
  saveRecord({ ...c, serial: g.serial, issued: g.issued, armed: Date.now(), grant: hashOf(g) });
}

export function verifySnapshot(s: Store) {
  if (process.env.CALOUD_ENV === "verify") return;
  const p = paths();
  if (!stat(p.record) && !stat(p.marker) && !stat(p.seed) && !s.activation?.claimed) return;
  const c = controlRecord();
  requireCondition(c.head === hashOf(s) && c.claimed === !!s.activation?.claimed, "STORAGE_LOCKED", 503);
}

export function reserveWrite(s: Store, raw: string, before: string, original: string | null | undefined) {
  const p = paths();
  if (!stat(p.record)) {
    requireCondition(!s.activation?.claimed && !stat(p.marker) && !stat(p.seed), "CONTROL_REQUIRED", 503);
    return;
  }
  const c = controlRecord();
  const claimed = !!s.activation?.claimed;
  requireCondition(currentFileDigest() === original && digest(readFile(p.file + ".tmp")) === digest(raw) &&
    c.head === before && (!c.claimed || (claimed && c.serial === s.activation?.claimed.serial)), "SNAPSHOT_CHANGED", 503);
  if (!c.claimed && claimed) {
    const g = controlledSetup();
    requireCondition(g.state === "ready" && g.serial === s.activation?.claimed.serial, "GRANT_REVOKED", 409);
  }
  const pending = { id: randomBytes(16).toString("hex"), old: original ?? null, next: digest(raw), snapshot: hashOf(s), claimed };
  const reserved = { ...c, pending };
  saveRecord(reserved);
  return () => { flushDir(p.data); finish(reserved); };
}

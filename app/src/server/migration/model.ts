import "server-only";
import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { origin, production } from "@/lib/migration-sites";
import { HttpError } from "../http-error";

export { origin, production };
export const project = "b391289b-6432-4527-b8e5-4e437c230de9";
export const volume = "app-data-next";
export const schema = 1;
export const chunkSize = 512 * 1024;
export const maxBytes = 200 * 1024 ** 3;
export const maxFiles = 100_000;
export const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
export function mac(key: Uint8Array | string, value: string) {
  return createHmac("sha256", key).update(value).digest("hex");
}
export function equal(a: string, b: string) {
  return (
    /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"))
  );
}
export function check(ok: unknown, code: string, status = 422): asserts ok {
  if (!ok) throw new HttpError(status, code);
}
export function issue(e: unknown) {
  return e instanceof HttpError && /^[A-Z][A-Z0-9_]{1,64}$/.test(e.message) ? e.message : "MIGRATION_FAILED";
}

export type Side = "source" | "target";
export type Kind = "rehearsal" | "final";
export type Pair = { id: string; expires: number; key: Buffer; operator: string; side: Side; rehearsalOnly?: true };
export function paths(root = process.cwd()) {
  return {
    control: join(/*turbopackIgnore: true*/ root, "migration-control"),
    original: join(/*turbopackIgnore: true*/ root, "data"),
    candidate: join(/*turbopackIgnore: true*/ root, "data-next"),
  };
}
export type Paths = ReturnType<typeof paths>;
export const validId = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
export function pairFor(e: NodeJS.ProcessEnv = process.env, now = Date.now()): Pair {
  const side = e.CAFECA_MIGRATION_ROLE;
  check(side === "source" || side === "target", "PAIR_REQUIRED", 403);
  check(!e.CALOUD_ENV || e.CALOUD_ENV === "production", "WRONG_ENVIRONMENT", 403);
  const site = e.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  if (side === "target") {
    check(
      e.CALOUD_ENV === "production" &&
        e.CAFECA_MIGRATION_PROJECT === project &&
        e.CAFECA_BORG_NODE === "1" &&
        (site === production || site === origin) &&
        (!e.CALOUD_ORIGIN || [origin, production].includes(e.CALOUD_ORIGIN.replace(/\/+$/, ""))),
      "WRONG_ENVIRONMENT",
      403,
    );
  } else check(site === origin && e.CALOUD_ORIGIN?.replace(/\/+$/, "") !== production, "WRONG_ORIGIN", 403);
  const [version, id, exp, operator, secret, ...rest] = (e.CAFECA_MIGRATION_PAIR ?? "").split(".");
  check(
    version === "m1" &&
      !rest.length &&
      validId(id) &&
      /^\d{13}$/.test(exp) &&
      /^[\w-]{59}$/.test(operator ?? "") &&
      /^[\w-]{43}$/.test(secret ?? ""),
    "PAIR_REQUIRED",
    403,
  );
  const expires = Number(exp);
  check(expires > now && expires <= now + 7 * 86_400_000, "PAIR_EXPIRED", 403);
  const key = Buffer.from(secret, "base64url");
  check(key.length === 32 && key.toString("base64url") === secret, "PAIR_REQUIRED", 403);
  return { id, expires, operator, key, side };
}
export function derive(p: Pair, purpose: string) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      p.key,
      p.id,
      JSON.stringify([schema, origin, project, "production", volume, p.operator, p.expires, purpose]),
      32,
    ),
  );
}
export const pairTag = (p: Pair) => sha(derive(p, "binding"));
export const ticket = () => randomUUID();

export type Summary = {
  accounts: number;
  admins: number;
  keys: number;
  revoked: number;
  tickets: number;
  kyc: number;
  entities: number;
  files: number;
  bytes: number;
  groups: number;
  audit: number;
  pending: number;
  invalidated: number;
  contracts: number;
  legacyMessages?: number;
  legacyAttachments?: number;
  sourceOnlyOperators?: number;
  sourceOnlyBorgKeys?: number;
  verifiedBorgOwners?: number;
};
export type ChainReport = {
  height: number;
  hash: string;
  historyBase: number;
  startBlock: number;
  events: number;
  digest: string;
  links: number;
  codes: number;
};
export type Phase =
  | "PREFLIGHT"
  | "EXPORTING"
  | "REHEARSING"
  | "PREPARED"
  | "FREEZING"
  | "FROZEN"
  | "TRANSFERRING"
  | "VERIFYING"
  | "VERIFIED"
  | "ROUTED"
  | "RELEASED"
  | "OPENING"
  | "ACTIVE"
  | "COMPLETE"
  | "ABORTED"
  | "RECOVERY_REQUIRED";
export type Report = { kind: Kind; digest: string; summary: Summary; chain?: ChainReport; at: number };
export type TargetCheck = {
  at: number;
  height: number;
  codes: number;
  links: number;
  available: number;
  ready: boolean;
};
export type Control = {
  id: string;
  side: Side;
  rehearsalOnly?: true;
  preservedAudit?: string;
  binding: string;
  phase: Phase;
  revision: number;
  updated: number;
  epoch: number;
  preflight?: string;
  preflightStoreKeys?: string;
  targetCheck?: TargetCheck;
  preparedAt?: number;
  rehearsal?: Report;
  report?: Report;
  error?: string;
  attempt?: string;
  started?: number;
  release?: string;
  route?: string;
  activatedAt?: number;
  sealedAt?: number;
  reason?: string;
  boot?: string;
  incoming?: { digest: string; kind: Kind; revision: number };
  adminProofAt?: number;
  userProofAt?: number;
  events: { at: number; actor: string; action: string; from: string; phase: Phase; request: string; input: string }[];
};
export function initial(p: Pair): Control {
  return {
    id: p.id,
    side: p.side,
    rehearsalOnly: p.rehearsalOnly,
    binding: pairTag(p),
    phase: "PREFLIGHT",
    revision: 0,
    updated: Date.now(),
    epoch: 0,
    events: [],
  };
}
export const blocked = (s: Control) =>
  s.side === "source"
    ? !["PREFLIGHT", "EXPORTING", "REHEARSING", "PREPARED", "ABORTED"].includes(s.phase)
    : !["ACTIVE", "COMPLETE"].includes(s.phase);
export const jobRoot = (dir: Paths, id: string) => {
  check(validId(id), "INVALID_JOB");
  return join(dir.control, id);
};

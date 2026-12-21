import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomic, controlFor, regular, requirePhase } from "./control";
import { check, equal, origin, pairFor, paths, production, project, validId, type Pair, type Paths } from "./model";
import {
  descriptor,
  fingerprint,
  protect,
  receiveSecret,
  recipient,
  reveal,
  type Descriptor,
  type Scope,
} from "./receiver";
import { authenticate, bounded, message } from "./transport";

function targetScope(e: NodeJS.ProcessEnv): Scope {
  const pin = e.CAFECA_MIGRATION_PIN;
  check(
    e.CALOUD_ENV === "production" &&
      e.PUBLIC_ORIGIN?.replace(/\/+$/, "") === production &&
      e.CALOUD_ORIGIN === production &&
      e.CALOUD_HOST === new URL(production).hostname &&
      e.CALOUD_BRANCH === "main" &&
      e.CAFECA_BORG_NODE === "1" &&
      (!e.CAFECA_MIGRATION_PROJECT || e.CAFECA_MIGRATION_PROJECT === project) &&
      (!e.CAFECA_MIGRATION_ROLE || e.CAFECA_MIGRATION_ROLE === "target") &&
      !e.CAFECA_MIGRATION_MOUNT &&
      !e.CAFECA_MIGRATION_PAIR &&
      pin &&
      /^[a-f0-9]{64}$/.test(pin),
    "ENROLLMENT_DISABLED",
    403,
  );
  return { pin, side: "target" };
}

function decodePair(raw: string, scope: Scope, e: NodeJS.ProcessEnv): Pair {
  const p = pairFor({
    ...e,
    CAFECA_MIGRATION_ROLE: scope.side,
    CAFECA_MIGRATION_PROJECT: project,
    CAFECA_MIGRATION_PAIR: raw,
  });
  check(equal(scope.pin, fingerprint(descriptor(p))), "PAIR_MISMATCH", 403);
  return { ...p, rehearsalOnly: true };
}

const stored = (dir: Paths, scope: Scope) => join(dir.control, "rehearsal-" + scope.pin + ".jwe");

const offer = (dir: Paths) => join(dir.control, "rehearsal-offer");
function originalHost(e: NodeJS.ProcessEnv) {
  return (
    e.PUBLIC_ORIGIN?.replace(/\/+$/, "") === origin &&
    !e.CALOUD_ENV &&
    !e.CALOUD_ORIGIN &&
    !e.CALOUD_HOST &&
    !e.CAFECA_MIGRATION_ROLE &&
    !e.CAFECA_MIGRATION_PAIR &&
    !e.CAFECA_MIGRATION_MOUNT &&
    !e.CAFECA_MIGRATION_PIN
  );
}

async function load(scope: Scope, dir: Paths, e: NodeJS.ProcessEnv) {
  const file = stored(dir, scope);
  check(regular(file), "PAIR_REQUIRED", 403);
  const value = await reveal(scope, "pair", readFileSync(file, "utf8"), e.SESSION_SECRET);
  return decodePair(value, scope, e);
}

export async function pendingPair(dir = paths(), e = process.env) {
  check(originalHost(e) && regular(offer(dir)), "PAIR_REQUIRED", 403);
  const pin = readFileSync(offer(dir), "utf8");
  check(/^[a-f0-9]{64}$/.test(pin), "INVALID_PACKAGE");
  return load({ pin, side: "source" }, dir, e);
}

// Info: (20261221 - Luphia) 收到密文後原站仍不能使用配對。只有既有管理員用 Passkey 核准並留下控制卷紀錄後才可用。
export async function activePair(dir = paths(), e = process.env) {
  if (e.CAFECA_MIGRATION_PIN) return load(targetScope(e), dir, e);
  if (!originalHost(e) || !regular(offer(dir))) return pairFor(e);
  const p = await pendingPair(dir, e);
  const s = controlFor(p, dir, e.SESSION_SECRET);
  check(s.events[0]?.action === "connect", "APPROVAL_REQUIRED", 403);
  return p;
}

// Info: (20261221 - Luphia) 原站只向固定的 production 核對首個維運簽章。兩邊互不轉發配對內容、收件票證、cookie 或憑證。
async function confirmTarget(body: Record<string, unknown>, scope: Scope, request: typeof fetch) {
  const result = await request(production + "/api/migration/enroll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sponsor: true, descriptor: body.descriptor, auth: body.auth, data: body.data }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  check(result.ok, "TARGET_APPROVAL_REQUIRED", 403);
  const res = message(await bounded(result.body, 1024));
  check(res.pin === scope.pin && res.sponsored === true, "TARGET_APPROVAL_REQUIRED", 403);
}

// Info: (20261221 - Luphia) 維運先簽署索取收件公鑰的請求，再簽署密文。只允許同一個公開指紋重試，不能修改環境變數或選取路徑。
export async function enroll(
  body: Record<string, unknown>,
  dir = paths(),
  e = process.env,
  request: typeof fetch = fetch,
) {
  const d = body.descriptor as Descriptor;
  const scope: Scope = originalHost(e) && !body.sponsor && d ? { pin: fingerprint(d), side: "source" } : targetScope(e);
  check(
    validId(d?.id) &&
      Number.isSafeInteger(d.expires) &&
      d.expires <= Date.now() + 7 * 86_400_000 &&
      typeof d.operator === "string" &&
      /^[\w-]{59}$/.test(d.operator) &&
      typeof d.binding === "string" &&
      /^[0-9a-f]{64}$/.test(d.binding) &&
      Object.keys(d).length === 4 &&
      equal(scope.pin, fingerprint(d)),
    "UNAUTHENTICATED",
    403,
  );
  const req = authenticate({ ...d, side: body.sponsor === true ? "source" : scope.side }, body, true);
  check(req.revision === 0 && ["recipient", "install"].includes(req.action), "INVALID_ACTION", 403);
  const info = { id: d.id, side: scope.side, pin: scope.pin };
  if (body.sponsor === true) {
    check(scope.side === "target" && req.action === "recipient" && !req.payload, "INVALID_ACTION", 403);
    const target = await load(scope, dir, e);
    requirePhase(controlFor(target, dir, e.SESSION_SECRET), "PREFLIGHT", "PREPARED");
    return { pin: scope.pin, sponsored: true };
  }
  if (req.action === "recipient") {
    check(!req.payload, "INVALID_ACTION", 403);
    if (scope.side === "source") await confirmTarget(body, scope, request);
    return { ...info, ...(await recipient(scope, "pair", e.SESSION_SECRET)) };
  }
  const raw = await receiveSecret(scope, "pair", message(req.payload), e.SESSION_SECRET);
  const p = decodePair(raw, scope, e);
  const file = stored(dir, scope);
  const value = await protect(scope, "pair", raw, e.SESSION_SECRET);
  requirePhase(controlFor(p, dir, e.SESSION_SECRET), "PREFLIGHT", "PREPARED");
  if (!regular(file)) atomic(file, value);
  if (scope.side === "source") atomic(offer(dir), scope.pin);
  const current = await load(scope, dir, e);
  check(current.id === p.id && current.rehearsalOnly, "JOB_CONFLICT", 409);
  return { ...info, installed: true, expires: current.expires, rehearsalOnly: true };
}

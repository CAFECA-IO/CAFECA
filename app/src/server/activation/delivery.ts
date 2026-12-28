import "server-only";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deliveryTopics, type DeliverySlot, type DeliveryState } from "@/lib/activation-delivery";
import { release, type Release } from "./approval";
import { hexDigest, manifestOf, ownerManifestOf } from "./contracts";
import { requireDeliveryReady } from "./web-progress";
import { executionPlan } from "./web-mandate";
import { pilotOwner, pilotWallet } from "./pilot";
import { dispatchDeadline, type WorkOrder, verifyPlan } from "./deployment";
import { digestPattern, exact, hashOf, requireCondition, webDeployment, withinWindow } from "./trust";

const paths = (slot: DeliverySlot) => {
  requireCondition(Object.hasOwn(deliveryTopics, slot), "UNKNOWN_DELIVERY");
  const dir = join(/*turbopackIgnore: true*/ process.cwd(), "deployment-inbox");
  const file = join(dir, slot + ".json");
  return { dir, file, tmp: file + ".pending" };
};
const limit = 480_000;
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const missing = "DELIVERY_MISSING";

// Info: (20261228 - Luphia) 服務端固定位置唯讀交接。未完成的寫入、連結與多人可寫防護失效時，不選用舊檔。
function read(slot: DeliverySlot, publishing = false) {
  const { dir, file, tmp } = paths(slot);
  const parent = stat(dir);
  if (!parent) return null;
  requireCondition(parent.isDirectory() && parent.uid === process.getuid?.() && !(parent.mode & 0o077) && (publishing || !stat(tmp)), "DELIVERY_UNSAFE");
  const before = stat(file);
  if (!before) return null;
  requireCondition(before.isFile() && before.size > 0 && before.size <= limit, "DELIVERY_UNSAFE");
  const fd = openSync(/*turbopackIgnore: true*/ file, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    requireCondition(s.isFile() && s.dev === before.dev && s.ino === before.ino && s.size === before.size && s.nlink === 1 &&
      s.uid === process.getuid?.() && !(s.mode & 0o077), "DELIVERY_UNSAFE");
    const bytes = readFileSync(fd);
    requireCondition(bytes.length === s.size, "DELIVERY_CHANGED");
    const result: unknown = JSON.parse(bytes.toString("utf8"));
    requireCondition(result && typeof result === "object" && !Array.isArray(result), "DELIVERY_UNSAFE");
    return result;
  } finally { closeSync(fd); }
}

function validate(slot: DeliverySlot, input: unknown, r: Release) {
  const scope = executionPlan(r);
  const b = (() => {
    if (slot === "contracts") {
      const { m, d } = manifestOf(input, r);
      if (scope) pilotWallet(scope, d, m.roles);
      return m;
    }
    if (slot === "factory") {
      const m = ownerManifestOf(input, r);
      if (scope) pilotOwner(scope, m.factory);
      return m;
    }
    const { b: order } = verifyPlan(input, r);
    requireCondition(scope ? order.plan.kind === slot : slot === "deployment", "DELIVERY_KIND");
    return order;
  })();
  requireCondition(b.anchor === r.anchor && b.release === hashOf(r), "DELIVERY_CHANGED", 409);
  requireCondition(withinWindow(b.issued, b.expires, 86_400_000), "DELIVERY_EXPIRED", 409);
  // Info: (20261228 - Luphia) 公開證明先核對格式和部署範圍，預覽及兩次核准仍各自向鏈上查證。
  if ("block" in b) {
    requireCondition(Number.isSafeInteger(b.block) && b.block > 0 && hexDigest(b.blockHash) &&
      Number.isSafeInteger(b.revision) && b.revision >= 0 && !!scope === Object.hasOwn(b, "receipts"), "DELIVERY_KIND");
    if (scope) {
      const rows = b.receipts;
      exact(rows, "hashes first last feeWei");
      requireCondition(Array.isArray(rows.hashes) && rows.hashes.length === (slot === "factory" ? 1 : 29) &&
        rows.hashes.every(hexDigest) && new Set(rows.hashes).size === rows.hashes.length &&
        Number.isSafeInteger(rows.first) && Number.isSafeInteger(rows.last) && rows.first > 0 &&
        rows.first <= rows.last && rows.last <= b.block && typeof rows.feeWei === "string" &&
        /^(0|[1-9][0-9]{0,17})$/.test(rows.feeWei), "PILOT_RECEIPTS_REQUIRED");
    }
  }
  return { reference: { slot, digest: hashOf(input) }, expires: Math.min(b.expires, r.expires) };
}

export function deliveryState(slot: DeliverySlot, r: Release): DeliveryState {
  try {
    const input = read(slot);
    return input ? { state: "ready", ...validate(slot, input, r) } : { state: "waiting" };
  } catch (e) {
    return { state: e instanceof Error && e.message === "DELIVERY_EXPIRED" ? "expired" : "invalid" };
  }
}

// Info: (20261228 - Luphia) 預覽、Passkey 挑戰、實際核准均重新解析同一份證明。挑戰仍綁完整內容，瀏覽器僅送摘要。
export function resolveDelivery(payload: Record<string, unknown>) {
  if (payload.topic !== "deploy" && payload.topic !== "import" && payload.topic !== "borg") return payload;
  const ref = payload.candidate;
  exact(ref, "slot digest");
  requireCondition(typeof ref.slot === "string" && Object.hasOwn(deliveryTopics, ref.slot) &&
    typeof ref.digest === "string" && digestPattern.test(ref.digest), "DELIVERY_REQUIRED");
  const slot = ref.slot as DeliverySlot;
  requireCondition(deliveryTopics[slot] === payload.topic, "DELIVERY_KIND");
  const candidate = read(slot);
  requireCondition(candidate, missing, 409);
  const r = release();
  const { reference } = validate(slot, candidate, r);
  if (webDeployment()) requireDeliveryReady(r, payload.topic, candidate);
  requireCondition(reference.digest === ref.digest, "DELIVERY_CHANGED", 409);
  return { ...payload, candidate };
}

// Info: (20261228 - Luphia) 只在獨立交付端使用。重複的相同內容可讀回，不能蓋掉仍有效的本版簽章。
export function publishDelivery(slot: DeliverySlot, input: unknown, r: Release, superseded?: WorkOrder) {
  const verified = validate(slot, input, r);
  const { dir, file, tmp } = paths(slot);
  const s = stat(dir);
  requireCondition(s?.isDirectory() && s.uid === process.getuid?.() && !(s.mode & 0o077), "DELIVERY_DIR_PRIVATE");
  const content = JSON.stringify(input);
  requireCondition(Buffer.byteLength(content) <= limit && !stat(tmp), "DELIVERY_UNSAFE");
  const previous = read(slot);
  if (previous) {
    if (hashOf(previous) === verified.reference.digest) return verified;
    const prior = (previous as { body?: { release?: string; expires?: number } }).body;
    if (superseded && webDeployment()) {
      const a = verifyPlan(previous, r).b, b = verifyPlan(input, r).b;
      requireCondition((slot === "wallet" || slot === "owner") && slot === a.plan.kind &&
        dispatchDeadline(superseded, r) <= Date.now() && hashOf(superseded.request) === hashOf(previous) &&
        a.digest === b.digest && a.completed.every((h, i) => h === b.completed[i]), "DELIVERY_PENDING");
    } else {
      requireCondition(prior && (prior.release !== hashOf(r) || (prior.expires ?? Infinity) <= Date.now()), "DELIVERY_PENDING");
    }
  }
  writeFileSync(tmp, content, { mode: 0o600, flag: "wx", flush: true });
  requireCondition(hashOf(read(slot, true)) === hashOf(previous), "DELIVERY_CHANGED");
  renameSync(tmp, file);
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  requireCondition(hashOf(read(slot)) === verified.reference.digest, "DELIVERY_CHANGED");
  return verified;
}

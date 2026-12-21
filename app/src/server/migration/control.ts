import "server-only";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  blocked,
  check,
  equal,
  initial,
  mac,
  pairTag,
  paths,
  sha,
  ticket,
  validId,
  type Control,
  type Pair,
  type Paths,
  type Phase,
} from "./model";

export function regular(file: string) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return false;
  check(st.isFile() && st.nlink === 1, "INVALID_FILE");
  return true;
}

export function directory(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  check(lstatSync(dir).isDirectory(), "INVALID_DIRECTORY");
}

export function atomic(file: string, data: string | Uint8Array) {
  const dir = dirname(file);
  directory(dir);
  const tmp = file + "." + ticket() + ".tmp";
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  const parent = openSync(dir, "r");
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

const record = (dir: Paths) => join(dir.control, "current.json");
const fence = (dir: Paths) => join(dir.original, ".migration-fence");
function sign(state: Control, secret: string | undefined) {
  check(secret && secret.length >= 16, "CONTROL_KEY_REQUIRED", 503);
  return mac(secret, "cafeca/migration/control/v1/" + JSON.stringify(state));
}

function readSigned(file: string, secret: string | undefined): Control | undefined {
  if (!regular(file)) return;
  const { state, tag } = JSON.parse(readFileSync(file, "utf8")) as { state: Control; tag: string };
  check(validId(state?.id) && equal(tag, sign(state, secret)), "INVALID_CONTROL", 503);
  return state;
}
export function readControl(dir = paths(), secret = process.env.SESSION_SECRET) {
  return readSigned(record(dir), secret);
}

const closed = (dir: Paths, id: string) => join(dir.control, id, "aborted.json");
// Info: (20261221 - Luphia) 保留已中止作業的簽章與資料，僅在兩端各自封存後才接受不同 id。完成或已接管的環境不可輪換。
export function controlFor(p: Pair, dir = paths(), secret = process.env.SESSION_SECRET) {
  const old = readControl(dir, secret);
  if (old?.phase === "ABORTED" && old.side === p.side && old.id !== p.id) {
    check(
      !regular(fence(dir)) && !regular(closed(dir, p.id)) && readSigned(closed(dir, old.id), secret)?.id === old.id,
      "JOB_CONFLICT",
      409,
    );
    return initial(p);
  }
  const s = old ?? initial(p);
  check(s.id === p.id && s.binding === pairTag(p) && s.side === p.side, "JOB_CONFLICT", 409);
  check(s.rehearsalOnly === p.rehearsalOnly, "REHEARSAL_ONLY", 403);
  return s;
}
export function checkSlot(dir: Paths, p: Pair) {
  const root = lstatSync(dir.candidate, { throwIfNoEntry: false });
  if (!root) return;
  check(root.isDirectory(), "TARGET_NOT_EMPTY", 409);
  for (const id of readdirSync(dir.candidate)) {
    check(validId(id) && lstatSync(join(dir.candidate, id)).isDirectory(), "TARGET_NOT_EMPTY", 409);
    if (id === p.id) continue;
    const old = readSigned(closed(dir, id), process.env.SESSION_SECRET);
    check(old?.id === id && old.phase === "ABORTED" && old.side === "target", "TARGET_NOT_EMPTY", 409);
  }
}

export type Change = { action: string; actor: string; revision: number; request: string; input: string };
export function change(
  action: string,
  actor: string,
  revision: number,
  request: string = ticket(),
  detail = "",
): Change {
  return { action, actor, revision, request, input: sha(JSON.stringify([action, actor, revision, detail])) };
}

export function replay(s: Control, c: Change) {
  const prior = s.events.find((e) => e.request === c.request);
  if (prior) check(prior.input === c.input, "REQUEST_CONFLICT", 409);
  return !!prior;
}

// Info: (20261221 - Luphia) 只在本機持鎖提交狀態。外部請求、下載與驗證先完成，再以原 revision 比對，絕不等待網路時持鎖。
export function commit(
  p: Pair,
  c: Change,
  update: (state: Control) => void,
  dir = paths(),
  secret = process.env.SESSION_SECRET,
) {
  check(validId(c.request) && Number.isSafeInteger(c.revision), "INVALID_REQUEST", 400);
  directory(dir.control);
  const lock = join(dir.control, "commit.lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    check(false, "CONTROL_LOCKED", 409);
  }
  try {
    const s = controlFor(p, dir, secret);
    const marked = regular(fence(dir));
    if (marked) check(s.revision && readFileSync(fence(dir), "utf8") === s.id, "WRONG_VOLUME", 503);
    if (replay(s, c)) return s;
    check(s.revision === c.revision && s.events.length < 2000, "STALE_REVISION", 409);
    check(p.expires > Date.now(), "PAIR_EXPIRED", 403);
    const from = s.phase;
    update(s);
    s.revision++;
    s.updated = Date.now();
    s.events.push({
      at: s.updated,
      from,
      phase: s.phase,
      actor: c.actor,
      action: c.action,
      request: c.request,
      input: c.input,
    });
    const tag = sign(s, secret);
    // Info: (20261221 - Luphia) 先建立封鎖標記才停站。缺少控制卷或中途斷電時，原站不可自行變成可寫。
    if (blocked(s) && !marked) atomic(fence(dir), s.id);
    atomic(record(dir), JSON.stringify({ state: s, tag }));
    if (s.phase === "ABORTED") {
      atomic(closed(dir, s.id), JSON.stringify({ state: s, tag }));
      if (regular(fence(dir))) unlinkSync(fence(dir));
    }
    return s;
  } finally {
    rmdirSync(lock);
  }
}

export function requirePhase(state: Control, ...allowed: Phase[]) {
  check(allowed.includes(state.phase), "WRONG_PHASE", 409);
}

export function candidate(dir: Paths, s: Pick<Control, "id">, kind: "rehearsal" | "final") {
  check(validId(s.id), "INVALID_JOB");
  return join(dir.candidate, s.id, kind);
}

export function dataRoot(dir = paths()) {
  const id = process.env.CAFECA_MIGRATION_MOUNT;
  if (!id) return dir.original;
  check(validId(id), "WRONG_VOLUME", 503);
  return candidate(dir, { id }, "final");
}

export function ensureVolume(dir: Paths, state: Control) {
  const root = candidate(dir, state, "final");
  check(
    lstatSync(dir.candidate).isDirectory() &&
      lstatSync(dirname(root)).isDirectory() &&
      lstatSync(root).isDirectory() &&
      state.report?.kind === "final" &&
      regular(join(root, "store.json")) &&
      regular(join(root, "contracts-borgchain.json")) &&
      regular(join(root, ".verified")) &&
      regular(join(root, ".snapshot")) &&
      readFileSync(join(root, ".snapshot"), "utf8") === state.report.digest &&
      readFileSync(join(root, ".verified"), "utf8") === state.report.digest,
    "WRONG_VOLUME",
    503,
  );
  return root;
}

export function frozen(dir = paths()) {
  try {
    const state = readControl(dir);
    const marker = regular(fence(dir));
    if (!state)
      return (
        marker ||
        !!process.env.CAFECA_MIGRATION_MOUNT ||
        (process.env.CALOUD_ENV === "production" &&
          (process.env.CAFECA_MIGRATION_ROLE === "target" || !!process.env.CAFECA_MIGRATION_PIN))
      );
    if (blocked(state)) return true;
    if (state.side === "target") {
      if (
        !marker ||
        readFileSync(fence(dir), "utf8") !== state.id ||
        state.id !== process.env.CAFECA_MIGRATION_MOUNT ||
        process.env.CALOUD_ENV !== "production"
      )
        return true;
      ensureVolume(dir, state);
    } else if (marker || process.env.CAFECA_MIGRATION_MOUNT) return true;
    return false;
  } catch {
    return true;
  }
}

export function requireWritable() {
  check(!frozen(), "MIGRATION_FROZEN", 503);
}

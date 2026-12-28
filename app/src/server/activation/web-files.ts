import "server-only";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Release } from "./approval";
import { hashOf, requireCondition } from "./trust";

export const inbox = () => join(/*turbopackIgnore: true*/ process.cwd(), "deployment-inbox");
export const outbox = () => join(/*turbopackIgnore: true*/ process.cwd(), "deployment-outbox");
export const journal = () => join(/*turbopackIgnore: true*/ process.cwd(), "deployment-ledger");
export const policyVault = () => join(/*turbopackIgnore: true*/ process.cwd(), "deployment-authority");
export const grantFile = (release: Release) => "authorization-" + hashOf(release) + ".json";
export const limit = 524_288;

function entry(dir: string, name: string) {
  const s = lstatSync(dir);
  requireCondition(s.isDirectory() && s.uid === process.getuid?.() && !(s.mode & 0o077) &&
    /^[a-z0-9][a-z0-9.-]{0,96}\.json$/.test(name), "WEB_VOLUME");
  return join(dir, name);
}

// Info: (20261228 - Luphia) 卷之間只交換固定用途的 JSON。中途換檔、符號連結及可被其他帳戶讀寫的材料一律不採信。
export function readEntry<T>(dir: string, name: string): T | null {
  const file = entry(dir, name);
  const prev = lstatSync(file, { throwIfNoEntry: false });
  if (!prev) return null;
  requireCondition(prev.isFile() && prev.size > 0 && prev.size <= limit, "WEB_FILE");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    requireCondition(s.isFile() && s.dev === prev.dev && s.ino === prev.ino && s.uid === process.getuid?.() &&
      s.nlink === 1 && s.size === prev.size && (s.mode & 0o7777) === 0o600, "WEB_FILE");
    const bytes = readFileSync(fd);
    try {
      requireCondition(bytes.length === s.size, "WEB_FILE");
      const v = JSON.parse(bytes.toString("utf8"));
      requireCondition(v && typeof v === "object" && !Array.isArray(v), "WEB_FORMAT");
      return v;
    } finally { bytes.fill(0); }
  } finally { closeSync(fd); }
}

// Info: (20261228 - Luphia) 完成一批的收據驗證與設定核准後，不再需要原始 WebAuthn 回應。只移除交接卷上這兩份短期證明。
export function discardVotes() {
  const dir = outbox();
  for (const name of ["propose.json", "confirm.json"]) {
    const path = entry(dir, name);
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (!s) continue;
    requireCondition(s.isFile() && s.nlink === 1 && s.uid === process.getuid?.(), "WEB_FILE");
    unlinkSync(path);
  }
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Info: (20261228 - Luphia) 可替換的心跳與投遞狀態用原子改名。授權、私鑰封存與一次性紀錄只能排他建立。
export function writeEntry(dir: string, name: string, value: unknown, once = false) {
  const file = entry(dir, name);
  const dst = once ? file : file + "." + randomBytes(12).toString("hex");
  const data = JSON.stringify(value);
  requireCondition(Buffer.byteLength(data) <= limit, "WEB_FORMAT");
  writeFileSync(dst, data, { flag: "wx", mode: 0o600, flush: true });
  if (!once) renameSync(dst, file);
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

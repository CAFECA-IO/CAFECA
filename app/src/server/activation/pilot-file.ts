import "server-only";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestPattern, exact, requireCondition } from "./trust";

export type Box = { keys: string; version: string; ciphertext: string };
export type Supply = { v: 1; release: string; box: Box | null; ticket: string | null };

const limit = 48 * 1024;
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function paths() {
  const dir = join(/*turbopackIgnore: true*/ process.cwd(), "deployments");
  const path = join(dir, ".cafeca-pilot-supply");
  return { dir, path, tmp: path + ".tmp" };
}

export function hasSupplyFile() {
  const { path, tmp } = paths();
  return !!(stat(path) || stat(tmp));
}

// Info: (20261227 - Luphia) 只開啟控制卷內的固定檔案。中斷的暫存檔留給維運者核對，拒絕自動選擇任一版本。
function bytes() {
  const { dir, path } = paths();
  requireCondition(stat(dir)?.isDirectory(), "PILOT_VOLUME_INVALID", 503);
  const before = stat(path);
  if (!before) return null;
  requireCondition(before.isFile() && before.size > 0 && before.size <= limit, "PILOT_FILE_INVALID", 503);
  const fd = openSync(/*turbopackIgnore: true*/ path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    requireCondition(s.isFile() && s.nlink === 1 && s.dev === before.dev && s.ino === before.ino &&
      s.uid === process.getuid?.() && (s.mode & 0o7777) === 0o600 && s.size === before.size, "PILOT_FILE_INVALID", 503);
    const data = readFileSync(fd);
    requireCondition(data.length === s.size, "PILOT_FILE_CHANGED", 503);
    return data;
  } finally { closeSync(fd); }
}

export function readSupply() {
  requireCondition(!stat(paths().tmp), "PILOT_JOURNAL_PENDING", 503);
  const data = bytes();
  return { previous: data && digest(data), data };
}

export function parseSupply(data: Buffer): Supply {
  const p: unknown = JSON.parse(data.toString("utf8"));
  exact(p, "v release box ticket");
  const valid = (value: unknown) => typeof value === "string" && /^[\w-]{1,32768}$/.test(value);
  requireCondition(p.v === 1 && valid(p.release) && (p.ticket === null || (p.box && valid(p.ticket))) &&
    data.equals(Buffer.from(JSON.stringify(p))), "PILOT_FILE_INVALID", 503);
  if (p.box !== null) {
    exact(p.box, "keys version ciphertext");
    requireCondition(typeof p.box.keys === "string" && digestPattern.test(p.box.keys) &&
      typeof p.box.version === "string" && /^[\w.-]{1,80}$/.test(p.box.version) && valid(p.box.ciphertext),
    "PILOT_FILE_INVALID", 503);
  }
  return p as Supply;
}

export function saveSupply(value: Supply, previous: string | null) {
  const { dir, path, tmp } = paths();
  const data = Buffer.from(JSON.stringify(value));
  requireCondition(data.length <= limit && readSupply().previous === previous, "PILOT_FILE_CHANGED", 409);
  parseSupply(data);
  const fd = openSync(/*turbopackIgnore: true*/ tmp, "wx", 0o600);
  try {
    const old = bytes();
    requireCondition((old && digest(old)) === previous, "PILOT_FILE_CHANGED", 409);
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, path);
  const parent = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(parent); } finally { closeSync(parent); }
  const pin = digest(data);
  requireCondition(readSupply().previous === pin, "PILOT_READBACK_FAILED", 503);
  return pin;
}

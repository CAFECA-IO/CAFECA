// Info: (20270102 - Luphia) 交接時瀏覽器可能已取得舊 HTML，仍在等舊的 JS / CSS。只在單一寫入者接手後、啟動 Next 前執行。
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const chunk = /^[A-Za-z0-9_-]{8,128}\.(?:js|css)$/;
const limit = 8 * 1024 * 1024;
const check = ok => { if (!ok) throw new Error("ASSET_HANDOFF_INVALID"); };

export function catalogChunks(root) {
  const names = readdirSync(join(root, ".next/static/chunks")).filter(name => /\.(js|css)$/.test(name)).sort();
  check(names.length > 0 && names.length <= 512 && names.every(name => chunk.test(name)));
  writeFileSync(join(root, ".cafeca-chunks"), JSON.stringify(names), { flag: "wx", mode: 0o444 });
}

if (import.meta.main) {
  check(process.argv.length === 3 && process.argv[2] === "--catalog");
  catalogChunks(process.cwd());
}

function file(path, max) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    check(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= max);
    const bytes = readFileSync(fd);
    check(bytes.length === s.size);
    return bytes;
  } finally {
    closeSync(fd);
  }
}

// Info: (20270102 - Luphia) 清單在映像建置時產生，容器重啟也不會把上次補入的檔案當成本版重新封存。
function imageFiles(root, dir) {
  const names = JSON.parse(file(join(root, ".cafeca-chunks"), 128 * 1024));
  check(Array.isArray(names) && names.length > 0 && names.length <= 512);
  const files = new Map();
  let available = limit;
  for (const name of names) {
    check(typeof name === "string" && chunk.test(name) && !files.has(name));
    const data = file(join(dir, name), available);
    files.set(name, data.toString("base64"));
    available -= data.length;
  }
  return files;
}

function readHistory(path, tag) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const data = file(path, limit * 3);
  const payload = data.subarray(32);
  check(data.length > 32 && timingSafeEqual(tag(payload), data.subarray(0, 32)));
  const history = JSON.parse(payload);
  check(Array.isArray(history) && history.length > 0 && history.length <= 2);
  return history;
}

function install(path, data, mode) {
  const temp = path + "." + randomUUID();
  const fd = openSync(temp, "wx", mode);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (err) {
    unlinkSync(temp);
    throw err;
  }
}

export function handoffAssets(root, env) {
  const key = env.CAFECA_ASSET_KEY;
  delete env.CAFECA_ASSET_KEY;
  delete env.CALOUD_GEN_CAFECA_ASSET_KEY;
  if (key === undefined || env.CALOUD_ENV !== "production") return;
  const origin = env.CALOUD_ORIGIN;
  check(/^[a-zA-Z0-9]{32}$/.test(key) && /^https:\/\/[a-z0-9]{8}\.caloud\.tw$/.test(origin) &&
    env.CAFECA_BORG_PROFILE === "dedicated-v1" && env.BORG_CHAIN_ID === "13303498" &&
    env.CALOUD_BRANCH === "main" && env.CAFECA_WEBSITE_POLICY && env.CAFECA_DEPLOYMENT_MODE === "web-v1" &&
    /^[a-f0-9]{40}$/.test(env.CALOUD_COMMIT) && file(join(root, ".cafeca-build-commit"), 40).toString() === env.CALOUD_COMMIT);
  const dir = join(root, ".next/static/chunks");
  const models = join(root, "models");
  check(lstatSync(dir).isDirectory() && lstatSync(models).isDirectory());
  const current = imageFiles(root, dir);
  const snapshot = [...current];
  const path = join(models, ".cafeca-public-assets-v1");
  const tag = data => createHmac("sha256", key).update("cafeca-public-assets-v1\0").update(origin).update("\0").update(data).digest();
  // Info: (20270102 - Luphia) 被拒絕時 Caloud 會啟回原容器。用該容器留下的相同兩版復原，不把被拒絕的候選變成前版。
  const local = join(root, ".next/.cafeca-active-assets");
  const saved = readHistory(local, tag);
  const [last, prior] = saved ?? readHistory(path, tag) ?? [];
  const same = JSON.stringify(last) === JSON.stringify(snapshot);
  check(!saved || same);
  const previous = same ? prior : last;
  const extra = new Map();
  let available = limit;
  for (const [name, encoded] of previous ?? []) {
    check(typeof name === "string" && chunk.test(name) && typeof encoded === "string");
    if (current.has(name)) {
      check(current.get(name) === encoded);
      continue;
    }
    const bytes = Buffer.from(encoded, "base64");
    check(bytes.length > 0 && bytes.length <= available && bytes.toString("base64") === encoded);
    extra.set(name, bytes);
    available -= bytes.length;
  }

  // Info: (20270102 - Luphia) 不覆蓋本版檔案，僅在容器自身的公開目錄補齊前一版。既有檔案也須逐位相符。
  for (const name of readdirSync(dir)) {
    if (!chunk.test(name) || current.has(name)) continue;
    check(extra.has(name) && file(join(dir, name), limit).equals(extra.get(name)));
    extra.delete(name);
  }
  const data = Buffer.from(JSON.stringify(previous ? [snapshot, previous] : [snapshot]));
  check(data.length + 32 <= limit * 3);
  const signed = Buffer.concat([tag(data), data]);
  if (!saved) install(local, signed, 0o600);
  for (const [name, bytes] of extra) install(join(dir, name), bytes, 0o444);
  install(path, signed, 0o600);
  return { current: current.size, added: extra.size };
}

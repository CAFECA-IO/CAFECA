import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync,
  realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const issuer = "https://a1txikal.caloud.tw";
export const hosts = ["rp-a-pilot.cafeca.io", "rp-b-pilot.cafeca.com.tw"];
export const expires = Date.parse("2027-01-04T17:11:00Z");
export const opaque = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const token = () => randomBytes(32).toString("base64url");
export const requireOk = value => { if (!value) throw new Error("PILOT_HOLD"); };

// Info: (20261229 - Luphia) 只有指定的試辦主機能接收機構設定。驗證環境僅提供不含資料的健康頁。
export function settings(env) {
  if (env.CALOUD_ENV !== "production") return null;
  const { RP_HOST: host, RP_GATE_DIGEST: digest, RP_WRAP: wrap } = env;
  requireOk(hosts.includes(host) && /^[0-9a-f]{64}$/.test(digest) && !/^0+$/.test(digest) &&
    /^[A-Za-z0-9]{32}$/.test(wrap) && new Set(wrap).size >= 10);
  return { host, issuer, label: hosts[0] === host ? "甲" : "乙", expires, digest, wrap };
}

export function gateDigest(host, code) {
  return createHash("sha256").update(JSON.stringify(["cafeca/rp/access/1", host, code])).digest("hex");
}

export function unlock(policy, code) {
  if (!opaque(code) || !timingSafeEqual(Buffer.from(policy.digest, "hex"),
    Buffer.from(gateDigest(policy.host, code), "hex"))) return null;
  // Info: (20261229 - Luphia) 兩個專案各有獨立包裝鑰。解封也需當站進入碼，明文只在有效工作階段中使用。
  return Buffer.from(hkdfSync("sha256", Buffer.from(policy.wrap), Buffer.from(code),
    Buffer.from("cafeca/rp/seal/1/" + policy.host), 32));
}

function checkFile(s) {
  requireOk(s.isFile() && s.nlink === 1 && s.uid === process.getuid() &&
    (s.mode & 0o777) === 0o600 && s.size > 28 && s.size <= 4096);
}

export function privateStore(folder, policy) {
  const parent = lstatSync(folder);
  requireOk(parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o777) === 0o700 &&
    realpathSync(folder) === folder);
  function file(name) {
    requireOk(["institution", "run", "packet"].includes(name));
    return join(folder, name + ".sealed");
  }
  const binding = name => Buffer.from(JSON.stringify(["cafeca/rp/1", policy.host, policy.issuer,
    policy.expires, policy.digest, name]));
  function read(name, key) {
    const path = file(name);
    let fd;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = fstatSync(fd);
      checkFile(stat);
      const bytes = readFileSync(fd);
      requireOk(bytes.length === stat.size);
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(binding(name));
      decipher.setAuthTag(bytes.subarray(-16));
      const clear = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
      try { return JSON.parse(clear.toString("utf8")); }
      finally { clear.fill(0); }
    } finally { closeSync(fd); }
  }
  function write(name, value, key) {
    const path = file(name);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(binding(name));
    const clear = Buffer.from(JSON.stringify(value));
    let payload;
    try { payload = Buffer.concat([iv, cipher.update(clear), cipher.final(), cipher.getAuthTag()]); }
    finally { clear.fill(0); }
    requireOk(payload.length <= 4096);
    // Info: (20261229 - Luphia) 先完成密文落盤，再以排他連結發布。第二個請求或還原後的舊結果都不能覆寫。
    const tmp = join(folder, ".pending-" + token());
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, payload);
      fsyncSync(fd);
      checkFile(fstatSync(fd));
      linkSync(tmp, path);
    } finally {
      closeSync(fd);
      unlinkSync(tmp);
    }
    const dir = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY);
    try { fsyncSync(dir); } finally { closeSync(dir); }
    requireOk(JSON.stringify(read(name, key)) === JSON.stringify(value));
  }
  return { read, write };
}

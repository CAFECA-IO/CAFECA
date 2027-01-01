import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import type { AgentSite } from "./borg-agent-client";

function check(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}

function derive(passphrase: string, salt: Buffer) {
  check([...passphrase].length >= 16 && passphrase.length <= 1024 && passphrase.trim() === passphrase, "BORG_PASSPHRASE_INVALID");
  return scryptSync(passphrase, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

// Info: (20270102 - Luphia) 每個來源與創世各用一個加密代理身分。禁止跟隨連結、覆寫、用錯站台或解鎖失敗後另建身分。
export async function agentKey(site: AgentSite, password: (fresh: boolean) => Promise<string>, create: boolean, home = homedir()) {
  const aad = Buffer.from(JSON.stringify(["cafeca-borg-agent-v1", site.origin, site.genesis]));
  const dir = join(home, ".cafeca-borg");
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const root = await lstat(dir);
  check(root.isDirectory() && !(root.mode & 0o077) && root.uid === process.getuid?.(), "BORG_DIRECTORY_PERMISSIONS");
  const path = join(dir, createHash("sha256").update(aad).digest("hex") + ".sealed");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (!file) {
    check(create, "BORG_AGENT_KEY_REQUIRED");
    const salt = randomBytes(32), iv = randomBytes(12);
    const key = derive(await password(true), salt);
    const source = Buffer.from(generatePrivateKey().slice(2), "hex");
    try {
      const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(aad);
      const encrypted = Buffer.concat([cipher.update(source), cipher.final()]);
      const output = await open(path, constants.O_CREAT | constants.O_WRONLY | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        await output.writeFile(Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]));
        await output.sync();
      } finally { await output.close(); }
      return privateKeyToAccount(("0x" + source.toString("hex")) as Hex);
    } finally { key.fill(0); source.fill(0); }
  }
  let bytes: Buffer;
  try {
    const st = await file.stat();
    check(st.isFile() && st.nlink === 1 && st.uid === root.uid && !(st.mode & 0o077) && st.size === 92, "BORG_AGENT_FILE_INVALID");
    bytes = await file.readFile();
  } finally { await file.close(); }
  const key = derive(await password(false), bytes.subarray(0, 32));
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(32, 44))
      .setAAD(aad).setAuthTag(bytes.subarray(44, 60));
    const plain = decipher.update(bytes.subarray(60));
    try {
      decipher.final();
      return privateKeyToAccount(("0x" + plain.toString("hex")) as Hex);
    } finally { plain.fill(0); }
  } finally { key.fill(0); }
}

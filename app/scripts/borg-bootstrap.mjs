import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const fileHash = "4db4c62f351798f2dc8cfc95f4e617bf2cee8838e941cb0dbc36efa18af1837f";
export const genesis = "0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c";
export const epoch = 14_400;
const trusted = new Map([
  [86_400, "0xac5fb929fad43146a98219845e3fcf14b95a2fc88fc5a99010148927198b137c"],
  [100_800, "0xf5171b465ec203d9fd4758468636fd5eacede3d12b5ad64a25ae03f81bdbd732"],
]);

export async function metadata(path, request) {
  const res = await request("https://borg-explorer.caloud.tw/api/" + path, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error("無法取得測試網公開檢查點");
  return res.json();
}

export async function networkStatus(request) {
  const info = await metadata("status", request);
  if (info.chainId !== 28222 || info.genesis !== genesis || info.epochSlots !== epoch ||
      !Number.isSafeInteger(info.finalized) || info.finalized < 86_400 || !Number.isSafeInteger(info.head?.number) || info.finalized > info.head.number)
    throw new Error("測試網識別或最終確認高度不符");
  return info;
}

/**
 * Info: (20261221 - Luphia)
 * 僅在建立新的同步設定卷時選擇檢查點。c054 保留最新兩份快照，超過初始固定高度後，
 * 由既定的 HTTPS 瀏覽器取得最近一次已確認的週期末區塊。可用離線核定的高度和雜湊取代自動選擇。
 */
export async function checkpoint(pin, request = fetch) {
  if (pin) {
    if (pin === "genesis") return pin;
    const number = Number(pin.split(":")[0]);
    if (!/^[1-9][0-9]*:0x[0-9a-f]{64}$/.test(pin) || !Number.isSafeInteger(number) || number % epoch !== 0)
      throw new Error("BORG_CHECKPOINT 必須指定週期末高度:0x雜湊或 genesis");
    return pin;
  }
  const info = await networkStatus(request);
  const number = Math.floor(info.finalized / epoch) * epoch;
  if (trusted.has(number)) return number + ":" + trusted.get(number);
  const block = await metadata("block/" + number, request);
  if (block.final !== true || block.number !== number || !/^0x[0-9a-f]{64}$/.test(block.hash))
    throw new Error("無法確認測試網週期末區塊");
  return number + ":" + block.hash;
}

export function publish(file, value) {
  writeFileSync(file + ".tmp", value, { mode: 0o644 });
  renameSync(file + ".tmp", file);
}

export async function prepareBorg(env, dir = "/app/borg-bootstrap") {
  if (env.CAFECA_BORG_NODE !== "1" || !["production", "staging"].includes(env.CALOUD_ENV)) return;
  const file = join(dir, "checkpoint");
  const content = readFileSync(new URL("./borg/genesis.json", import.meta.url));
  if (createHash("sha256").update(content).digest("hex") !== fileHash) throw new Error("BorgChain 創世檔不符");
  publish(join(dir, "genesis.json"), content);
  if (existsSync(file) && !env.BORG_CHECKPOINT) {
    const saved = readFileSync(file, "utf8").trim();
    if (!saved) throw new Error("同步起點不可為空");
    return checkpoint(saved);
  }
  for (;;) {
    try {
      const cp = await checkpoint(env.BORG_CHECKPOINT);
      publish(file, cp + "\n");
      console.info("[BORG] 首次同步起點", cp);
      return cp;
    } catch (err) {
      console.warn("[BORG] 等待有效的同步起點", err.message);
      if (env.BORG_CHECKPOINT) return;
      await delay(30_000, undefined, { ref: false });
    }
  }
}

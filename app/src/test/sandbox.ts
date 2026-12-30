import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Info: (20261230 - Luphia) 同一測試程序只註冊一次清理，保留每個案例的獨立目錄直到程序退出。
const sandboxDirs: string[] = [];

/**
 * Info: (20261211 - Luphia)
 * 測試用沙盒：在暫存資料夾建立獨立的 data/store.json，避免動到開發資料。
 * 必須在 import 任何 server 模組「之前」呼叫（store 在載入時決定檔案路徑），之後以動態 import 載入要測的模組。
 * 條款內容（content/）以符號連結沿用專案的檔案。
 */
export function sandbox(env: Record<string, string> = {}) {
  const root = path.resolve(import.meta.dirname, "../..");
  const dir = mkdtempSync(path.join(tmpdir(), "cafeca-test-"));
  if (sandboxDirs.length === 0) {
    process.once("exit", () => {
      for (const folder of sandboxDirs) rmSync(folder, { recursive: true, force: true });
    });
  }
  sandboxDirs.push(dir);
  symlinkSync(path.join(root, "content"), path.join(dir, "content"));
  process.chdir(dir);
  process.env.SESSION_SECRET ??= "test-secret-0123456789abcdef0123456789";
  Object.assign(process.env, env);
  return dir;
}

/** Info: (20261211 - Luphia) 隨機身分地址（測試用） */
export const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;

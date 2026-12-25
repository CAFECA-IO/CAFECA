import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "./http-error";

export const directoryMaintenance = new AsyncLocalStorage<boolean>();
export const dataRoot = () => join(/*turbopackIgnore: true*/ process.cwd(), "data");

// Info: (20261224 - Luphia) 單站只寫 data。舊版的停寫標記、未處理卷或掛載參數都要由維運人員離線確認，不能自動開站。
export function frozen(root = process.cwd(), env: Partial<NodeJS.ProcessEnv> = process.env) {
  try {
    if (env.CAFECA_STORAGE_LOCKED === "1") return true;
    if (Object.keys(env).some((k) => k.startsWith("CAFECA_MIGRATION_") && env[k])) return true;
    const file = (name: string) => join(/*turbopackIgnore: true*/ root, name);
    const stat = (name: string) => lstatSync(file(name), { throwIfNoEntry: false });
    const data = stat("data");
    if ((data && !data.isDirectory()) || stat("data/.migration-fence") || stat("data/.maintenance") ||
        (stat("data/.cafeca-directory.lock") && !directoryMaintenance.getStore())) return true;
    return ["migration-control", "data-next"].some((name) => {
      const dir = stat(name);
      return !!dir && (!dir.isDirectory() || readdirSync(file(name)).length > 0);
    });
  } catch {
    return true;
  }
}

// Info: (20261224 - Luphia) 在鎖定狀態啟動時未載入金鑰與合約。即使之後移除標記，當前程序仍須重啟才可服務。
export function startupLocked(root = process.cwd(), env: Partial<NodeJS.ProcessEnv> = process.env) {
  if (!frozen(root, env)) return false;
  env.CAFECA_STORAGE_LOCKED = "1";
  return true;
}

export function requireWritable() {
  if (frozen()) throw new HttpError(503, "STORAGE_LOCKED");
}

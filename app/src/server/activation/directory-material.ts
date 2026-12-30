import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { requireCondition } from "./trust";

export const materialNames = ["LOGIN_SIGNING_KEY", "CAFECA_IDENTITY_VAULT_KEY", "CAFECA_RECORD_SECRET"] as const;
export type Materials = Record<typeof materialNames[number], string>;
type Field = keyof Materials | "CAFECA_KEY_VERSION";
type Source = Readonly<Materials & { CAFECA_KEY_VERSION: string }>;
type Lookup = (field: Field) => string;

// Info: (20261227 - Luphia) 預檢只在自己的非同步工作中使用材料。不同 Next.js 路由只共用成功讀回後的取值函式，子程序不繼承明文。
const probe = new AsyncLocalStorage<Source>();
const slot = Symbol.for("CAFECA/pilot-directory/v1");
const runtime = globalThis as typeof globalThis & { [slot]?: Lookup };

export function directoryValue(field: Field) {
  const candidate = probe.getStore();
  if (candidate) return candidate[field];
  if (runtime[slot]) return runtime[slot](field);
  return process.env.CAFECA_PILOT_SUPPLY ? undefined : process.env[field];
}

export function withDirectoryMaterial<T>(source: Source, use: () => Promise<T>) {
  return probe.run(source, use);
}

export function publishDirectoryMaterial(source: Source, expires: number) {
  const { CAFECA_RELEASE: release, CALOUD_COMMIT: commit, CAFECA_STATION: site } = process.env;
  const { CAFECA_WEBSITE_POLICY: policy, CALOUD_BRANCH: branch } = process.env;
  const get: Lookup = field => {
    const e = process.env;
    requireCondition(e.CAFECA_PILOT_SUPPLY === "sealed-v1" && e.CALOUD_ENV === "production" &&
      e.CAFECA_STORAGE_LOCKED !== "1" && e.CAFECA_STATION === site && e.CALOUD_COMMIT === commit &&
      e.CAFECA_WEBSITE_POLICY === policy && e.CALOUD_BRANCH === branch &&
      e.CAFECA_RELEASE === release && Date.now() < expires, "PILOT_SUPPLY_UNAVAILABLE", 503);
    return source[field];
  };
  Object.defineProperty(runtime, slot, { value: get, configurable: true });
}

export function clearDirectoryMaterial() {
  delete runtime[slot];
}

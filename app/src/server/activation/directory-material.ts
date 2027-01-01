import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Store } from "../store";
import type { Release } from "./approval";
import { requireCondition } from "./trust";

export const materialNames = ["LOGIN_SIGNING_KEY", "CAFECA_IDENTITY_VAULT_KEY", "CAFECA_RECORD_SECRET"] as const;
export type Materials = Record<typeof materialNames[number], string>;
type Field = keyof Materials | "CAFECA_KEY_VERSION";
type Source = Readonly<Materials & { CAFECA_KEY_VERSION: string }>;
type Lookup = { read: (field: Field) => string; registration?: (s: Store) => boolean; borg?: (s: Store) => Release };

// Info: (20261227 - Luphia) 預檢只在自己的非同步工作中使用材料。不同 Next.js 路由只共用成功讀回後的取值函式，子程序不繼承明文。
const probe = new AsyncLocalStorage<Source>();
const slot = Symbol.for("CAFECA/pilot-directory/v1");
const runtime = globalThis as typeof globalThis & { [slot]?: Lookup };

export function directoryValue(field: Field) {
  const candidate = probe.getStore();
  if (candidate) return candidate[field];
  if (runtime[slot]) return runtime[slot].read(field);
  return process.env.CAFECA_PILOT_SUPPLY ? undefined : process.env[field];
}

export function withDirectoryMaterial<T>(source: Source, use: () => Promise<T>) {
  return probe.run(source, use);
}

// Info: (20261231 - Luphia) 只在開機驗章與目錄讀回完成後提供試辦註冊判斷。各路由不能靠解析環境變數自行開放。
export function websiteRegistrationAllowed(s: Store) {
  return runtime[slot]?.registration?.(s) === true;
}

// Info: (20270102 - Luphia) 舊發布只供比對名冊、既有工廠及收款席位。BORG 營運另有獨立授權，不延長原部署權。
export function websiteBorgSource(s: Store) {
  const binding = runtime[slot]?.borg;
  requireCondition(binding, "BORG_WEBSITE_REQUIRED", 403);
  return binding(s);
}

export function publishDirectoryMaterial(source: Source, expires: number, registration?: (s: Store) => boolean,
  borg?: (s: Store) => Release) {
  const { CAFECA_RELEASE: release, CALOUD_COMMIT: commit, CAFECA_STATION: site } = process.env;
  const { CAFECA_WEBSITE_POLICY: policy, CALOUD_BRANCH: branch } = process.env;
  const check = () => {
    const e = process.env;
    requireCondition(e.CAFECA_PILOT_SUPPLY === "sealed-v1" && e.CALOUD_ENV === "production" &&
      e.CAFECA_STORAGE_LOCKED !== "1" && e.CAFECA_STATION === site && e.CALOUD_COMMIT === commit &&
      e.CAFECA_WEBSITE_POLICY === policy && e.CALOUD_BRANCH === branch &&
      e.CAFECA_RELEASE === release && Date.now() < expires, "PILOT_SUPPLY_UNAVAILABLE", 503);
  };
  const access: Lookup = {
    read(field) { check(); return source[field]; },
    registration: registration && (s => { check(); return registration(s); }),
    borg: borg && (s => { check(); return borg(s); }),
  };
  Object.defineProperty(runtime, slot, { value: Object.freeze(access), configurable: true });
}

export function clearDirectoryMaterial() {
  delete runtime[slot];
}

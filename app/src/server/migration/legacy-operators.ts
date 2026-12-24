import "server-only";
import { keccak256, toHex, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import type { AgentRecord, Store } from "../store";
import { rehearsalMaterial } from "./continuity";
import { check, origin, validId, type Pair } from "./model";

const fields = new Set(["name", "owner", "operator", "salt", "channel", "createdAt", "log"]);
const address = (value: unknown) => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const reference = (record: AgentRecord) => origin + "#" + record.operator.toLowerCase();

function validateRecord(id: string, a: AgentRecord, keyField: string) {
  check(
    validId(id) &&
      a &&
      typeof a === "object" &&
      !Array.isArray(a) &&
      Object.keys(a).every((k) => k === keyField || fields.has(k)) &&
      Object.hasOwn(a, keyField) &&
      typeof a.name === "string" &&
      a.name.trim() &&
      address(a.owner) &&
      address(a.operator) &&
      (a.channel === undefined || address(a.channel)) &&
      a.salt === keccak256(toHex("agent|" + id)) &&
      positive(a.createdAt) &&
      Array.isArray(a.log) &&
      a.log.every(
        (item) =>
          item &&
          Object.keys(item).every((k) => ["ts", "text", "tx"].includes(k)) &&
          positive(item.ts) &&
          typeof item.text === "string" &&
          (item.tx === undefined || (typeof item.tx === "string" && /^0x[0-9a-f]{64}$/i.test(item.tx))),
      ),
    "OPERATOR_RECORD_INVALID",
  );
}

function localAddress(value: string) {
  try {
    return privateKeyToAddress(value as Hex);
  } catch {
    // Info: (20261221 - Luphia) 不將金鑰函式庫的輸入、錯誤或堆疊寫入移交紀錄。
    check(false, "OPERATOR_KEY_MISMATCH");
  }
}

// Info: (20261221 - Luphia) 只處理記憶體中的副本。一般配對、未配對及正式移交均拒絕私鑰和演練專用參照。
export function prepareOperators(store: Store, pair?: Pair) {
  if (!Object.keys(store.agents).length) return 0;
  check(pair?.rehearsalOnly === true && pair.expires > Date.now(), "OPERATOR_KEY_IN_STORE");
  return projectOperators(store, pair.side);
}

// Info: (20261222 - Luphia) 專供離線核對副本，拒絕混合來源私鑰及既有演練參照。
export function isolateOperators(store: Store, protectedValues: string[]) {
  const side = Object.values(store.agents).some((a) => Object.hasOwn(a, "operatorKey")) ? "source" : "target";
  return projectOperators(store, side, protectedValues);
}

function projectOperators(store: Store, side: Pair["side"], protectedValues?: string[]) {
  const records = Object.entries(store.agents);
  const keys = new Set<string>();
  const references = new Set<string>();
  for (const [id, a] of records) {
    if (side === "target") {
      check(a && !Object.hasOwn(a, "operatorKey"), "OPERATOR_KEY_IN_STORE");
      validateRecord(id, a, "operatorKeyRef");
      check(a.operatorKeyRef === reference(a) && !references.has(a.operatorKeyRef), "OPERATOR_REFERENCE_INVALID");
      references.add(a.operatorKeyRef);
      continue;
    }
    check(side === "source", "WRONG_ENVIRONMENT");
    validateRecord(id, a, "operatorKey");
    const { operatorKey, ...publicData } = a;
    check(
      typeof operatorKey === "string" &&
        /^0x[0-9a-f]{64}$/i.test(operatorKey) &&
        localAddress(operatorKey).toLowerCase() === a.operator.toLowerCase(),
      "OPERATOR_KEY_MISMATCH",
    );
    const hex = operatorKey.slice(2).toLowerCase();
    check(!keys.has(hex), "OPERATOR_KEY_MISMATCH");
    keys.add(hex);
    store.agents[id] = { ...publicData, operatorKeyRef: reference(a) };
  }
  if (keys.size) {
    // Info: (20261221 - Luphia) 若同一把舊金鑰也出現在其他紀錄或送驗設定，整次作業停止，不改寫原始檔案。
    const snapshot = JSON.stringify(store).toLowerCase();
    const services = JSON.stringify(protectedValues ?? rehearsalMaterial(process.env)).toLowerCase();
    for (const key of keys) check(!snapshot.includes(key) && !services.includes(key), "OPERATOR_KEY_REUSED");
  }
  return records.length;
}

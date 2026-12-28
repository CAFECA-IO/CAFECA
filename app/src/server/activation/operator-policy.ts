import "server-only";
import type { Staff } from "../store";
import type { Release } from "./approval";
import { digestPattern, hashOf, requireCondition } from "./trust";

export type OperatorKeys = Record<string, string[]>;

// Info: (20261228 - Luphia) 管理員人數不決定核准方式。新名冊明確綁定每個人自己的兩把以上憑證，舊發布不能因人員離職自動降級。
export function checkOperatorKeys(operators: unknown, keys: unknown): asserts keys is OperatorKeys {
  requireCondition(Array.isArray(operators) && operators.length >= 1 && operators.length <= 32 &&
    operators.every(x => typeof x === "string" && digestPattern.test(x)) && new Set(operators).size === operators.length &&
    keys && typeof keys === "object" && !Array.isArray(keys) && Object.keys(keys).length === operators.length,
  "OPERATOR_ROSTER_INVALID");
  const used = new Set<string>();
  for (const id of operators) {
    const pins = (keys as OperatorKeys)[id];
    requireCondition(Object.hasOwn(keys, id) && Array.isArray(pins) && pins.length >= 2 && pins.length <= 32 &&
      pins.every((pin, i) => typeof pin === "string" && digestPattern.test(pin) && (!i || pin > pins[i - 1]) &&
        !used.has(pin)), "OPERATOR_ROSTER_INVALID");
    for (const pin of pins) used.add(pin);
  }
}

export function operatorKeyPins(st: Staff) {
  const keys = st.passkeys.filter(k => k.verifiedAt && k.publicKey);
  const pins = keys.map(k => hashOf(k.credentialId)).sort();
  if (new Set(keys.map(k => k.qx.toLowerCase() + k.qy.toLowerCase())).size !== pins.length ||
      new Set(pins).size !== pins.length || pins.length !== st.passkeys.length) return [];
  return pins;
}

export const confirmationKeys = (r: Release, fingerprint: string) =>
  r.pilot?.credentials ?? r.operatorKeys?.[fingerprint];

export function personalOperator(r: Release, staff: Staff, fingerprint: string) {
  const expected = r.operatorKeys?.[fingerprint];
  return !!expected && expected.length >= 2 && staff.active && staff.roles.includes("admin") &&
    r.operators.includes(fingerprint) && hashOf(operatorKeyPins(staff)) === hashOf(expected);
}

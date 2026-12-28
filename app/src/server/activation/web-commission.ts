import "server-only";
import type { Release } from "./approval";
import type { PlanScope } from "./pilot";
import { exact, hashOf, requireCondition } from "./trust";
import { sealGovernance, type Governance, type Recipient } from "./web-authority";
import { checkMandate, type DevicePin, type WebMandate } from "./web-mandate";

// Info: (20261228 - Luphia) 只在一次性發布流程封裝六項操作。資料不能指定額外方法、另一個付款帳戶或自訂交易。
export type CommissionInput = {
  operator: string; devices: DevicePin[]; recipient: Recipient; plan: PlanScope; expires: number;
};
export async function prepareCommission(r: Release, input: CommissionInput, signatures: Governance) {
  exact(input, "operator devices recipient plan expires");
  const { operator, devices, plan, expires, recipient: target } = input;
  exact(target, "signer recipient publicKey");
  const { signer, recipient, publicKey } = target;
  requireCondition(typeof publicKey === "string" && /^[\w-]{400,800}$/.test(publicKey), "WEB_RECIPIENT");
  const draft = checkMandate({ v: 1, anchor: r.anchor, release: hashOf(r), operator, devices, plan,
    signer, recipient, governance: hashOf(signatures), envelope: hashOf("pending"), issued: Date.now(), expires }, r);
  const sealed = await sealGovernance(r, draft, publicKey, signatures);
  const body: WebMandate = { ...draft, envelope: hashOf(sealed) };
  return { body: checkMandate(body, r), sealed };
}

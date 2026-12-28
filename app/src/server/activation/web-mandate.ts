import "server-only";
import { setTimeout as wait } from "node:timers/promises";
import type { Staff } from "../store";
import { BORG_NODE } from "../borg-node";
import type { Release } from "./approval";
import { confirmationKeys, operatorKeyPins } from "./operator-policy";
import { planPin, plans, type PlanScope } from "./pilot";
import { canonicalKey, certified, digestPattern, exact, hashOf, preapprovedKey, requireCondition,
  station, webDeployment, withinWindow, type Certificate } from "./trust";
import { grantFile, inbox, readEntry } from "./web-files";

// Info: (20261228 - Luphia) 程序管道可能比容器校時誤差更快。只能等到本機時間真的到達簽發時間，不能放寬授權期限。
export async function awaitIssued(issued: unknown) {
  requireCondition(typeof issued === "number" && Number.isSafeInteger(issued) && issued > 0, "WEB_CLOCK");
  const delta = issued - Date.now();
  requireCondition(delta <= 1000, "WEB_CLOCK");
  if (delta > 0) await wait(delta + 1);
  requireCondition(issued <= Date.now(), "WEB_CLOCK");
}

export type Batch = "wallet" | "owner";
export type DevicePin = { key: string; point: string };
export type Delegate = { signer: string; recipient: string };
export type WebMandate = Delegate & {
  v: 1; anchor: string; release: string; operator: string; devices: DevicePin[];
  plan: PlanScope; governance: string; envelope: string; issued: number; expires: number;
};
export type Mandate = Certificate<WebMandate>;
export const signingPurpose = "web-mandate-v1";
export const webPurpose = (action: string) => "web-v1/" + action;
export const day = 86_400_000;

export function deviceList(st: Staff): DevicePin[] {
  const pins = operatorKeyPins(st);
  requireCondition(pins.length >= 2 && pins.length <= 32, "WEB_DEVICES");
  return pins.map(key => {
    const pub = st.passkeys.find(k => hashOf(k.credentialId) === key)!;
    return { key, point: hashOf([pub.qx.toLowerCase(), pub.qy.toLowerCase()]) };
  });
}

export const grantAuthorities = () => [preapprovedKey("CONTRACT"), preapprovedKey("WORKER"), ...station().custodians];

// Info: (20261228 - Luphia) 每份授權只對應一個站台、一版發布、一名操作者及兩個完整程式。試辦仍須逐位元符合原核准計畫。
export function checkMandate(m: WebMandate, r: Release) {
  exact(m, "v anchor release operator devices plan signer recipient governance envelope issued expires");
  const site = station();
  const credentials = confirmationKeys(r, m.operator);
  requireCondition(webDeployment() && site.environment === "production" && m.v === 1 && m.anchor === r.anchor &&
    m.release === hashOf(r) && r.operators.includes(m.operator) && credentials &&
    (r.pilot ? site.purpose === "pilot" : site.purpose === "service" && !!r.operatorKeys) &&
    m.issued >= r.issued && m.expires <= r.expires && withinWindow(m.issued, m.expires, 7 * day),
  "WEB_MANDATE_MISMATCH");
  canonicalKey(m.signer);
  requireCondition(![...grantAuthorities(), preapprovedKey("ACCEPTANCE")].includes(m.signer) &&
    [m.recipient, m.governance, m.envelope].every(x => typeof x === "string" && digestPattern.test(x) && !/^0+$/.test(x)),
  "WEB_AUTHORITY_MISMATCH");
  requireCondition(Array.isArray(m.devices) && m.devices.length === credentials.length &&
    m.devices.every((device, i) => {
      exact(device, "key point");
      return device.key === credentials[i] && typeof device.point === "string" && digestPattern.test(device.point);
    }) && new Set(m.devices.map(d => d.point)).size === credentials.length, "WEB_DEVICES");
  const p = m.plan;
  exact(p, "chainId genesis wallet owner" + (r.pilot?.mining ? " mining" : ""));
  requireCondition(p.chainId === BORG_NODE.chainId && p.genesis === BORG_NODE.genesis &&
    /^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.genesis) && (!r.pilot || (planPin(p) === planPin(r.pilot) &&
      hashOf(p.mining ?? null) === hashOf(r.pilot.mining ?? null))), "WEB_CHAIN_MISMATCH");
  const { wallet, owner } = plans(p);
  requireCondition(wallet.plan.nonce === 0 && owner.plan.nonce === 29 && wallet.steps.filter(s => s.council).length === 6 &&
    [wallet, owner].every(b => BigInt(b.plan.maxFee) <= 30_000_000n && BigInt(b.plan.priority) <= 10_000_000n),
  "WEB_PLAN_MISMATCH");
  return m;
}

export function verifyMandate(certificate: unknown, r: Release) {
  return checkMandate(certified<WebMandate>(signingPurpose, certificate, grantAuthorities()), r);
}

export function mandate(r: Release) {
  const doc = readEntry<Mandate>(inbox(), grantFile(r));
  requireCondition(doc, "WEB_NOT_PROVISIONED", 503);
  return verifyMandate(doc, r);
}

export function executionPlan(r: Release) {
  return webDeployment() ? mandate(r).plan : r.pilot;
}

// Info: (20261228 - Luphia) 派送端和網站各自核對原授權。委派簽章不能用於其他種類的站台操作。
export function deploymentCertificate<T extends { anchor: string; release: string; issued: number; expires: number }>(
  purpose: "deployment" | "contracts" | "owner" | "dispatch", input: unknown, r: Release,
) {
  if (!webDeployment()) return certified<T>(purpose, input, purpose === "dispatch" ?
    [preapprovedKey("WORKER"), ...station().custodians] : [preapprovedKey("CONTRACT")]);
  const m = mandate(r);
  const body = certified<T>(webPurpose(purpose), input, [m.signer]);
  requireCondition(body.anchor === m.anchor && body.release === m.release && body.issued >= m.issued &&
    body.expires <= m.expires, "WEB_BINDING");
  return body;
}

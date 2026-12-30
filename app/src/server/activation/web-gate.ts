import "server-only";
import { hashOf, requireCondition, webDeployment } from "./trust";
import { decisionValid, operatorFingerprint, release, type Release } from "./approval";
import { personalOperator } from "./operator-policy";
import { loaded } from "./contracts";
import { planPin, verifySoloRoster } from "./pilot";
import { deviceList, mandate, type Batch, type WebMandate } from "./web-mandate";
import type { WorkOrder } from "./deployment";
import { outbox, readEntry, writeEntry } from "./web-files";
import { verifyAudit } from "../audit";
import { frozen } from "../data-root";
import { read, type Store } from "../store";
import { websiteOnly } from "./website-policy";

export type Gate = { scope: string; at: number; stage: Batch | "readback" | "complete" | "stopped"; order: WorkOrder | null };
const file = "gate.json";

export function siteGate(s: Store, r: Release, m: WebMandate): Gate {
  const a = s.activation;
  requireCondition(!frozen() && !process.env.CAFECA_ADMIN_SETUP && !process.env.CAFECA_ADMIN_RECOVERY &&
    !process.env.DEPLOYER_PRIVATE_KEY && a?.claimed && !a.recovery?.active && !a.audit?.length &&
    a.directory?.installed && s.federation && (!a.pilotPlans || a.pilotPlans === planPin(m.plan)), "WEB_STATION");
  const member = Object.values(s.staff ?? {}).find(st => operatorFingerprint(st) === m.operator);
  requireCondition(member && hashOf(deviceList(member)) === hashOf(m.devices), "WEB_OPERATOR");
  if (r.pilot) verifySoloRoster(s, r, member);
  else requireCondition(personalOperator(r, member, m.operator), "WEB_OPERATOR");
  let stage: Gate["stage"] = "wallet";
  if (a.contracts) {
    const current = a.contracts.current;
    if (!current.confirmed || current.confirmed.release !== m.release) stage = "readback";
    else {
      loaded(s);
      stage = "owner";
      if (a.owner) {
        decisionValid(s, a.owner.decision, r);
        stage = "complete";
      }
    }
  }
  const order = a.order?.request.body.plan.kind === stage ? a.order : null;
  if (order) decisionValid(s, order.decision, r);
  return { stage, scope: hashOf(m), at: Date.now(), order };
}

// Info: (20261228 - Luphia) 簽署與每次派送都要重新讀取短效狀態。網站斷線、停寫或管理權異動後不得繼續派送。
export function gate(m: WebMandate, order?: WorkOrder) {
  const row = readEntry<Gate>(outbox(), file);
  const now = Date.now();
  requireCondition(row && row.scope === hashOf(m) && Number.isSafeInteger(row.at) && row.at <= now + 1000 &&
    now - row.at < 18_000 && ["wallet", "owner", "readback", "complete"].includes(row.stage) &&
    (!order || (row.stage === order.request.body.plan.kind && hashOf(row.order) === hashOf(order))), "WEB_STATION");
  return row;
}

let finished = false;
let publishing: Promise<void> = Promise.resolve();
export function publishGate() {
  if (websiteOnly() || !webDeployment()) return Promise.resolve();
  publishing = publishing.then(async () => {
    const r = release(), m = mandate(r);
    const s = await read();
    requireCondition((await verifyAudit()).ok && r.expires > Date.now(), "WEB_STATION");
    const row = siteGate(s, r, m);
    writeEntry(outbox(), file, row);
    finished = row.stage === "complete";
  }).catch(() => {
    finished = false;
    try { writeEntry(outbox(), file, { at: Date.now(), stage: "stopped", scope: "", order: null }); }
    catch { /* Info: (20261228 - Luphia) 無法更新時，舊的站台證明也會在 18 秒內失效。 */ }
  });
  return publishing;
}

export function startGate() {
  if (websiteOnly() || !webDeployment() || process.env.CALOUD_ENV !== "production") return;
  const tick = () => {
    void publishGate().finally(() => {
      if (!finished) setTimeout(tick, 4000).unref();
    });
  };
  tick();
}

import "server-only";
import type { Staff, Store } from "../store";
import { update } from "../store";
import { frozen } from "../data-root";
import { operatorFingerprint, release, type Release } from "./approval";
import { currentApprover, type StaffIntent } from "./intent";
import { randomToken } from "./passkey";
import { verifySoloRoster } from "./pilot";
import { exact, hashOf, requireCondition, webDeployment } from "./trust";
import { grantFile, inbox, outbox, readEntry } from "./web-files";

// Info: (20261228 - Luphia) 只在試辦站尚未委派交易時驗證兩把憑證。記憶體只保留本輪識別及憑證摘要，重啟即失效。
type Check = { release: string; id: string; first: string; expires: number; complete: boolean };
const memory = globalThis as typeof globalThis & { __deploymentKeyCheck?: Check };
const changed = "驗證狀態已變更，請重新檢查進度";
const lifetime = 300_000;

function checkStation(s: Store, actor: Staff, r: Release) {
  const a = s.activation;
  requireCondition(webDeployment() && r.pilot && r.expires > Date.now() && !frozen() &&
    !process.env.CAFECA_ADMIN_SETUP && !process.env.CAFECA_ADMIN_RECOVERY && !process.env.DEPLOYER_PRIVATE_KEY &&
    a?.directory?.installed && s.federation && !a.audit?.length && !a.order && !a.contracts && !a.owner &&
    !Object.values(a.pending ?? {}).some(p => p.expires > Date.now()) && r.operators[0] === operatorFingerprint(actor),
  changed, 409);
  verifySoloRoster(s, r, actor);
  requireCondition(!readEntry(inbox(), grantFile(r)) && !readEntry(outbox(), "propose.json") &&
    !readEntry(outbox(), "confirm.json"), changed, 409);
}

function current(pin: string) {
  const row = memory.__deploymentKeyCheck;
  return row && row.release === pin && row.expires > Date.now() ? row : null;
}

export function rehearsalStatus(s: Store, actor: Staff, r: Release) {
  checkStation(s, actor, r);
  const pin = hashOf(r);
  const row = current(pin);
  return { release: pin, id: row?.id ?? null, complete: !!row?.complete, expires: row?.expires ?? null };
}

export function rehearsalExclusion(raw: Record<string, unknown>, actor: Staff) {
  exact(raw, "action release id");
  const r = release();
  requireCondition(raw.action === "check-keys" && webDeployment() && r.pilot && hashOf(r) === raw.release &&
    r.operators[0] === operatorFingerprint(actor), changed, 409);
  const row = current(hashOf(r));
  requireCondition(!row?.complete && raw.id === (row?.id ?? null), changed, 409);
  return row?.first;
}

// Info: (20261228 - Luphia) 挑戰只有 check-keys、發布摘要和本輪識別，與派送端要求的 deploy 工單完全分離。只更新正常 WebAuthn 計數。
export async function checkDeploymentKeys(intent: StaffIntent, raw: Record<string, unknown>) {
  const next = await update(async s => {
    const actor = s.staff?.[intent.staff.id];
    requireCondition(actor, changed, 403);
    const r = release();
    checkStation(s, actor, r);
    const first = rehearsalExclusion(raw, actor);
    await currentApprover(s, intent, "activation", raw);
    const key = hashOf(intent.proof.credentialId);
    requireCondition(r.pilot?.credentials.includes(key) && key !== first, "請使用另一把已驗證的 Passkey", 403);
    checkStation(s, actor, r);
    rehearsalExclusion(raw, actor);
    return { release: hashOf(r), first: first ?? key, complete: !!first, id: randomToken(),
      expires: Math.min(r.expires, Date.now() + lifetime) };
  });
  memory.__deploymentKeyCheck = next;
  return { verified: next.complete ? 2 : 1, transactions: 0 };
}

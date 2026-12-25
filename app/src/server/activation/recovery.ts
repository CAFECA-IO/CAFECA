import "server-only";
import { read, update } from "../store";
import { controlRecord } from "./control";
import { certified, decodeSetting, digestPattern, exact, hashOf, requireCondition, station, withinWindow } from "./trust";

type Recovery = {
  anchor: string; snapshot: string; target: string; serial: string; restore: string;
  verified: "restore-and-replace-staff-key"; issued: number; expires: number; digest: string;
};

// Info: (20261225 - Luphia) 保管人只能復原既有管理員。復原啟動時註銷全部後台工作階段及未結邀請，直到新裝置通過試登入。
export async function startRecovery() {
  const input = process.env.CAFECA_ADMIN_RECOVERY;
  if (!input || process.env.CALOUD_ENV === "verify") return;
  const site = station();
  const record = controlRecord();
  const g = certified<Recovery>("recovery", decodeSetting(input), site.custodians);
  exact(g, "anchor snapshot target serial restore verified issued expires digest");
  requireCondition(record.claimed && g.anchor === record.anchor && /^[a-f0-9]{32}$/.test(g.serial) &&
    g.verified === "restore-and-replace-staff-key" && [g.restore, g.snapshot, g.digest].every(x => typeof x === "string" && digestPattern.test(x)),
  "RECOVERY_INVALID", 503);
  if ((await read()).activation?.recovery?.serial === g.serial) return;
  await update(s => {
    const target = s.staff?.[g.target];
    requireCondition(s.activation && !s.activation.audit?.length && hashOf(s) === g.snapshot && target && target.id === g.target &&
      target.roles.includes("admin") && withinWindow(g.issued, g.expires, 900_000), "RECOVERY_WRONG_SNAPSHOT", 503);
    for (const st of Object.values(s.staff ?? {})) st.sessionVersion = (st.sessionVersion ?? 0) + 1;
    s.staffInvites = { [g.digest]: {
      name: target.name, roles: target.roles, staffId: target.id, by: "custodians", origin: site.origin,
      exp: g.expires, used: false, recovery: g.serial,
    } };
    s.activation.recovery = { serial: g.serial, target: target.id, active: true };
    s.activation.audit = [{ operation: g.serial, staff: target.id, action: "staff.recovery.authorized", at: Date.now() }];
  });
}

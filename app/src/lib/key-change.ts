import { fingerprint } from "./authorization";

export type Enrollment = { qx: string; qy: string; rpIdHash: string; name: string; exp: number };
export type PairSession = { id: string; exp: number };

// Info: (20261224 - Luphia) 新裝置證明持有新憑證，現有裝置另行核准授權。兩份簽章對應同一配對及公鑰。
export function enrollmentDigest(origin: string, id: string, p: Enrollment, credentialId: string) {
  return fingerprint(["CAFECA new device v1", origin, id, p.exp, p.qx, p.qy, p.rpIdHash, p.name, credentialId]);
}

export function addKeyFields(id: string, p: Enrollment) {
  return { id, qx: p.qx, qy: p.qy, rpIdHash: p.rpIdHash, name: p.name, exp: String(p.exp) };
}

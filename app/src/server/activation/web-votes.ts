import "server-only";
import type { Staff } from "../store";
import type { WorkOrder } from "./deployment";
import { type StaffIntent, webAction } from "./intent";
import { staffChallenge, verifyStaffProof } from "./passkey";
import { digestPattern, exact, hashOf, requireCondition, station } from "./trust";
import { outbox, readEntry, writeEntry } from "./web-files";
import type { WebMandate } from "./web-mandate";

type Vote = {
  at: number; nonce: string; sessionPin: string; version: number | null;
  qx: string; qy: string; clientDataJSON: string; authenticatorData: string; signature: string;
};
export type Votes = [Vote, Vote];

// Info: (20261228 - Luphia) 只在隔離卷保留當批已消耗的 WebAuthn 證明。發送端不取得 Cookie、工作階段識別、credentialId 或 userHandle。
export function saveVote(intent: StaffIntent, staff: Staff, at: number, second: boolean) {
  const { authenticatorData, clientDataJSON, signature, credentialId } = intent.proof;
  const k = staff.passkeys.find(x => x.credentialId === credentialId);
  requireCondition(k?.verifiedAt && k.publicKey, "WEB_DEVICES");
  const vote: Vote = { at, nonce: intent.nonce, sessionPin: hashOf(intent.session), version: staff.sessionVersion ?? null,
    qx: k.qx.toLowerCase(), qy: k.qy.toLowerCase(), clientDataJSON, authenticatorData, signature };
  writeEntry(outbox(), second ? "confirm.json" : "propose.json", vote);
}

export function loadVotes(): Votes {
  const a = readEntry<Vote>(outbox(), "propose.json"), b = readEntry<Vote>(outbox(), "confirm.json");
  requireCondition(a && b, "WEB_PROOF_REQUIRED");
  return [a, b];
}

// Info: (20261228 - Luphia) 簽署端從具名工單重建兩次不同的挑戰並驗證裝置簽章。伺服器提供的核准旗標不足以動用錢包。
export async function verifyVotes(m: WebMandate, order: WorkOrder, votes: Votes) {
  const d = order.decision, origin = station().origin;
  requireCondition(Array.isArray(votes) && votes.length === 2 && d.release === m.release && d.operator === m.operator &&
    d.operator === d.reviewer && d.author === d.approver && d.key !== d.confirmationKey &&
    d.topic === "deploy" && d.candidate === hashOf(order.request) && d.issued >= m.issued && d.approved <= Date.now() &&
    d.approved < d.expires && d.expires <= m.expires && d.approved >= d.issued && d.expires - d.issued <= 300_000 &&
    votes[0]?.nonce !== votes[1]?.nonce && votes[0]?.version === votes[1]?.version, "WEB_PROOF_REQUIRED");
  for (const [i, v] of votes.entries()) {
    exact(v, "at nonce sessionPin version qx qy clientDataJSON authenticatorData signature");
    const pin = (i ? d.confirmationKey : d.key)!;
    const time = i ? d.approved : d.issued;
    requireCondition(Number.isSafeInteger(v.at) && v.at >= (i ? d.issued : order.request.body.issued) &&
      v.at <= time && time - v.at < 300_000 && typeof v.nonce === "string" && /^[\w-]{43}$/.test(v.nonce) &&
      digestPattern.test(v.sessionPin) && (v.version === null || Number.isSafeInteger(v.version)) &&
      /^0x[0-9a-f]{64}$/.test(v.qx) && /^0x[0-9a-f]{64}$/.test(v.qy) &&
      m.devices.some(k => k.key === pin && k.point === hashOf([v.qx, v.qy])), "WEB_PROOF_MISMATCH");
    const payload = { topic: "deploy", candidate: order.request, base: d.base, reason: d.reason, proposal: i ? d.id : null };
    const challenge = staffChallenge(origin, webAction(v.sessionPin, origin, payload), d.author, v.version ?? undefined, v.at, v.nonce);
    // Info: (20261228 - Luphia) 只用憑證摘要當本機驗證物件的識別。原始計數器由網站在交易鎖內驗證並更新。
    const credentialId = Buffer.from(pin, "hex").toString("base64url");
    await verifyStaffProof({ credentialId, qx: v.qx, qy: v.qy, addedAt: v.at, label: "" },
      { credentialId, authenticatorData: v.authenticatorData, clientDataJSON: v.clientDataJSON, signature: v.signature }, origin, challenge);
  }
}

import { getAddress, isHex, type Hex } from "viem";
import { keyChangeHash, type KeyChange } from "@/lib/key-change";
import { handle, HttpError, requireSession } from "@/server/session";
import { verifyAccountSignature, SIGNATURE_ERROR } from "@/server/passkey-auth/account-signature";
import { applyKeyChange, rootKeyIdOf } from "@/server/passkey-auth/identities";
import { update } from "@/server/store";
import { writeAudit } from "@/server/audit";

/**
 * Info: (20261207 - Luphia)
 * 裝置金鑰變更（資料庫為準，不需要區塊鏈；docs/identity-continuity-plan.md 第 3 階段）
 *   POST { action: "add" | "remove", keyId, expires, signature, key? }
 *   signature：身分現有裝置金鑰對 keyChangeMessage 的 EIP-191 簽章（encode1271 格式）。
 * 新增的裝置立即可以登入；錢包合約（鏈上 Keyring）由使用者之後同步。
 */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json()) as {
    action?: string;
    keyId?: Hex;
    expires?: number;
    signature?: Hex;
    key?: { qx: Hex; qy: Hex; rpIdHash: Hex; label?: string; credentialId?: string };
  };
  if (b.action !== "add" && b.action !== "remove") throw new HttpError(400, "未知的動作");
  if (!b.keyId || !isHex(b.keyId) || b.keyId.length !== 66) throw new HttpError(400, "金鑰格式錯誤");
  if (!b.signature || !isHex(b.signature)) throw new HttpError(400, "缺少簽章");
  const now = Math.floor(Date.now() / 1000);
  if (!b.expires || b.expires < now || b.expires > now + 600) throw new HttpError(400, "同意已過期，請再試一次");
  if (b.action === "add") {
    const k = b.key;
    if (!k || !isHex(k.qx) || !isHex(k.qy) || !isHex(k.rpIdHash) || k.qx.length !== 66 || k.qy.length !== 66) throw new HttpError(400, "缺少新裝置的公鑰");
    if (rootKeyIdOf(k.qx, k.qy).toLowerCase() !== b.keyId.toLowerCase()) throw new HttpError(400, "金鑰與 keyId 不符");
  }

  const change: KeyChange = { identity: getAddress(me), action: b.action, keyId: b.keyId, expires: b.expires };
  const hash = keyChangeHash(change);
  const v = await verifyAccountSignature(me, hash, b.signature);
  if (!v.ok) {
    const e = SIGNATURE_ERROR[v.reason];
    throw new HttpError(e.status, e.message);
  }
  if (b.action === "remove" && v.keyId.toLowerCase() === b.keyId.toLowerCase()) throw new HttpError(400, "請用另一個裝置移除這個裝置");

  // Info: (20261207 - Luphia) 防止重放：同一份同意只能用一次
  await update((s) => {
    s.usedKeyChanges ??= {};
    for (const [h, exp] of Object.entries(s.usedKeyChanges)) if (exp < now) delete s.usedKeyChanges[h];
    if (s.usedKeyChanges[hash]) throw new HttpError(409, "這份同意已使用過");
    s.usedKeyChanges[hash] = b.expires!;
  });

  try {
    await applyKeyChange({ identity: me, action: b.action, keyId: b.keyId, approvedBy: v.keyId, key: b.key });
  } catch (e) {
    throw new HttpError(409, e instanceof Error ? e.message : "無法變更裝置");
  }
  await writeAudit({ who: `user:${me}`, action: `identity.key.${b.action}`, keyId: b.keyId, approvedBy: v.keyId });
  return Response.json({ ok: true });
});

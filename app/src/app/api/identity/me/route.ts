import { DEPLOYMENT } from "@/lib/config";
import { getIdentity, activeKeysOf } from "@/server/passkey-auth/identities";
import { keysOfAccount } from "@/server/passkey-auth/key-directory";
import { read } from "@/server/store";
import { handle, requireSession } from "@/server/session";

/** Info: (20261207 - Luphia) 目前登入身分的登記資料：錢包工廠（部署錢包時用）、根金鑰公鑰、有效裝置金鑰 */
export const GET = handle(async () => {
  const me = await requireSession();
  const id = await getIdentity(me);
  const keys = await activeKeysOf(me);
  const all = (await read()).identityKeys?.[me.toLowerCase()] ?? {};
  // Info: (20261207 - Luphia) 鏈上同步的金鑰目錄＝錢包合約目前的狀態（不直接讀鏈，區塊鏈異常時也能回應）
  const onChain = Object.fromEntries(Object.keys(await keysOfAccount(me)).map((k) => [k.toLowerCase(), true]));
  const root = id?.rootKeyId ? keys[id.rootKeyId] : undefined;
  const factory = id?.factoryKind === "legacy" ? DEPLOYMENT.legacyFactory : id?.factoryKind === "v3" ? DEPLOYMENT.factory3 : DEPLOYMENT.factory;
  return Response.json(
    {
      address: me,
      registered: !!id,
      factoryKind: id?.factoryKind ?? null,
      factory: factory ?? null,
      root: root ? { qx: root.qx, qy: root.qy, rpIdHash: root.rpIdHash } : null,
      keys: Object.entries(keys).map(([keyId, k]) => ({ keyId, qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, label: k.label ?? null, keyClass: k.keyClass, addedAt: k.addedAt, source: k.source, onChain: keyId in onChain })),
      // Info: (20261207 - Luphia) 使用者已在資料庫移除、但錢包合約上還在的金鑰（等待同步移除）
      pendingRemoval: Object.entries(all)
        .filter(([keyId, k]) => k.revokedBy === "user" && keyId in onChain)
        .map(([keyId, k]) => ({ keyId, label: k.label ?? null, keyClass: k.keyClass })),
    },
    { headers: { "cache-control": "no-store" } },
  );
});

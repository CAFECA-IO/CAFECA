import { DEPLOYMENT } from "@/lib/config";
import { getIdentity, activeKeysOf } from "@/server/passkey-auth/identities";
import { handle, requireSession } from "@/server/session";

/** 目前登入身分的登記資料：錢包工廠（部署錢包時用）、根金鑰公鑰、有效裝置金鑰 */
export const GET = handle(async () => {
  const me = await requireSession();
  const id = await getIdentity(me);
  const keys = await activeKeysOf(me);
  const root = id?.rootKeyId ? keys[id.rootKeyId] : undefined;
  const factory = id?.factoryKind === "legacy" ? DEPLOYMENT.legacyFactory : DEPLOYMENT.factory;
  return Response.json(
    {
      address: me,
      registered: !!id,
      factoryKind: id?.factoryKind ?? null,
      factory: factory ?? null,
      root: root ? { qx: root.qx, qy: root.qy, rpIdHash: root.rpIdHash } : null,
      keys: Object.entries(keys).map(([keyId, k]) => ({ keyId, label: k.label ?? null, keyClass: k.keyClass, addedAt: k.addedAt, source: k.source })),
    },
    { headers: { "cache-control": "no-store" } },
  );
});

import { borgConfig } from "@/server/borg/config";
import { issuerAddress, myDrones } from "@/server/borg/issuer";
import { kycOf, ownerOf, publicOwner } from "@/server/borg/owner";
import { ownerBalance } from "@/server/borg/relay";
import { handle, requireSession } from "@/server/session";
import { read } from "@/server/store";

/** Info: (20261210 - Luphia) GET：Borg drone 功能狀態、我的主人合約與 drone（功能關閉時 enabled: false） */
export const GET = handle(async () => {
  const me = await requireSession();
  const cfg = await borgConfig();
  if (!cfg.enabled) return Response.json({ enabled: false });
  const owner = await ownerOf(me);
  return Response.json(
    {
      enabled: true,
      chainId: cfg.chainId,
      l2: kycOf(await read(), me).l2,
      issuer: await issuerAddress(),
      owner: owner ? { ...publicOwner(owner), balance: owner.deployedAt ? await ownerBalance(owner.owner).catch(() => null) : null } : null,
      drones: await myDrones(me),
    },
    { headers: { "cache-control": "no-store" } },
  );
});

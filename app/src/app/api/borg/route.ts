import { borgConfig, requireBorg } from "@/server/borg/config";
import { issuerAddress, myDrones } from "@/server/borg/issuer";
import { ownerOf, publicOwner } from "@/server/borg/owner";
import { memberLevel } from "@/server/borg/qualification";
import { ownerBalance } from "@/server/borg/relay";
import { lastExecution } from "@/server/borg/executions";
import { memberEndpoint } from "@/server/borg/gateway";
import { requireSession } from "@/server/session";
import { read } from "@/server/store";
import { websiteOnly } from "@/server/activation/website-policy";
import { requirePermit } from "@/server/borg/authority";

/** Info: (20261210 - Luphia) GET：Borg drone 功能狀態、我的主人合約與 drone（功能關閉時 enabled: false） */
export const GET = memberEndpoint(async () => {
  const me = await requireSession();
  const cfg = await borgConfig();
  if (!cfg.enabled || (websiteOnly() && !(await requireBorg().catch(() => null))))
    return Response.json({ enabled: false }, { headers: { "cache-control": "no-store" } });
  const owner = await ownerOf(me);
  const s = await read();
  const binding = websiteOnly() ? requirePermit(s, "agents").binding : null;
  return Response.json(
    {
      enabled: true, credentialsPerDay: cfg.credentialsPerDay,
      binding: binding ? { origin: binding.origin, genesis: binding.genesis } : null,
      chainId: cfg.chainId, protocol: cfg.protocol,
      l2: await memberLevel(s, me), execution: lastExecution(s, me),
      issuer: await issuerAddress(),
      owner: owner ? { ...publicOwner(owner), balance: owner.deployedAt ? await ownerBalance(owner.owner).catch(() => null) : null } : null,
      drones: await myDrones(me),
    },
    { headers: { "cache-control": "no-store" } },
  );
});

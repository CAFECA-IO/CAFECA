import { parseDeployment } from "../src/lib/deployment";
import { BORG_NODE, type NodeStatus } from "../src/server/borg-node";
import { history, rpc } from "../src/server/migration/history";
import { check, origin, production } from "../src/server/migration/model";

// Info: (20261221 - Luphia) 只能取兩站已公布的部署與區塊，不載入 .env.local、簽署或上傳任何資料。
const get = (url: string) => fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
const node = (await (await get(production + "/api/rpc/health")).json()) as NodeStatus;
if (node.source !== "project" || node.status !== "ready") {
  console.info(node);
  throw new Error("production 節點尚未就緒");
}
const html = await (await get(origin + "/")).text();
const found = html.match(/window\.__CAFECA_DEPLOYMENT__=(\{[^<]*?\});/);
check(found, "DEPLOYMENT_MISSING");
const d = parseDeployment(JSON.parse(found[1]), 28222);
check(!d.genesisHash || d.genesisHash === BORG_NODE.genesis, "WRONG_CHAIN");
d.genesisHash = BORG_NODE.genesis;
const result = await history(d, node, rpc(production + "/api/rpc"), undefined, rpc(origin + "/api/rpc"));
console.info(JSON.stringify(result, null, 2));

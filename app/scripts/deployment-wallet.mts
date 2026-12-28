import { hkdfSync } from "node:crypto";
import { fstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { deliveryTopics, type DeliverySlot } from "../src/lib/activation-delivery";
import { dedicated, PILOT_CHAIN } from "../src/lib/config";
import { signedRelease } from "../src/server/activation/approval";
import { projectReader } from "../src/server/activation/contract-chain";
import { address } from "../src/server/activation/contract-policy";
import { finalized } from "../src/server/activation/contracts";
import { publishDelivery } from "../src/server/activation/delivery";
import { fundingLedger } from "../src/server/activation/funding-ledger";
import { mountedWrap, provision, signManagedOrder, walletIdentity, type Vault } from "../src/server/activation/managed-wallet";
import { harvest } from "../src/server/activation/mining-worker";
import { pilotSite } from "../src/server/activation/pilot";
import { digestPattern, publicWorkerEnvironment, requireCondition, station } from "../src/server/activation/trust";

async function packet() {
  requireCondition(!process.stdin.isTTY, "PIPE_ONLY");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const bytes of process.stdin) {
    size += bytes.length;
    requireCondition(size <= 524_288, "TOO_LARGE");
    parts.push(bytes);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
}

// Info: (20261228 - Luphia) 各工作單獨啟動。公開交付、離線部署簽署與領款絕不共用機密。只接受經核准的內部節點。
async function run() {
  process.umask(0o077);
  const [, , mode, role, expected] = process.argv;
  const e = process.env, anchor = e.CAFECA_WORKER_ANCHOR;
  const site = station();
  requireCondition(anchor && digestPattern.test(anchor) && e.CAFECA_DEPLOY_WORKER === "1" && !e.CAFECA_SUPERVISED &&
    e.CAFECA_BORG_NODE === "1" && e.CALOUD_ENV === "production", "ISOLATION_REQUIRED");
  if (mode === "publish") {
    requireCondition(process.argv.length === 4 && publicWorkerEnvironment() && Object.hasOwn(deliveryTopics, role), "PUBLIC_ONLY");
    const input = await packet();
    return publishDelivery(role as DeliverySlot, input, signedRelease(anchor));
  }
  requireCondition(pilotSite(site) && dedicated && Number(e.BORG_CHAIN_ID) === PILOT_CHAIN &&
    ["provision", "verify", "mine", "sign"].includes(mode) && ["claim", "deploy"].includes(role) &&
    process.argv.length === (mode === "verify" ? 5 : 4), "WORKER_SCOPE");
  const name = role === "claim" ? "CAFECA_REWARD_WRAP" : "CAFECA_DEPLOY_WALLET_WRAP";
  const wrap = mountedWrap("/run/secrets", role as Vault["role"], e[name]);
  delete e[name];
  requireCondition(publicWorkerEnvironment() && wrap && !Object.values(e).includes(wrap) && new Set(wrap).size >= 10 &&
    (/^[a-f0-9]{64}$/.test(wrap) || /^[A-Za-z0-9]{32}$/.test(wrap)), "WALLET_ISOLATION");
  const key = wrap.length === 64 ? Buffer.from(wrap, "hex") :
    Buffer.from(hkdfSync("sha256", wrap, Buffer.from(anchor, "hex"), "CAFECA/BORG/vault/1/" + role, 32));
  const v: Vault = { dir: join(process.cwd(), "wallet-vault"), role: role as Vault["role"], anchor, wrap: key };
  try {
    if (mode === "provision") {
      requireCondition(!e.CAFECA_RELEASE && e.CAFECA_FIRST_GENESIS === "1" && !e.CAFECA_BORG_GENESIS, "FRESH_CHAIN_ONLY");
      return provision(v);
    }
    if (mode === "verify" && address(expected)) return walletIdentity(v, expected);
    if (mode === "sign" && role === "deploy") {
      requireCondition(fstatSync(3).isFIFO() || fstatSync(3).isSocket(), "DISPATCH_PIPE_REQUIRED");
      const signed = await signManagedOrder(v, await packet());
      writeFileSync(3, JSON.stringify(signed));
      return { status: "SIGNED_FOR_DISPATCH", count: signed.length, submitted: 0 };
    }
    requireCondition(mode === "mine" && role === "claim" && !!e.CAFECA_PEER_PROOF, "CLAIM_ONLY");
    const client = projectReader();
    for (;;) {
      const grant = signedRelease(anchor);
      requireCondition(grant.pilot?.mining, "MINING_GRANT_REQUIRED");
      try { await finalized(); }
      catch { await delay(15_000); continue; }
      const info = await harvest(client, v, fundingLedger(), finalized);
      if (info.status !== "MINING") return info;
      await delay(30_000);
    }
  } finally { v.wrap.fill(0); }
}

run().then(result => console.log(JSON.stringify(result))).catch(e => {
  console.error("WALLET_HOLD", /^[A-Z_]{3,64}$/.test(e?.message) ? e.message : "CHECK_ISOLATION_AND_LEDGER");
  process.exitCode = 1;
});

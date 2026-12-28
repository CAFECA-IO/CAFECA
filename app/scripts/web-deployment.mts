import { hkdfSync, randomUUID } from "node:crypto";
import { existsSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BORG_NODE } from "../src/server/borg-node";
import { signedRelease } from "../src/server/activation/approval";
import { projectReader } from "../src/server/activation/contract-chain";
import { finalized } from "../src/server/activation/contracts";
import { mountedWrap, privateDirectory, provision, walletIdentity, type Vault } from "../src/server/activation/managed-wallet";
import { digestPattern, exact, hashOf, publicWorkerEnvironment, requireCondition, webDeployment } from "../src/server/activation/trust";
import { installAuthority, packageFile, provisionAuthority, recipientOf, type Commission } from "../src/server/activation/web-authority";
import { grantFile, inbox, journal, outbox, policyVault, readEntry, writeEntry } from "../src/server/activation/web-files";
import { mandate, verifyMandate } from "../src/server/activation/web-mandate";
import { relayTick } from "../src/server/activation/web-relay";
import { signerRequest, type SignerRequest } from "../src/server/activation/web-signer";

// Info: (20261228 - Luphia) 容器由 Runner 以匿名管道相接。標準輸出僅供另一端讀取，不接日誌。格式異常時直接中止，不印原文。
async function* frames() {
  let pending = "";
  for await (const part of process.stdin) {
    requireCondition(part.every((b: number) => b !== 0), "WEB_INPUT");
    pending += part.toString("latin1");
    requireCondition(pending.length <= 2_097_152, "WEB_LIMIT");
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const value: unknown = JSON.parse(Buffer.from(pending.slice(0, end), "latin1").toString("utf8"));
      pending = pending.slice(end + 1);
      yield value;
    }
  }
  requireCondition(!pending, "WEB_INCOMPLETE");
}
function output(value: unknown) {
  const line = JSON.stringify(value) + "\n";
  requireCondition(Buffer.byteLength(line) <= 2_097_152, "WEB_LIMIT");
  return new Promise<void>((resolve, reject) => process.stdout.write(line, error => error ? reject(error) : resolve()));
}

function loadVault(anchor: string, fresh: boolean): Vault {
  const wrap = mountedWrap("/run/secrets", "deploy");
  requireCondition(wrap && !Object.values(process.env).includes(wrap) && new Set(wrap).size >= 10 &&
    (/^[a-f0-9]{64}$/.test(wrap) || /^[A-Za-z0-9]{32}$/.test(wrap)), "WEB_WRAP");
  const key = wrap.length === 64 ? Buffer.from(wrap, "hex") :
    Buffer.from(hkdfSync("sha256", wrap, Buffer.from(anchor, "hex"), "CAFECA/BORG/vault/1/deploy", 32));
  const dir = join(process.cwd(), "wallet-vault");
  privateDirectory(dir);
  if (!fresh) privateDirectory(policyVault());
  return { role: "deploy", anchor, wrap: key, dir, chainId: BORG_NODE.chainId };
}

async function offline(anchor: string, mode: string) {
  const r = signedRelease(anchor);
  const fresh = mode === "create-wallet";
  const v = loadVault(anchor, fresh);
  try {
    // Info: (20261228 - Luphia) 首次正式站初始化只接受空的部署卷。試辦直接沿用創世時已驗證的錢包。
    if (fresh) {
      requireCondition(!r.pilot && r.operatorKeys && v.chainId === 28222 && !existsSync(policyVault()) &&
        !existsSync(journal()), "WEB_ISOLATION");
      const wallet = provision(v);
      await output({ release: hashOf(r), address: wallet.address, chainId: wallet.chainId, signedTransactions: 0 });
      return;
    }
    if (mode === "provision") {
      if (r.pilot) walletIdentity(v, r.pilot.wallet.roles.deployer);
      const value = existsSync(join(policyVault(), "authority-" + hashOf(r) + ".json")) ?
        recipientOf(v, r) : provisionAuthority(v, r);
      await output({ release: hashOf(r), recipient: value });
      return;
    }
    privateDirectory(inbox());
    if (mode === "commission") {
      const content = frames();
      const first = await content.next();
      requireCondition(!first.done && (await content.next()).done, "WEB_INPUT");
      const pkg = first.value as Commission;
      exact(pkg, "certificate sealed");
      const m = verifyMandate(pkg.certificate, r);
      walletIdentity(v, m.plan.wallet.roles.deployer);
      const installed = readEntry<Commission>(policyVault(), packageFile(r));
      const active = readEntry<Commission["certificate"]>(inbox(), grantFile(r));
      requireCondition((!installed || hashOf(installed) === hashOf(pkg)) && (!active || hashOf(active) === hashOf(pkg.certificate)),
        "WEB_ALREADY_PROVISIONED");
      if (!installed) installAuthority(v, r, pkg);
      if (!active) writeEntry(inbox(), grantFile(r), pkg.certificate, true);
      requireCondition(hashOf(mandate(r)) === hashOf(m), "WEB_READBACK");
      await output({ status: "WEB_PROVISIONED", release: m.release, digest: hashOf(m), signedTransactions: 0 });
      return;
    }
    privateDirectory(outbox());
    requireCondition(!existsSync(journal()), "WEB_ISOLATION");
    const m = mandate(r);
    walletIdentity(v, m.plan.wallet.roles.deployer);
    for await (const frame of frames()) {
      exact(frame, "id scope action");
      const { id, scope, action } = frame;
      requireCondition(typeof id === "string" && /^[a-f0-9-]{36}$/.test(id) && scope === hashOf(m), "WEB_SCOPE");
      const reply = await signerRequest(v, action as SignerRequest).catch(() => null);
      await output({ id, reply });
    }
  } finally { v.wrap.fill(0); }
}

async function online(anchor: string) {
  requireCondition(!existsSync(policyVault()) && !existsSync("wallet-vault") && !existsSync("/run/secrets/cafeca-deploy-wrap") &&
    process.env.CAFECA_PEER_PROOF === "/app/borg-evidence/peer", "WEB_ISOLATION");
  for (const folder of [inbox(), outbox(), journal()]) privateDirectory(folder);
  const m = mandate(signedRelease(anchor));
  const client = projectReader();
  const stream = frames();
  const scope = hashOf(m);
  let connected = true;
  const ask = async (action: SignerRequest) => {
    const id = randomUUID();
    const timer = setTimeout(() => process.exit(1), 20_000);
    try {
      await output({ id, scope, action });
      const { done, value } = await stream.next();
      requireCondition(!done, "WEB_EOF");
      exact(value, "id reply");
      requireCondition(value.id === id, "WEB_MIXED_REPLY");
      connected = true;
      return value.reply;
    } catch {
      connected = false;
      throw new Error("WEB_CHANNEL");
    } finally { clearTimeout(timer); }
  };
  while (connected && Date.now() < m.expires) {
    const issue = await relayTick({ anchor, client, ready: finalized, ask });
    requireCondition(connected, "WEB_CHANNEL");
    // Info: (20261228 - Luphia) 站台已讀回錢包且核准工廠設定，結束兩端工作，讓主機收回這次服務的憑證。
    if (issue === "complete") break;
    await delay(issue === "none" ? 4000 : 8000);
  }
}

async function main() {
  process.umask(0o077);
  const mode = process.argv[2], e = process.env, anchor = e.CAFECA_WORKER_ANCHOR;
  requireCondition(process.argv.length === 3 && ["create-wallet", "provision", "commission", "signer", "relay"].includes(mode) &&
    anchor && digestPattern.test(anchor) && webDeployment() && e.CAFECA_DEPLOY_WORKER === "1" && !e.CAFECA_SUPERVISED &&
    e.CALOUD_ENV === "production" && e.CAFECA_BORG_NODE === "1" && e.BORG_CHAIN_ID === String(BORG_NODE.chainId) &&
    e.CAFECA_WEB_ROLE === mode && publicWorkerEnvironment() && !process.stdin.isTTY && !process.stdout.isTTY &&
    !["data/store.json", "deployments/.station", "/run/secrets/cafeca-claim-wrap", "/var/run/docker.sock"].some(existsSync),
  "WEB_ISOLATION");
  if (mode === "relay" || mode === "signer") for (const fd of [0, 1]) {
    const descriptor = fstatSync(fd);
    requireCondition(descriptor.isFIFO() || descriptor.isSocket(), "WEB_PIPE");
  }
  if (mode === "relay") {
    try { await online(anchor); }
    finally { process.stdin.destroy(); }
  } else await offline(anchor, mode);
}

process.on("uncaughtException", () => process.exit(1));
main().catch(() => { process.stderr.write("WEB_SERVICE_STOPPED\n"); process.exitCode = 1; });

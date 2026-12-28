// Info: (20261228 - Luphia) 只在全新的測試目錄核對封裝後的正式用途 CLI。沒有 RPC、HSM、正式帳戶或任何送件。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runtime } from "./web-jobs.mjs";

test("正式用途一位管理員的網站簽署服務只初始化一次，核准後可離線啟用，不發送交易", { timeout: 100_000 }, async () => {
  const app = resolve(import.meta.dirname, "../../app");
  for (const key of Object.keys(process.env)) if (/^(CAFECA_|BORG_|CALOUD_|KEY_BACKEND|RPC_|DEPLOYER_|PKCS11_)/.test(key))
    delete process.env[key];
  process.umask(0o077);
  const { soloFixture } = await import("../../app/src/test/pilot.ts");
  const { trustDigest } = await import("../../app/src/server/activation/approval.ts");
  const { deviceList, signingPurpose } = await import("../../app/src/server/activation/web-mandate.ts");
  const { hashOf } = await import("../../app/src/server/activation/trust.ts");
  const { BORG_NODE } = await import("../../app/src/server/borg-node.ts");
  const f = await soloFixture("service");
  assert.equal(BORG_NODE.chainId, 28222);
  process.env.CAFECA_DEPLOYMENT_MODE = "web-v1";
  f.body.trust = trustDigest();
  const release = f.site.certificate("release", f.body);
  const maintenance = (cmd, ...args) => {
    const env = { ...process.env, CAFECA_MAINTENANCE_REVIEW: "1" };
    if (cmd === "web-roster") delete env.CAFECA_RELEASE;
    const r = spawnSync(process.execPath, [join(app, ".next/standalone/scripts/activation-evidence.cjs"), cmd, ...args],
      { env, timeout: 10_000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(r.status, 0, "MAINTENANCE_" + cmd);
    return JSON.parse(r.stdout);
  };
  const { anchor, commit, trust, operators, operatorKeys, isolation } = f.body;
  assert.deepEqual(maintenance("web-roster"), { anchor, commit, trust, operators, operatorKeys, isolation });
  f.publish();
  assert.deepEqual(maintenance("web-devices", operators[0]), { operator: operators[0], devices: deviceList(f.staff) });
  const scratch = process.cwd();
  const root = join(scratch, "isolated");
  for (const dir of [join(root, "scripts"), join(root, "deployment-inbox"), join(scratch, "deploy/wallet-vault")])
    mkdirSync(dir, { mode: 0o700, recursive: true });
  copyFileSync(join(app, ".next/standalone/scripts/web-deployment.cjs"), join(root, "scripts/web-deployment.cjs"));
  const write = (name, value) => {
    const path = join(scratch, name + ".json");
    writeFileSync(path, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    return path;
  };
  const { bootstrap, cli } = runtime({ app, root, scratch, deploy: { wrap: randomBytes(32) }, reader: {}, producer: {},
    release, site: f.profile, fixture: process.env });
  const wallet = bootstrap("create-wallet");
  assert.equal(wallet.chainId, 28222);
  assert.equal(wallet.signedTransactions, 0);
  assert.equal(wallet.release, hashOf(f.body));
  assert.throws(() => bootstrap("create-wallet"), /BUNDLE_create-wallet_WEB_SERVICE_STOPPED/);
  assert.deepEqual(readdirSync(join(scratch, "deploy/wallet-vault")), ["account.sealed"]);
  const { recipient } = bootstrap("provision");
  assert.deepEqual(bootstrap("provision").recipient, recipient);
  const plan = { chainId: BORG_NODE.chainId, genesis: BORG_NODE.genesis, wallet: f.plans.wallet.plan, owner: f.plans.owner.plan };
  plan.wallet.roles.deployer = plan.owner.roles.deployer = wallet.address;
  const request = write("request", { operator: f.body.operators[0], devices: deviceList(f.staff), plan, recipient, expires: f.body.expires });
  const agenda = cli("agenda", request);
  assert.equal(agenda.deployer, wallet.address);
  assert.equal(agenda.calls.length, 6);
  const signatures = {};
  for (const { digest } of agenda.calls) signatures[digest] = await Promise.all(f.plans.members.slice(0, 2).map(member =>
    member.signMessage({ message: { raw: digest } })));
  const proposal = cli("prepare", request, signatures);
  const proofs = [f.worker, f.contract, ...f.site.keys].map((key, i) => write("proof-" + i, {
    digest: hashOf(proposal.body), proof: key.sign(signingPurpose, proposal.body),
  }));
  const packet = cli("combine", write("proposal", proposal), null, proofs);
  assert.throws(() => bootstrap("commission", { ...packet, sealed: "changed" }), /BUNDLE_commission_WEB_SERVICE_STOPPED/);
  const receipt = bootstrap("commission", packet);
  assert.equal(receipt.status, "WEB_PROVISIONED");
  assert.equal(receipt.signedTransactions, 0);
  assert.deepEqual(bootstrap("commission", packet), receipt);
  assert.deepEqual(readdirSync(join(root, "deployment-inbox")), ["authorization-" + hashOf(f.body) + ".json"]);
});

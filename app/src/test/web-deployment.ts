import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { BORG_NODE } from "@/server/borg-node";
import { release, trustDigest } from "@/server/activation/approval";
import { provision, type Vault } from "@/server/activation/managed-wallet";
import { plans, type PlanScope } from "@/server/activation/pilot";
import { installAuthority, provisionAuthority, type Governance } from "@/server/activation/web-authority";
import { prepareCommission } from "@/server/activation/web-commission";
import { grantFile, inbox, journal, outbox, policyVault, writeEntry } from "@/server/activation/web-files";
import { gate, publishGate } from "@/server/activation/web-gate";
import { deviceList, mandate, signingPurpose } from "@/server/activation/web-mandate";
import { signerRequest, type SignerRequest } from "@/server/activation/web-signer";
import { soloFixture } from "./pilot";

// Info: (20261228 - Luphia) 所有材料在暫存目錄重新建立。測試用一次性發布流程結束後，只把密文及公開授權交給隔離端。
export async function webFixture(purpose: "pilot" | "service" = "pilot") {
  const f = await soloFixture(purpose);
  process.env.CAFECA_DEPLOYMENT_MODE = "web-v1";
  for (const dir of ["wallet-vault", inbox(), outbox(), journal(), policyVault()]) mkdirSync(dir, { mode: 0o700 });
  const vault: Vault = { dir: "wallet-vault", wrap: randomBytes(32), anchor: f.site.anchor, role: "deploy", chainId: BORG_NODE.chainId };
  const { address } = provision(vault);
  f.body.trust = trustDigest();
  assert.equal(!!f.body.pilot, purpose === "pilot");
  const { chainId, genesis, wallet, owner } = f.body.pilot ?? { chainId: BORG_NODE.chainId, genesis: BORG_NODE.genesis,
    wallet: f.plans.wallet.plan, owner: f.plans.owner.plan };
  wallet.roles.deployer = owner.roles.deployer = address;
  f.publish();
  const r = release();
  await f.install();
  const recipient = provisionAuthority(vault, r);
  const plan: PlanScope = { chainId, genesis, wallet, owner };
  const signatures: Governance = {};
  for (const { council } of plans(plan).wallet.steps) if (council) {
    signatures[council.digest] = await Promise.all(f.plans.members.slice(0, 2).map(member =>
      member.signMessage({ message: { raw: council.digest } })));
  }
  const input = { operator: r.operators[0], devices: deviceList(f.staff), plan, expires: r.expires, recipient };
  const { body, sealed } = await prepareCommission(r, input, signatures);
  const certificate = f.site.certificate(signingPurpose, body);
  certificate.proofs.push(f.contract.sign(signingPurpose, body), f.worker.sign(signingPurpose, body));
  const pkg = { certificate, sealed };
  installAuthority(vault, r, pkg);
  writeEntry(inbox(), grantFile(r), certificate, true);
  const m = mandate(r);
  await publishGate();
  assert.equal(gate(m).stage, "wallet");
  const ask = (request: SignerRequest) => signerRequest(vault, request);
  return { f, vault, r, pkg, input, signatures, m, address, ask };
}

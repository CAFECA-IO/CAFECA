import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BORG_NODE } from "@/server/borg-node";
import { verifyAudit } from "@/server/audit";
import { inviteStaff } from "@/server/kyc-review";
import { read, update } from "@/server/store";
import { initialize } from "@/server/federation/vault";
import { operatorKeyPins } from "@/server/activation/operator-policy";
import { approvalPayload, operatorFingerprint, trustDigest, type Release, type Topic } from "@/server/activation/approval";
import { approveOperation, previewOperation } from "@/server/activation/console";
import { startStation } from "@/server/activation/control";
import { confirmDirectory, installDirectory, keyVersion } from "@/server/activation/directory";
import { beginEnrollment, checkRegistration, finishEnrollment, flushEnrollmentAudit } from "@/server/activation/enrollment";
import { credentialPins } from "@/server/activation/pilot";
import { preparePilot } from "@/server/activation/pilot-tools";
import { hashOf, parseStation } from "@/server/activation/trust";
import { authority, device, encode, fixture } from "./station";

export const testOrigin = "https://isolated-activation.caloud.tw";
export const callbacks = ["https://one.rp.cafeca.io/callback", "https://two.rp.cafeca.io/callback"];

// Info: (20261226 - Luphia) 每一輪離線建立全新部署者與治理成員，只給合成回應或暫存鏈使用。
export function syntheticPlans() {
  const newKey = () => privateKeyToAccount(generatePrivateKey());
  const deployer = newKey();
  const members = [newKey(), newKey(), newKey()].sort((a, b) => BigInt(a.address) < BigInt(b.address) ? -1 : 1);
  const roles = { deployer: deployer.address, members: members.map(m => m.address), threshold: 2 };
  const wallet = { kyc: newKey().address, card: newKey().address, guardian: newKey().address, relay: newKey().address,
    policySigner: newKey().address, perTx: "1000000000000000", daily: "3000000000000000", deposit: "10000000000000000",
    stake: "10000000000000000", delay: 86400,
    tiers: [{ wei: "500000000000000", ops: 3 }, { wei: "1000000000000000", ops: 6 }, { wei: "2000000000000000", ops: 12 }] };
  const fee = { maxFee: "30000000", priority: "10000000" };
  return { deployer, members,
    wallet: { revision: 0, plan: { kind: "wallet" as const, roles: { ...roles, anchor: newKey().address, wallet },
      nonce: 0, ...fee, maximum: "21954884000000000" }, completed: [] },
    owner: { revision: 1, plan: { kind: "owner" as const, roles, nonce: 29, ...fee, maximum: "100936050000000" }, completed: [] } };
}

export async function soloFixture(purpose: "pilot" | "service" = "pilot") {
  const service = purpose === "service";
  const issuer = service ? "https://service.example" : testOrigin;
  const site = await fixture(issuer, purpose);
  const profile = parseStation(site.profile);
  const first = device(issuer), backup = device(issuer);
  const enroll = async (key: typeof first, code: string, kind: "first" | "invite") => {
    const a = await beginEnrollment(kind, code, issuer, "合成管理員");
    const b = await checkRegistration(a.nonce, issuer, key.register(a.publicOptions.challenge));
    return finishEnrollment(b.nonce, issuer, key.prove(b.publicOptions.challenge));
  };
  const user = await enroll(first, site.code, "first");
  const add = { action: "invite", staffId: user.id };
  const invite = await inviteStaff(first.intent(user, "staff", add), add);
  const staff = await enroll(backup, invite.code, "invite");
  const contract = authority(), worker = authority(), acceptance = authority();
  const secret = () => randomBytes(32).toString("hex");
  Object.assign(process.env, {
    CAFECA_PREPARE_STATION: "", CAFECA_ADMIN_SETUP: "", CAFECA_INSTALL_DIRECTORY: "",
    CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: String(BORG_NODE.chainId), CAFECA_PEER_PROOF: "node", CAFECA_KEY_VERSION: "test-pilot-v1",
    CAFECA_CONTRACT_SIGNER: contract.x, CAFECA_ACCEPTANCE_SIGNER: acceptance.x, CAFECA_WORKER_SIGNER: worker.x,
    CAFECA_FEDERATION: "private", CAFECA_IDENTITY_VAULT_KEY: secret(), CAFECA_RECORD_SECRET: secret(),
    LOGIN_SIGNING_KEY: secret(), DISCLOSURE_SIGNING_KEY: secret(), CRON_SECRET: secret(), KEY_BACKEND: "local",
  });
  await startStation(read);
  const now = Date.now();
  writeFileSync("node.health", JSON.stringify({ at: now, healthySince: now - 360_000, height: 42,
    hash: "0x" + "f".repeat(64), tip: 42, ok: true, peers: 1 }));
  const plans = syntheticPlans();
  const roster = { origin: issuer, project: profile.project, anchor: site.anchor, commit: process.env.CALOUD_COMMIT!,
    trust: trustDigest(), operators: [operatorFingerprint(staff)], credentials: credentialPins(staff) };
  const evidence = { image: hashOf("image"), compose: hashOf("compose"), runner: hashOf("runner"), restore: hashOf("restore"),
    callbacks, scopes: ["openid"], expires: Date.now() + 3_600_000 };
  const body: Release = service ? {
    anchor: site.anchor, commit: roster.commit, image: evidence.image, compose: evidence.compose, runner: evidence.runner,
    restore: evidence.restore, isolation: "production-only", trust: roster.trust, operators: roster.operators,
    operatorKeys: { [roster.operators[0]]: operatorKeyPins(staff) }, issued: now, expires: evidence.expires,
  } : preparePilot(profile, roster, evidence, plans.wallet, plans.owner);
  const publish = (input: unknown = body, purpose = service ? "release" : "pilot-release") =>
    process.env.CAFECA_RELEASE = encode(site.certificate(purpose, input));
  publish();
  const approve = async (topic: Topic, candidate: unknown) => {
    const view = await previewOperation(topic, candidate);
    const a = approvalPayload(topic, candidate, view.base, "核對本機測試", null);
    const result = await approveOperation(first.intent(staff, "activation", a), a);
    assert.ok("pending" in result && result.pending);
    const b = { ...a, proposal: result.pending.id };
    await assert.rejects(approveOperation(first.intent(staff, "activation", b), b), /另一把/);
    assert.ok((await approveOperation(backup.intent(staff, "activation", b), b)).approved);
    return result.pending.id;
  };
  const install = async () => {
    const keys = service ? hashOf("synthetic-directory") : await keyVersion();
    const operation = await approve("directory", { keys });
    // Info: (20261228 - Luphia) 正式站權限測試從已有目錄的合成快照開始，不模擬硬體金鑰或更改啟動安全檢查。
    if (service) {
      await update(async s => {
        await initialize(s, "private");
        s.activation!.directory!.installed = Date.now();
        s.activation!.directory!.operation = operation;
      });
      return keys;
    }
    const ticket = { anchor: site.anchor, operation, snapshot: hashOf(await read()), audit: (await verifyAudit()).head,
      restore: hashOf("verified"), keys, issued: Date.now(), expires: Date.now() + 60_000, verified: "stopped-and-restored" };
    process.env.CAFECA_INSTALL_DIRECTORY = encode(site.certificate("directory", ticket));
    await installDirectory();
    process.env.CAFECA_INSTALL_DIRECTORY = "";
    await confirmDirectory(await read());
    await flushEnrollmentAudit();
    return keys;
  };
  return { site, profile, staff, first, backup, contract, worker, acceptance, plans, roster, evidence, body, publish, approve, install };
}

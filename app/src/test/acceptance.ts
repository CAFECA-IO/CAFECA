import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fakeNode } from "./borg-node";
import { administrators, authority, encode, origin } from "./station";
import { read } from "../server/store";
import { verifyAudit } from "../server/audit";
import { directory } from "../server/federation/vault";
import { confirmClient, domainChallenge, liveClient } from "../server/federation/clients";
import { approvalPayload, type Topic } from "../server/activation/approval";
import { activationStatus, previewOperation, approveOperation } from "../server/activation/console";
import { flushEnrollmentAudit } from "../server/activation/enrollment";
import { startStation } from "../server/activation/control";
import { confirmDirectory, installDirectory, keyVersion } from "../server/activation/directory";
import { party, testerTag, type Acceptance } from "../server/activation/private";
import { hashOf } from "../server/activation/trust";

// Info: (20261225 - Luphia) 共用隔離站台。兩位管理員各有備援，兩個驗收機構只使用測試 DNS 回應。
export async function acceptanceFixture(t: TestContext, sample = ["first", "second", "third"]) {
  const { first, second, anchor, certificate, publish } = await administrators();
  const assessor = authority();
  const secret = () => randomBytes(32).toString("hex");
  Object.assign(process.env, {
    CAFECA_ADMIN_SETUP: "", CAFECA_PREPARE_STATION: "", CAFECA_ACCEPTANCE_SIGNER: assessor.x,
    CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: "28222", CAFECA_PEER_PROOF: "evidence", CAFECA_KEY_VERSION: "test-v1",
    CAFECA_FEDERATION: "private", CAFECA_IDENTITY_VAULT_KEY: secret(), CAFECA_RECORD_SECRET: secret(),
    LOGIN_SIGNING_KEY: secret(), DISCLOSURE_SIGNING_KEY: secret(), CRON_SECRET: secret(), KEY_BACKEND: "local",
  });
  await startStation(read);
  t.mock.method(globalThis, "fetch", fakeNode({ metrics: { base: 0 } }));
  const node = (ok: boolean) => writeFileSync("evidence.health", JSON.stringify({
    at: Date.now(), healthySince: Date.now() - 301_000, height: 42, hash: "0x" + "f".repeat(64), tip: 42, ok, peers: 1,
  }));
  node(true);
  const release = hashOf(publish());
  const approve = async (topic: Topic, candidate: unknown) => {
    const view = await previewOperation(topic, candidate);
    const body = approvalPayload(topic, candidate, view.base, "隔離驗收", null);
    const a = await approveOperation(first.key.intent(first.staff, "activation", body), body);
    assert.ok("pending" in a && a.pending);
    const pending = (await activationStatus(second.staff)).pending;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].candidate, view.digest);
    const vote = { ...body, proposal: a.pending.id };
    const b = await approveOperation(second.key.intent(second.staff, "activation", vote), vote);
    assert.equal(b.approved, true);
    return vote.proposal;
  };
  const keys = await keyVersion();
  const operation = await approve("directory", { keys });
  const ticket = {
    anchor, operation, snapshot: hashOf(await read()), audit: (await verifyAudit()).head, restore: hashOf("isolated"),
    keys, issued: Date.now(), expires: Date.now() + 60_000, verified: "stopped-and-restored",
  };
  process.env.CAFECA_INSTALL_DIRECTORY = encode(certificate("directory", ticket));
  await installDirectory();
  process.env.CAFECA_INSTALL_DIRECTORY = "";
  await confirmDirectory(await read());
  await flushEnrollmentAudit();
  const clients: { issuer: string; secret: string; redirect: string; clientId: string }[] = [];
  const register = async (name: string) => {
    const challenge = domainChallenge(first.staff.id, { name, redirect: "https://" + name + ".example/callback", login: "A", evidence: "case-1" });
    const client = await confirmClient(first.staff.id, challenge.proof, async () => [[challenge.value]]);
    clients.push({ issuer: origin, secret: client.secret, redirect: "https://" + name + ".example/callback", clientId: client.id });
    return liveClient(directory(await read()), client.id);
  };
  const one = await register("one"), two = await register("two");
  const s = await read();
  const scope = "openid";
  const draft: Acceptance = {
    epoch: 0, anchor, release, issuer: origin, keys, scope, parties: [party(one, s, scope), party(two, s, scope)],
    testers: sample.map(testerTag), contracts: null, issued: Date.now(), expires: Date.now() + 600_000,
    target: null, pilot: null, report: null,
  };
  const signed = (topic: "pilot" | "private", changes: Partial<Acceptance> = {}) => {
    const body = { ...draft, ...changes };
    return { body, proofs: [assessor.sign(topic, body)] };
  };
  return { first, node, approve, clients, one, two, s, scope, sample, draft, signed };
}

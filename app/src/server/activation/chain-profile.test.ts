import assert from "node:assert/strict";
import { test } from "node:test";

// Info: (20261228 - Luphia) 在獨立程序內先設定離線檢查的公開網路，再以受管網站身分驗證雙簽。兩個模式不得互相覆寫創世。
test("CAFECA 專用網只接受本次雙簽的創世與七天內的核准，禁止跨鏈及混用節點機密", async () => {
  const pin = "0x" + "7".repeat(64);
  Object.assign(process.env, { CAFECA_BORG_PROFILE: "dedicated-v1", CAFECA_BORG_NODE: "1",
    BORG_CHAIN_ID: "13303498", CAFECA_BORG_GENESIS: pin, PUBLIC_ORIGIN: "https://pilot.caloud.tw" });
  const { NETWORK, deploymentSnapshot, cafecaChain } = await import("@/lib/config");
  const { BORG_NODE, inspectNode, chainWindow } = await import("../borg-node");
  const { fakeNode } = await import("@/test/borg-node");
  const { soloFixture } = await import("@/test/pilot");
  const { encode } = await import("@/test/station");
  const { sharedGenesis, pilotGenesis } = await import("./chain-profile");
  const { publicWorkerEnvironment } = await import("./trust");
  const { saveSupply } = await import("./pilot-file");
  const { signedRelease } = await import("./approval");
  assert.equal(BORG_NODE.chainId, 0xcafeca);
  assert.equal(BORG_NODE.rpc, "http://borg-reader:8555");
  assert.equal(BORG_NODE.metrics, "http://borg-reader:9017/health");
  assert.equal(BORG_NODE.genesis, pin);
  assert.equal(deploymentSnapshot().chainId, BORG_NODE.chainId);
  assert.equal(NETWORK.rpc, "https://pilot.caloud.tw/api/rpc");
  assert.equal(cafecaChain.blockExplorers.default.url, "https://pilot.caloud.tw/chain");
  assert.equal(publicWorkerEnvironment(), true);
  process.env.CAFECA_NODE_WRAP = "unavailable";
  assert.equal(publicWorkerEnvironment(), false);
  delete process.env.CAFECA_NODE_WRAP;
  const local = { chainId: "0xcafeca", metrics: { chain_id: 0xcafeca, base: 0 } };
  const state = await inspectNode(fakeNode(local));
  assert.ok(state.status === "ready");
  const sample = { at: 310_000, healthySince: 10_000, height: 42, hash: state.blockHash, tip: 42, peers: 1, ok: true };
  assert.equal(chainWindow(state, sample, 311_000).ready, false);
  const ok = { ...sample, chainId: 0xcafeca, genesisHash: pin };
  assert.equal(chainWindow(state, ok, 311_000).ready, true);
  assert.equal(chainWindow(state, { ...ok, chainId: 28222 }, 311_000).ready, false);
  assert.equal(chainWindow(state, { ...ok, genesisHash: sharedGenesis }, 311_000).ready, false);
  assert.equal((await inspectNode(fakeNode({ ...local, genesis: sharedGenesis }))).status, "wrong-chain");
  assert.equal((await inspectNode(fakeNode())).status, "wrong-chain");
  const { site, body } = await soloFixture();
  const sign = (m: unknown) => encode(site.certificate("pilot-release", m));
  assert.deepEqual(signedRelease(site.anchor, sign(body)), body);
  assert.throws(() => signedRelease(site.anchor, sign({ ...body, expires: body.issued + 7 * 86400000 + 1 })));
  Object.assign(process.env, { CAFECA_SUPERVISED: "1", CAFECA_PILOT_SUPPLY: "sealed-v1" });
  delete process.env.CAFECA_BORG_GENESIS;
  assert.equal(pilotGenesis(), "0x");
  let prior: string | null = null;
  const stage = (release: string) => {
    prior = saveSupply({ v: 1, release, box: null, ticket: null }, prior);
    return pilotGenesis();
  };
  assert.equal(stage(sign(body)), pin);
  process.env.CAFECA_BORG_GENESIS = pin;
  assert.equal(pilotGenesis(), "0x");
  delete process.env.CAFECA_BORG_GENESIS;
  const altered = site.certificate("pilot-release", body);
  assert.equal(stage(encode({ ...altered, proofs: altered.proofs.slice(1) })), "0x");
  for (const genesis of [sharedGenesis, "0x", "0x" + "0".repeat(64)]) {
    assert.equal(stage(sign({ ...body, pilot: { ...body.pilot, genesis } })), "0x");
  }
  assert.equal(stage(sign({ ...body, commit: "0".repeat(40) })), "0x");
  assert.equal(stage(sign({ ...body, pilot: { ...body.pilot, chainId: 28222 } })), "0x");
  assert.equal(stage(sign({ ...body, expires: Date.now() - 1 })), "0x");
});

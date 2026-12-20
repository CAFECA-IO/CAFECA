import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkpoint, prepareBorg } from "../../scripts/borg-bootstrap.mjs";
import { startBorgPeer } from "../../scripts/borg-peer.mjs";
import { GET } from "@/app/api/rpc/peer/route";
import { BORG_NODE } from "./borg-node";

const hash = "0x" + "e".repeat(64);
const pin = "100800:" + hash;
const env = { CAFECA_BORG_NODE: "1", CALOUD_ENV: "staging" };

test("快照只接受本鏈、週期末、已確認區塊及完整摘要，離線設定不需外連", async () => {
  const fake = (overrides = {}, block = {}): typeof fetch => async (url, init) => {
    assert.equal(init?.redirect, "error");
    const api = "https://borg-explorer.caloud.tw/api/";
    if (url === api + "status") return Response.json({
      chainId: 28222, genesis: BORG_NODE.genesis, epochSlots: 14400, head: { number: 100809 }, finalized: 100808, ...overrides,
    });
    assert.equal(url, api + "block/100800");
    return Response.json({ number: 100800, hash, final: true, ...block });
  };
  const offline = async (): Promise<Response> => { throw new Error("unexpected external request"); };
  assert.equal(await checkpoint(pin, offline), pin);
  assert.equal(await checkpoint("genesis", offline), "genesis");
  assert.equal(await checkpoint("", fake()), pin);
  assert.match(await checkpoint("", fake({ finalized: 100799 })), /^86400:0x[0-9a-f]{64}$/);
  for (const bad of ["0:" + hash, "42:" + hash, "14400:0x1234", pin + " --mine"])
    await assert.rejects(checkpoint(bad, offline), /BORG_CHECKPOINT/);
  for (const meta of [{ genesis: hash }, { chainId: 1 }, { epochSlots: 10 }, { finalized: 100810 }])
    await assert.rejects(checkpoint("", fake(meta)), /最終確認/);
  for (const wrong of [{ final: false }, { number: 100801 }, { hash: "0x01" }])
    await assert.rejects(checkpoint("", fake({}, wrong)), /週期末/);
});

test("驗證容器不啟動連線或初始化資料，既有快照在重啟時沿用", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cafeca-bootstrap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const options of [{ ...env, CALOUD_ENV: "verify" }, { ...env, CAFECA_BORG_NODE: "0" }]) {
    assert.equal(startBorgPeer(options), undefined);
    await prepareBorg(options, dir);
    assert.equal(existsSync(join(dir, "genesis.json")), false);
  }
  assert.equal(startBorgPeer({ ...env, BORG_BOOTNODE: "/dns4/example.invalid/tcp/4720" }), undefined);
  await prepareBorg({ ...env, BORG_CHECKPOINT: pin }, dir);
  await prepareBorg(env, dir);
  assert.equal(readFileSync(join(dir, "checkpoint"), "utf8"), pin + "\n");
  assert.equal(JSON.parse(readFileSync(join(dir, "genesis.json"), "utf8")).config.chainId, BORG_NODE.chainId);
});

test("握手只公開短效摘要，過期、格式不符或驗證環境一律關閉", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cafeca-handshake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "proof");
  const before = process.env;
  process.env = { ...before, ...env, CAFECA_PEER_PROOF: file };
  t.after(() => { process.env = before; });
  const proof = hash.slice(2);
  assert.equal((await GET()).status, 404);
  for (const data of [{ proof, expires: 0 }, { proof, expires: Date.now() + 60000 }, { proof: "bad", expires: Date.now() + 5000 }]) {
    writeFileSync(file, JSON.stringify(data));
    assert.equal((await GET()).status, 404);
  }
  writeFileSync(file, JSON.stringify({ proof, expires: Date.now() + 9000, ignored: "not-public" }));
  const response = await GET();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { proof });
  process.env.CALOUD_ENV = "verify";
  assert.equal((await GET()).status, 404);
});

// Info: (20261228 - Luphia) 掛載與程序測試不連 Docker、不取用站台設定。實際容器及兩把 Passkey 的測試另由 test:web-deployment 執行。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pair, stageCredential, webJob } from "./dedicated/web-runner.mjs";

const hash = s => createHash("sha256").update(s).digest("hex");
function fixture(pilot = true) {
  const binding = { anchor: hash("site"), commit: "a".repeat(40), image: hash("image"), compose: hash("compose") };
  const rpId = pilot ? "test.caloud.tw" : "service.example.org";
  const origin = "https://" + rpId;
  const project = "sampleproject";
  const body = { ...binding, ...(pilot ? { isolation: "synthetic-only", pilot: { origin, project, chainId: 13303498,
    genesis: "0x" + hash("genesis") } } : { isolation: "production-only", operatorKeys: { [hash("one")]: [hash("1"), hash("2")] } }) };
  return { namespace: "sample-production", station: { v: 2, project, environment: "production", purpose: pilot ? "pilot" : "service",
    rpId, origin, volume: "business", generation: 3, custodians: ["a".repeat(43), "b".repeat(43)] },
    ...binding, release: { body, proofs: ["c".repeat(86), "d".repeat(86)] },
    signers: { contract: "e".repeat(43), worker: "f".repeat(43), acceptance: "g".repeat(43) } };
}
function job(spec, mode, supervised) {
  const buf = Buffer.from(JSON.stringify(spec));
  return webJob(buf, hash(buf), mode, supervised);
}
test("網站開站服務僅准指定映像、站台、用途、核准公鑰和固定命令", () => {
  const bytes = Buffer.from(JSON.stringify(fixture()));
  assert.throws(() => webJob(bytes, hash("replaced"), "relay"));
  assert.throws(() => webJob(bytes, hash(bytes), "sh"));
  for (const change of [
    s => s.namespace = "bad,mount", s => s.station.origin = "https://example.org",
    s => s.station.environment = "staging", s => s.signers.contract = s.station.custodians[0],
    s => s.release.body.pilot.chainId = 28222, s => s.release.body.compose = hash("changed"),
    s => s.image = hash("unverified"), s => s.signers.secret = "unknown", s => s.command = "sh",
    s => s.release.body.operatorKeys = {}, s => s.namespace = ["sample-production"],
  ]) {
    const spec = fixture();
    change(spec);
    assert.throws(() => job(spec, "relay"), /WEB_JOB_INVALID/);
  }
});
test("部署錢包及治理封套僅在無網路端，派送端只有專案內網及公開資料，不能取得鑰匙", () => {
  for (const pilot of [true, false]) {
    const spec = fixture(pilot);
    const signer = job(spec, "signer", true);
    assert.equal(signer.network, "none");
    assert.equal(signer.secret, "/run/cafeca-web-" + hash(JSON.stringify(spec)) + "/cafeca-deploy-wrap");
    assert.deepEqual(signer.volumes.filter(v => v.rw).map(v => v.path), ["/app/deployment-authority"]);
    const relay = job(spec,"relay",true);
    assert.equal(relay.network, "sample-production_default");
    assert(!relay.secret && !/wallet-vault|deployment-authority|cafeca-deploy-wrap/.test(relay.args.join(" ")));
    assert.deepEqual(relay.volumes.filter(v => v.rw).map(v => v.path), ["/app/deployment-ledger", "/app/deployment-inbox"]);
    assert.equal(relay.volumes.some(v => v.path === "/app/funding-ledger"), pilot);
    assert.equal(relay.env.BORG_CHAIN_ID, pilot ? "13303498" : "28222");
    for (const task of [signer, relay, job(spec, "provision"), job(spec, "commission")]) {
      assert.deepEqual(task.args.slice(-3), ["sha256:" + spec.image, "scripts/web-deployment.cjs", task.env.CAFECA_WEB_ROLE]);
      assert.equal(task.args[task.args.indexOf("--runtime") + 1], "runsc");
      assert.equal(task.args[task.args.indexOf("--log-driver") + 1], "none");
      assert.equal(task.args[task.args.indexOf("--pull") + 1], "never");
      assert(!/docker\.sock|\/app\/data|\/app\/deployments|--privileged|--publish|claim-wrap/.test(task.args.join(" ")));
      assert(!Object.keys(task.env).some(k => /WRAP|SECRET|PASSWORD|PRIVATE_KEY/.test(k)));
    }
    if (pilot) assert.throws(() => job(spec, "create-wallet"));
    else {
      const fresh = job(spec, "create-wallet");
      assert.equal(fresh.network, "none");
      assert.deepEqual(fresh.volumes, [{ name: "sample-production_cafeca-vault-deploy", path: "/app/wallet-vault", rw: true }]);
    }
  }
});
test("常駐服務綁定已加密的部署憑證，啟動時拒絕任意來源或缺少隔離目錄", () => {
  const unit = readFileSync(new URL("./dedicated/cafeca-web@.service", import.meta.url), "utf8");
  assert(unit.includes("LoadCredentialEncrypted=cafeca-deploy-wrap:/etc/cafeca/web/%i.cred"));
  assert(unit.includes("RuntimeDirectoryMode=0700") && unit.includes("Restart=on-failure") &&
    unit.includes("RestrictAddressFamilies=AF_UNIX") && !unit.includes("EnvironmentFile"));
  assert.throws(() => stageCredential(hash("absent")), /WEB_JOB_INVALID/);
});
test("雙向匿名管道自行完成交接，任一端退出時結束另一端", { timeout: 10_000 }, async () => {
  for (const status of [0, 7]) {
    const children = [];
    const code = await pair(role => {
      const script = role === "relay" ?
        'process.stdin.once("data", b => process.exit(b.toString() === "pong" ? ' + status + ' : 10)); process.stdout.write("ping")' :
        'process.stdin.on("data", b => process.stdout.write(b.toString() === "ping" ? "pong" : "error")); setInterval(()=>{},5000)';
      const c = spawn(process.execPath, ["-e", script], { env: {}, stdio: ["pipe","pipe","ignore"] });
      children.push(c);
      return c;
    });
    assert.equal(code, status);
    assert(children.every(c => c.exitCode !== null || c.signalCode));
  }
});

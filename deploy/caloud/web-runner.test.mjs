// Info: (20261228 - Luphia) 掛載與程序測試不連 Docker、不取用站台設定。實際容器及兩把 Passkey 的測試另由 test:web-deployment 執行。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pair, stageCredential, webJob } from "./dedicated/web-runner.mjs";
import { websiteTemplate } from "./dedicated/website.mjs";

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

// Info: (20261230 - Luphia) 以臨時保管人及假資料驗證同一份網站設定只在 production 載入原目錄。
const jsonHash = value => hash(JSON.stringify(value));
const encoded = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function websiteFixture() {
  const custodians = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const keys = ["1", "2", "3"].map(c => c.repeat(43));
  const certificate = (purpose, body) => ({ body, proofs: custodians.map(k => sign(null,
    Buffer.from(JSON.stringify(["CAFECA/activation/2", purpose, body])), k.privateKey).toString("base64url")) });
  const origin = "https://test1234.caloud.tw";
  const site = { project: "example", purpose: "pilot", environment: "production", rpId: "test1234.caloud.tw",
    origin, custodians: custodians.map(k => k.publicKey.export({ format: "jwk" }).x) };
  const supply = hash("sealed"), commit = "a".repeat(40), reviewed = "b".repeat(40);
  const genesis = "0x" + hash("dedicated");
  const trust = jsonHash(["trust", ...keys, null, null, null, "1", "13303498", "dedicated-v1", "web-v1"]);
  const source = certificate("pilot-release", { anchor: hash("anchor"), commit, trust, issued: Date.now() - 60000,
    pilot: { chainId: 13303498, origin, project: site.project, genesis, scopes: ["openid"] } });
  const policy = { v: 1, scope: "existing-directory", branch: "main", station: jsonHash(site),
    anchor: source.body.anchor, supply, source: jsonHash(source.body), genesis, trust, issued: Date.now(), expires: null };
  const signed = certificate("caloud-website-v1", policy);
  const base = [
    "services:", "  app:", "    build: ./app", "    environment:",
    "      CAFECA_PILOT_SUPPLY: sealed-v1", "      CAFECA_BORG_PROFILE: dedicated-v1",
    "      CAFECA_PREVIOUS_SUPPLY: '" + supply + "'", "      CAFECA_PREVIOUS_COMMIT: '" + commit + "'",
    "      CAFECA_PREVIOUS_GENESIS: '" + genesis + "'", "      CAFECA_DEPLOYMENT_MODE: web-v1",
    "    volumes:", "      - cafeca-orders:/app/deployment-inbox:ro", "      - cafeca-reward-status:/app/funding-ledger:ro",
    "      - cafeca-order-requests:/app/deployment-outbox", "    command:", "      - |",
    '        if [ "$$CALOUD_ENV" != production ]; then',
    "          unset CAFECA_PILOT_WRAP_KEY CAFECA_PILOT_SUPPLY CAFECA_PREVIOUS_SUPPLY CAFECA_PREVIOUS_COMMIT CAFECA_PREVIOUS_GENESIS",
    "        else", "          echo VOLUME_PROOF_OK", "          export CAFECA_STATION=" + encoded(site),
    '          if [ "$$CALOUD_COMMIT" = ' + reviewed + ' ] && [ "$$CALOUD_ORIGIN" = ' + origin + ' ]; then',
    ...["CONTRACT", "WORKER", "ACCEPTANCE"].map((role, i) => "            export CAFECA_" + role + "_SIGNER=" + keys[i]),
    "            if ! node --input-type=commonjs - <<'CAFECA_PIN'",
    '        if (process.env.CALOUD_COMMIT!=="' + reviewed + '" || trust!=="' + trust + '") process.exit(1);',
    "        CAFECA_PIN", "            then", "              unset CAFECA_CONTRACT_SIGNER", "              echo TRUST_BLOCKED",
    "            fi", "          fi", "        fi", "        exec node scripts/serve.mjs",
    "  borg-node:", "  cron:", "  borg-producer:", "  borg-reader:", "volumes:", "  app-data-v2: null", "",
  ].join("\n");
  return { base, source, signed, certificate };
}

test("同一份網站設定可供後續 main 發布，非 production 不帶入目錄權限", () => {
  const { base, source, signed } = websiteFixture();
  const { yaml, template } = websiteTemplate(base, hash(base), source, signed);
  assert.equal(hash(yaml), template);
  assert.equal(yaml.slice(yaml.indexOf("  borg-node:")), base.slice(base.indexOf("  borg-node:")));
  assert.doesNotMatch(yaml, /CAFECA_PREVIOUS|CALOUD_COMMIT|CAFECA_PIN/);
  assert.equal(yaml.split("export CAFECA_WEBSITE_POLICY=").length, 2);
  const command = yaml.split("      - |\n")[1].split("\n  borg-node:")[0].replaceAll("$$", "$")
    .replace("exec node scripts/serve.mjs", 'echo "$CAFECA_WEBSITE_POLICY:$CAFECA_PILOT_WRAP_KEY"');
  for (const stage of ["verify", "staging", "production"]) {
    const r = spawnSync("/bin/sh", ["-ec", command], { encoding: "utf8",
      env: { CALOUD_ENV: stage, CAFECA_PILOT_WRAP_KEY: "synthetic" } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), stage === "production" ? "VOLUME_PROOF_OK\n" + encoded(signed) + ":synthetic" : ":");
  }
});

test("拒絕錯誤模板、錯誤簽章、舊發布用途、額外權限、過期及非原封裝", () => {
  const { base, source, signed, certificate } = websiteFixture();
  const render = (s, old = source) => websiteTemplate(base, hash(base), old, s);
  assert.throws(() => websiteTemplate(base + "\n", hash(base), source, signed));
  for (const changed of [base.replace("deployment-inbox:ro", "deployment-inbox"),
    base.replace("services:", "services:\n# docker.sock"), base.replace("1".repeat(43), "4".repeat(43))])
    assert.throws(() => websiteTemplate(changed, hash(changed), source, signed));
  assert.throws(() => render({ ...signed, proofs: signed.proofs.slice(0, 1) }));
  assert.throws(() => render({ ...signed, proofs: [signed.proofs[0], signed.proofs[0]] }));
  assert.throws(() => render(certificate("pilot-release", signed.body)));
  assert.throws(() => render(signed, { ...source, body: { ...source.body, anchor: hash("other") } }));
  for (const change of [{ branch: "pr/1" }, { scope: "deploy" }, { extra: true }, { supply: hash("other") },
    { station: jsonHash("other") }, { genesis: "0x" + hash("other") }, { expires: Date.now() - 1000 }])
    assert.throws(() => render(certificate("caloud-website-v1", { ...signed.body, ...change })));
});

test("試辦註冊須另簽網站政策，五服務只改一行，可關閉註冊並保留原目錄", () => {
  const { base, source, signed, certificate } = websiteFixture();
  const issue = patch => certificate("caloud-website-v1", { ...signed.body, ...patch });
  const closed = issue({ issued: signed.body.issued - 2000 });
  const open = issue({ issued: signed.body.issued - 1000, scope: "pilot-registration" });
  const original = websiteTemplate(base, hash(base), source, closed);
  const change = (p, input = original.yaml) => websiteTemplate(input, hash(input), source, p);
  const next = change(open);
  assert.equal(next.yaml, original.yaml.replace(encoded(closed), encoded(open)));
  assert.deepEqual(websiteTemplate(base, hash(base), source, open), next);
  assert.equal(change(signed, next.yaml).yaml, original.yaml.replace(encoded(closed), encoded(signed)));
  assert.throws(() => change(closed, next.yaml));
  assert.throws(() => change({ ...closed, body: open.body }));
  assert.throws(() => change(issue({ ...open.body, supply: hash("other") })));
  assert.throws(() => change(open, original.yaml.replace(encoded(closed), encoded({ ...closed, body: open.body }))));
  assert.throws(() => change(open, original.yaml + "\n# CAFECA_WEBSITE_POLICY"));
  assert.throws(() => change(open, original.yaml.replace("unset CAFECA_WEBSITE_POLICY", "unset")));
  const script = next.yaml.split("      - |\n")[1].split("\n  borg-node:")[0].replaceAll("$$", "$")
    .replace("exec node scripts/serve.mjs", 'echo "$CAFECA_WEBSITE_POLICY:$CAFECA_PILOT_WRAP_KEY"');
  for (const stage of ["verify", "staging", "production"]) {
    const r = spawnSync("/bin/sh", ["-ec", script], { encoding: "utf8",
      env: { CALOUD_ENV: stage, CAFECA_PILOT_WRAP_KEY: "synthetic" } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), stage === "production" ? "VOLUME_PROOF_OK\n" + encoded(open) + ":synthetic" : ":");
  }
});

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { observe } from "./observe.mjs";

const site = "https://abcdefgh.caloud.tw";
const ref = "https://borg-explorer.caloud.tw";
const commit = "abcdef0";
const genesis = "0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c";
const blockHash = (n) => "0x" + n.toString(16).padStart(64, "0");
const leak = "NEVER_INCLUDE_IN_REPORT";

// Info: (20261225 - Luphia) 全部端點在程序內模擬，不開監聽、不連網。測試用公鑰的識別值由 WebCrypto 計算。
async function fixture(host = site) {
  const { crv, kty, x, y } = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  const digest = await crypto.subtle.digest("SHA-256", Buffer.from(JSON.stringify({ crv, kty, x, y })));
  const key = { crv, kty, x, y, alg: "ES256", use: "sig", kid: Buffer.from(digest).toString("base64url") };
  const discovery = {
    issuer: host, authorization_endpoint: host + "/authorize", token_endpoint: host + "/api/federation/token",
    pushed_authorization_request_endpoint: host + "/api/federation/par", require_pushed_authorization_requests: true,
    jwks_uri: host + "/api/federation/jwks", cafeca_status_endpoint: host + "/api/federation/status",
    cafeca_disclosure_jwks_uri: host + "/api/federation/disclosure-keys", response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"], id_token_signing_alg_values_supported: ["ES256"],
    subject_types_supported: ["pairwise"], token_endpoint_auth_methods_supported: ["client_secret_basic"],
    code_challenge_methods_supported: ["S256"], scopes_supported: ["openid", "l2", "pairwise_id", "receipt"],
    cafeca_modes_supported: ["A"],
  };
  const core = ["entryPoint", "accountImpl", "factory", "keyring", "recovery", "channelValidator",
    "channelManager", "attestation", "deviceDirectory", "paymaster"];
  const addresses = Object.fromEntries(core.map((n, i) => [n, "0x" + (i + 1).toString(16).padStart(40, "0")]));
  return {
    admin: { staff: null, bootstrap: false, setup: "complete" },
    wallet: { deployed: true, chainId: 28222, startBlock: 20, genesisHash: genesis, ...addresses },
    login: { protocol: "cafeca-private", enabled: true, versions: [2], ...discovery },
    config: { ...discovery }, keys: { keys: [key], cafeca_active_kid: key.kid, cafeca_next_keys: [] },
    health: { source: "project", status: "ready", stable: true, stableSeconds: 300, chainId: 28222, genesisHash: genesis, peers: 2, ageSeconds: 4, historyBase: 0 },
    height: [100, 102], tip: [101, 103], host,
  };
}

async function run(change = () => {}, host = site, stable = false, profile = {}) {
  const f = await fixture(host);
  change(f);
  const calls = [];
  let now = 1_000_000;
  const request = async (url, options) => {
    calls.push({ url, options });
    const i = stable ? Math.floor((now - 1_000_000) / 30_100) : Number(now > 1_000_000);
    const height = f.height[i];
    const routes = {
      [host + "/api/admin/session"]: f.admin,
      [host + "/.well-known/cafeca-configuration"]: f.login,
      [host + "/.well-known/openid-configuration"]: f.config,
      [host + "/api/federation/jwks"]: f.keys,
      [host + "/start"]: f.wallet,
      [host + "/api/rpc/health"]: { height, finalized: height, blockHash: blockHash(height), ...f.health },
      [ref + "/api/status"]: { chainId: 28222, genesis, finalized: f.tip[i] },
      [ref + "/api/block/" + height]: { number: height, final: true, hash: f.block ?? blockHash(height) },
    };
    if (!routes[url] || url.endsWith(f.fail ?? "none")) throw new Error(leak);
    const html = url.endsWith("/start");
    const headers = {
      "x-caloud-commit": url.endsWith(f.replaced ?? "none") ? "0000000" : commit,
      "content-type": html ? "text/html; charset=utf-8" : "application/json",
    };
    const status = url.endsWith("/api/rpc/health") ? f.http ?? 200 :
      url.endsWith("/api/admin/session") ? f.adminHttp ?? 200 : 200;
    const encoded = JSON.stringify(routes[url]);
    const mode = i === 0 && f.cold ? "syncing" : f.registration;
    const value = html ? "<script>window.__CAFECA_DEPLOYMENT__=" + encoded + ";</script>" +
      (mode ? '<div data-cafeca-registration="' + mode + '"></div>' : "") +
      (mode === "public-pilot" ? f.button ?? '<button data-testid="pilot-register">註冊</button>' : "") : encoded;
    return new Response(value, { headers, status });
  };
  const r = await observe(host + "/", commit, { ...profile, stable, request, time: () => now, pause: async (ms) => { now += ms; } });
  for (const { url, options } of calls) {
    assert.ok([host, ref].includes(new URL(url).origin));
    if (profile.dedicatedGenesis) assert.equal(new URL(url).origin, host);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
  }
  assert.ok(!JSON.stringify(r).includes(leak));
  return r;
}

test("專用鏈固定核准創世，只讀原站監督結果，區分公開註冊與已通過 Passkey 登記", async () => {
  const dedicatedGenesis = "0x" + "9".repeat(64);
  const dedicated = (change = () => {}) => run(f => {
    Object.assign(f.health, { chainId: 13303498, genesisHash: dedicatedGenesis });
    Object.assign(f.wallet, { chainId: 13303498, genesisHash: dedicatedGenesis,
      factory3: "0x" + "1".repeat(40), keyring2: "0x" + "2".repeat(40), recovery2: "0x" + "3".repeat(40) });
    f.height = Array.from({ length: 11 }, (_, i) => 100 + 15 * i);
    f.registration = "public-pilot";
    change(f);
  }, site, true, { dedicatedGenesis, requireRegistration: true });
  const result = await dedicated();
  assert.deepEqual(result.issues, []);
  assert.equal(result.reference, "project-supervisor");
  assert.equal(result.registration, "public-pilot");
  assert(result.samples.every(s => s.match === null && s.upstream === null && s.lagBlocks === null));
  assert(result.unverified.includes("independent-reference") && result.unverified.includes("passkey-registration"));
  assert.deepEqual((await dedicated(f => { f.cold = true; })).issues, []);
  const styled = '<button data-testid="pilot-register" class="btn-primary disabled:opacity-50 disabled:active:scale-100">註冊</button>';
  assert.deepEqual((await dedicated(f => { f.button = styled; })).issues, []);
  for (const button of ["", '<button disabled="" data-testid="pilot-register">註冊</button>',
    styled.replace("<button ", "<button disabled "), styled.replace(">註冊", ' disabled="">註冊')]) {
    assert.deepEqual((await dedicated(f => { f.button = button; })).issues, ["REGISTRATION_NOT_CONFIRMED"]);
  }
  for (const mode of ["closed", "syncing", "pilot", "open", undefined, leak]) {
    const denied = await dedicated(f => { f.registration = mode; });
    assert.deepEqual(denied.issues, ["REGISTRATION_NOT_CONFIRMED"]);
  }
  for (const [issue, change] of [
    ["PROJECT_CHAIN_UNCONFIRMED", f => { f.health.genesisHash = genesis; }],
    ["WALLET_NOT_CONFIRMED", f => { f.wallet.genesisHash = genesis; }],
    ["WALLET_NOT_CONFIRMED", f => { delete f.wallet.factory3; }],
    ["NODE_NOT_READY", f => { f.health.blockHash = "missing"; }],
    ["HISTORY_UNCONFIRMED", f => { f.health.historyBase = 1; }],
    ["PROGRESS_UNCONFIRMED", f => { f.height[3] = f.height[2]; }],
    ["SUPERVISOR_UNCONFIRMED", f => { f.health.stableSeconds = 299; }],
  ]) assert((await dedicated(change)).issues.includes(issue));
  for (const wrong of ["", genesis, "0x" + "0".repeat(64), "0x123"])
    await assert.rejects(observe(site, commit, { dedicatedGenesis: wrong }), /BAD_CHAIN/);
  await assert.rejects(observe(site, commit, { requireRegistration: true }), /BAD_CHAIN/);
  await assert.rejects(observe("https://abcdefghijkl.caloud.tw", commit, { dedicatedGenesis }), /BAD_CHAIN/);
});

test("五分鐘內每次間隔都要前進，中途停滯或離線不能只憑兩端判定成功", async () => {
  const changes = (stop) => (f) => {
    f.height = Array.from({ length: 11 }, (_, i) => 100 + (stop && i === 5 ? 4 : i));
    f.tip = Array.from({ length: 11 }, (_, i) => 101 + i);
  };
  const valid = await run(changes(false), site, true);
  assert.deepEqual(valid.issues, []);
  assert.equal(valid.samples.length, 11);
  const warming = await run(f => { changes(false)(f); f.health.stableSeconds = 299; }, site, true);
  assert.deepEqual(warming.issues, ["SUPERVISOR_UNCONFIRMED"]);
  assert.ok(valid.samples.at(-1).at - valid.samples[0].at >= 300_000);
  assert.deepEqual((await run(changes(true), site, true)).issues, ["PROGRESS_UNCONFIRMED"]);
});

test("兩次同高比對通過也不能核准上線", async () => {
  const r = await run();
  assert.deepEqual(r.issues, []);
  assert.equal(r.releaseMatched, true);
  assert.equal(r.scope, "public-observations-only");
  assert.equal(r.admin, "staff-exists");
  assert.equal(r.wallet, "declared");
  assert.equal(r.privateLogin, "metadata-present");
  assert.equal(r.samples[1].at - r.samples[0].at, 12_100);
  assert.ok(r.unverified.includes("two-institution-login"));
  assert.equal((await run(undefined, "https://abcdefghijkl.caloud.tw")).environment, "staging");
});

test("離線節點仍能辨別同高相符、落後及停止前進，停用探索不應被視為成功", async () => {
  const r = await run((f) => {
    f.http = 503;
    f.health = { ...f.health, status: "disconnected", ageSeconds: 40_000, peers: 0 };
    f.height = [100, 100];
    f.tip = [200, 202];
    f.login = { protocol: "cafeca-private", enabled: false, versions: [] };
    f.admin.setup = "missing";
    f.wallet = { chainId: 28222, deployed: false };
  });
  assert.equal(r.admin, "missing");
  assert.equal(r.wallet, "unconfigured");
  assert.equal(r.privateLogin, "disabled");
  assert.ok(r.samples.every((s) => s.match && s.http === 503 && !s.fresh));
  assert.deepEqual(r.samples.map((s) => s.lagBlocks), [100, 102]);
  assert.deepEqual(r.issues, ["ADMIN_NOT_CONFIRMED", "WALLET_NOT_CONFIRMED", "PRIVATE_LOGIN_NOT_CONFIRMED",
    "NODE_NOT_READY", "TIP_GAP", "PROGRESS_UNCONFIRMED"]);
});

test("只讀 Caloud 指定網址，不接受自訂目的、憑證、路徑或驗證環境", async () => {
  let calls = 0;
  const opts = { request: () => { calls++; }, pause: async () => {} };
  for (const invalid of ["http://abcdefgh.caloud.tw", site + "//", site + "?a", site + "/admin", site + ".evil",
    "https://user@abcdefgh.caloud.tw", "https://abcdefghijklmnop.caloud.tw", "https://localhost", site + ":443"]) {
    await assert.rejects(observe(invalid, commit, opts), /BAD_TARGET/);
  }
  await assert.rejects(observe(site, "main", opts), /BAD_TARGET/);
  assert.equal(calls, 0);
});

test("拒絕跨來源探索、額外鏈資訊、模式錯配、金鑰與預告失配", async () => {
  for (const change of [
    (f) => { f.login.jwks_uri = "https://other.example/jwks"; },
    (f) => { f.config.issuer += "/old"; },
    (f) => { f.config.scopes_supported = ["openid"]; },
    (f) => { f.login.contracts = { account: leak }; },
    (f) => { f.config.account = leak; },
    (f) => { f.keys.secret = leak; },
    (f) => { f.login.scopes_supported = f.config.scopes_supported = ["openid", "pairwise_id"]; },
    (f) => { f.login.versions = [1]; },
    (f) => { f.login.cafeca_modes_supported = ["A", "B"]; },
    (f) => { f.keys.keys[0].d = leak; },
    (f) => { f.keys.keys[0].kid = f.keys.cafeca_active_kid = "a".repeat(43); },
    (f) => { f.keys.cafeca_next_keys = [f.keys.keys[0]]; },
    (f) => { f.keys.cafeca_active_kid = "next"; },
    (f) => { f.keys.keys = []; },
  ]) assert.equal((await run(change)).privateLogin, "invalid");
});

test("註冊開放、失效、儲存封鎖與無回應各自辨識，不能據此推定已有可用管理員", async () => {
  for (const [setup, status] of [["expired", "expired"], ["invalid", "invalid"], ["ready", "enrollment-open"]]) {
    const r = await run((f) => { f.admin = { staff: null, setup, bootstrap: setup === "ready" }; });
    assert.equal(r.admin, status);
    assert.ok(r.issues.includes("ADMIN_NOT_CONFIRMED"));
  }
  const locked = await run((f) => { f.admin = { error: "STORAGE_LOCKED" }; f.adminHttp = 503; });
  assert.equal(locked.admin, "locked");
  const unknown = await run((f) => { f.fail = "/session"; });
  assert.equal(unknown.admin, "unknown");
  assert.equal(unknown.releaseMatched, false);
});

test("無法驗證、版本改變、資料超限與骨幹欄位缺漏都不通過", async () => {
  for (const [field, change] of [
    ["RELEASE_UNKNOWN_OR_CHANGED", (f) => { f.replaced = "/jwks"; }],
    ["ADMIN_NOT_CONFIRMED", (f) => { f.admin = { staff: null, bootstrap: true, setup: "ready" }; }],
    ["ADMIN_NOT_CONFIRMED", (f) => { f.admin.staff = { name: leak }; }],
    ["ADMIN_NOT_CONFIRMED", (f) => { f.admin.extra = leak.repeat(20_000); }],
    ["WALLET_NOT_CONFIRMED", (f) => { f.wallet.factory = f.wallet.keyring; }],
    ["WALLET_NOT_CONFIRMED", (f) => { delete f.wallet.attestation; }],
    ["WALLET_NOT_CONFIRMED", (f) => { f.fail = "/start"; }],
    ["HISTORY_UNCONFIRMED", (f) => { f.health.historyBase = 15; }],
    ["HISTORY_UNCONFIRMED", (f) => { f.wallet.startBlock = 200; }],
    ["NODE_NOT_READY", (f) => { f.health.finalized = 99; }],
    ["NODE_NOT_READY", (f) => { f.health.ageSeconds = 61; }],
    ["PROJECT_CHAIN_UNCONFIRMED", (f) => { f.health.genesisHash = blockHash(0); }],
    ["REFERENCE_UNCONFIRMED", (f) => { f.block = blockHash(1); }],
    ["REFERENCE_UNCONFIRMED", (f) => { f.fail = "/status"; }],
    ["PROGRESS_UNCONFIRMED", (f) => { f.tip = [103, 103]; }],
    ["TIP_GAP", (f) => { f.tip = [104, 106]; }],
  ]) assert.ok((await run(change)).issues.includes(field), field);
});

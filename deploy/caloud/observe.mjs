import { createHash, createPublicKey } from "node:crypto";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

// Info: (20261225 - Luphia) 公開預檢只讀取已知端點。報告不可用作核准、金鑰可用性或使用者登入的證明。
const explorer = "https://borg-explorer.caloud.tw/api";
const genesis = "0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c";
const dedicatedId = 13303498;
const sitePattern = /^https:\/\/([a-z0-9]{8}|[a-z0-9]{12})\.caloud\.tw\/?$/;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const hash = (s) => typeof s === "string" && /^0x[a-f0-9]{64}$/.test(s);
const arrayOf = (value, expected) => Array.isArray(value) && value.length === 1 && value[0] === expected;
const discoveryFields = [
  "issuer", "authorization_endpoint", "token_endpoint", "pushed_authorization_request_endpoint",
  "require_pushed_authorization_requests", "jwks_uri", "cafeca_status_endpoint", "cafeca_disclosure_jwks_uri",
  "response_types_supported", "grant_types_supported", "id_token_signing_alg_values_supported",
  "subject_types_supported", "token_endpoint_auth_methods_supported", "code_challenge_methods_supported",
  "scopes_supported", "cafeca_modes_supported",
];

async function read(url, request) {
  try {
    const r = await request(url, {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
    const html = url.endsWith("/start");
    const mime = r.headers.get("content-type")?.split(";")[0];
    const limit = html ? 2_097_152 : 262_144;
    if (mime !== (html ? "text/html" : "application/json") || Number(r.headers.get("content-length")) > limit) {
      await r.body?.cancel();
      return {};
    }
    const data = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > limit) return {};
      data.push(chunk);
    }
    const raw = Buffer.concat(data).toString("utf8");
    // Info: (20261225 - Luphia) 只讀 layout 公開的 JSON，不執行頁面指令碼。格式不存在視為未知。
    const text = html ? raw.match(/window\.__CAFECA_DEPLOYMENT__=(\{[^<]*?\});/)?.[1] : raw;
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    const registration = html ? raw.match(/<div data-cafeca-registration="(open|public-pilot|pilot|closed|syncing)"/)?.[1] : undefined;
    const button = html && raw.match(/<button\b[^>]*\sdata-testid="pilot-register"[^>]*>/)?.[0];
    // Info: (20261231 - Luphia) 只檢查 HTML 布林屬性。按鈕一直帶有 disabled:opacity-50 等樣式。
    const signup = !!button && !/\sdisabled(?=[\s=/>])/i.test(button.replace(/"[^"]*"|'[^']*'/g, ""));
    return { status: r.status, revision: r.headers.get("x-caloud-commit"), body, registration, signup };
  } catch {
    return {};
  }
}

function adminState({ status, body }) {
  if (status === 503 && body?.error === "STORAGE_LOCKED") return "locked";
  if (status !== 200 || body?.staff !== null) return "unknown";
  if (body.bootstrap === true && body.setup === "ready") return "enrollment-open";
  if (body.bootstrap !== false) return "unknown";
  if (body.setup === "complete") return "staff-exists";
  return ["missing", "invalid", "expired"].includes(body.setup) ? body.setup : "unknown";
}

function walletState({ status, body: d }, pin) {
  if (status !== 200 || d?.chainId !== (pin ? dedicatedId : 28222)) return "unknown";
  if (d.deployed === false) return "unconfigured";
  const core = ["entryPoint", "accountImpl", "factory", "keyring", "recovery", "channelValidator",
    "channelManager", "attestation", "deviceDirectory", "paymaster"].map((name) => d[name]);
  if (pin) core.push(d.factory3, d.keyring2, d.recovery2);
  const addresses = core.every((a) => typeof a === "string" && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a));
  return d.deployed === true && d.genesisHash === (pin ?? genesis) && count(d.startBlock) &&
    addresses && new Set(core.map((a) => a.toLowerCase())).size === core.length ? "declared" : "invalid";
}

function validDiscovery(d, site, extended = false) {
  const scopes = d?.scopes_supported;
  const fields = extended ? [...discoveryFields, "protocol", "enabled", "versions"] : discoveryFields;
  return d?.issuer === site && Object.keys(d).every((field) => fields.includes(field)) &&
    Array.isArray(scopes) && scopes.includes("openid") && scopes.length === new Set(scopes).size &&
    (!scopes.includes("pairwise_id") || scopes.includes("l2")) &&
    scopes.every((s) => ["openid", "l2", "pairwise_id", "receipt"].includes(s)) &&
    arrayOf(d.cafeca_modes_supported, "A") && arrayOf(d.response_types_supported, "code") &&
    arrayOf(d.grant_types_supported, "authorization_code") && arrayOf(d.token_endpoint_auth_methods_supported, "client_secret_basic") &&
    d.require_pushed_authorization_requests === true && arrayOf(d.code_challenge_methods_supported, "S256") &&
    arrayOf(d.id_token_signing_alg_values_supported, "ES256") && arrayOf(d.subject_types_supported, "pairwise") &&
    d.authorization_endpoint === site + "/authorize" && d.token_endpoint === site + "/api/federation/token" &&
    d.pushed_authorization_request_endpoint === site + "/api/federation/par" &&
    d.cafeca_disclosure_jwks_uri === site + "/api/federation/disclosure-keys" &&
    d.cafeca_status_endpoint === site + "/api/federation/status" && d.jwks_uri === site + "/api/federation/jwks";
}

function publicKeyMatches(k) {
  if (!k || k.alg !== "ES256" || k.kty !== "EC" || k.crv !== "P-256" || k.use !== "sig" ||
    Object.keys(k).some((key) => !["alg", "kty", "crv", "use", "kid", "x", "y"].includes(key)) ||
    ![k.x, k.y].every((s) => typeof s === "string" && /^[\w-]{43}$/.test(s))) return false;
  try {
    const key = { crv: k.crv, kty: k.kty, x: k.x, y: k.y };
    const jwk = createPublicKey({ key, format: "jwk" }).export({ format: "jwk" });
    return jwk.x === k.x && jwk.y === k.y &&
      createHash("sha256").update(JSON.stringify(key)).digest("base64url") === k.kid;
  } catch {
    return false;
  }
}

async function federationState(page, site, get) {
  const d = page.body;
  if (page.status !== 200 || d?.protocol !== "cafeca-private") return "unknown";
  if (d.enabled === false && Array.isArray(d.versions) && d.versions.length === 0 &&
    Object.keys(d).length === 3) return "disabled";
  if (d.enabled !== true || !arrayOf(d.versions, 2) || !validDiscovery(d, site, true)) return "invalid";
  // Info: (20261225 - Luphia) 絕不連往探索文件提供的其他位置，也不把預告公鑰視為現役。
  const [config, jwks] = await Promise.all([get("/.well-known/openid-configuration"), get("/api/federation/jwks")]);
  const keys = jwks.body?.keys;
  const active = keys?.[0];
  const next = jwks.body?.cafeca_next_keys;
  return config.status === 200 && validDiscovery(config.body, site) &&
    config.body.scopes_supported.length === d.scopes_supported.length &&
    d.scopes_supported.every((s) => config.body.scopes_supported.includes(s)) && jwks.status === 200 &&
    Object.keys(jwks.body).every((k) => ["keys", "cafeca_active_kid", "cafeca_next_keys"].includes(k)) &&
    Array.isArray(keys) && keys.length === 1 && publicKeyMatches(active) && active.kid === jwks.body.cafeca_active_kid &&
    Array.isArray(next) && next.length <= 1 && next.every((key) => publicKeyMatches(key) && key.kid !== active.kid)
    ? "metadata-present" : "invalid";
}

async function sample(get, request, time, pin) {
  const local = await get("/api/rpc/health");
  const at = time();
  const d = local.body ?? {};
  const height = count(d.height) ? d.height : null;
  // Info: (20261231 - Luphia) 專用鏈只比對事前核准的創世與站內雙節點監看結果，不向共用鏈查詢，也不把站內回報當作外部佐證。
  const [reference, block] = pin || d.chainId === dedicatedId ? [{}, {}] : await Promise.all([
    read(explorer + "/status", request),
    height === null ? {} : read(explorer + "/block/" + height, request),
  ]);
  const tip = reference.body?.finalized;
  const chain = d.source === "project" && d.chainId === (pin ? dedicatedId : 28222) && d.genesisHash === (pin ?? genesis);
  const sameChain = reference.status === 200 && reference.body.chainId === 28222 && reference.body.genesis === genesis;
  const match = sameChain && chain && block.status === 200 && block.body.final === true &&
    block.body.number === height && hash(d.blockHash) && block.body.hash === d.blockHash;
  const fresh = local.status === 200 && d.status === "ready" && hash(d.blockHash) && count(d.ageSeconds) && d.ageSeconds <= 60 &&
    count(d.peers) && d.peers > 0 && height > 0 && height === d.finalized && count(d.historyBase) && d.historyBase < height;
  const upstream = sameChain && count(tip) ? tip : null;
  return {
    at, height, upstream, lagBlocks: upstream !== null && height !== null ? upstream - height : null,
    supervisorStable: d.stable === true && count(d.stableSeconds) && d.stableSeconds >= 300,
    match: pin ? null : match, chain, fresh, http: local.status ?? null,
    peers: count(d.peers) ? d.peers : null, ageSeconds: count(d.ageSeconds) ? d.ageSeconds : null,
    historyBase: count(d.historyBase) ? d.historyBase : null,
    status: ["ready", "disconnected", "unavailable", "wrong-chain", "syncing"].includes(d.status) ? d.status : "unknown",
  };
}

export async function observe(site, commit, { request = fetch, pause = delay, time = Date.now, stable = false,
  dedicatedGenesis: pin, requireRegistration = false } = {}) {
  const match = typeof site === "string" && sitePattern.exec(site);
  if (!match || typeof commit !== "string" || !/^[a-f0-9]{7}$/.test(commit)) throw new TypeError("BAD_TARGET");
  const environment = match[1].length === 8 ? "production" : "staging";
  if ((pin !== undefined && (!hash(pin) || pin === genesis || /^0x0+$/.test(pin) || environment !== "production")) ||
      (requireRegistration && !pin)) throw new TypeError("BAD_CHAIN");
  site = site.replace(/\/$/, "");
  const revisions = [];
  const get = async (path) => {
    const response = await read(site + path, request);
    revisions.push(response.revision);
    return response;
  };
  const first = await sample(get, request, time, pin);
  const [admin, initial, discovery] = await Promise.all([
    get("/api/admin/session"), get("/start"), get("/.well-known/cafeca-configuration"),
  ]);
  const login = await federationState(discovery, site, get);
  const samples = [first];
  for (let i = 1; i <= (stable ? 10 : 1); i++) {
    await pause(Math.max(0, (stable ? 30_100 : 12_100) - (time() - samples.at(-1).at)));
    samples.push(await sample(get, request, time, pin));
  }
  // Info: (20261231 - Luphia) 冷啟動時入口仍可能在等待五分鐘同步。在最後一個樣本後讀取當下頁面。
  const wallet = pin ? await get("/start") : initial;
  const issues = [];
  if (!revisions.every((v) => v === commit)) issues.push("RELEASE_UNKNOWN_OR_CHANGED");
  const adminStatus = adminState(admin);
  if (adminStatus !== "staff-exists") issues.push("ADMIN_NOT_CONFIRMED");
  const d = wallet.body;
  const walletStatus = walletState(wallet, pin);
  if (walletStatus !== "declared") issues.push("WALLET_NOT_CONFIRMED");
  const registration = wallet.status === 200 ? wallet.registration ?? "unknown" : "unknown";
  if (requireRegistration && (registration !== "public-pilot" || !wallet.signup || walletStatus !== "declared"))
    issues.push("REGISTRATION_NOT_CONFIRMED");
  if (login !== "metadata-present") issues.push("PRIVATE_LOGIN_NOT_CONFIRMED");
  if (samples.some((s) => !s.chain)) issues.push("PROJECT_CHAIN_UNCONFIRMED");
  if (samples.some((s) => !s.fresh)) issues.push("NODE_NOT_READY");
  if ((stable || pin) && environment === "production" && !samples.at(-1).supervisorStable) issues.push("SUPERVISOR_UNCONFIRMED");
  if (!pin && samples.some((s) => !s.match)) issues.push("REFERENCE_UNCONFIRMED");
  if (!pin && samples.some((s) => s.lagBlocks === null || s.lagBlocks < 0 || s.lagBlocks > 3))
    issues.push("TIP_GAP");
  if ((stable && samples.at(-1).at - first.at < 300_000) || samples.slice(1).some((s, i) =>
    s.at - samples[i].at < 12_000 || s.at - samples[i].at > 55_000 || samples[i].height === null ||
    s.height === null || s.height <= samples[i].height || (!pin && (samples[i].upstream === null || s.upstream === null ||
    s.upstream <= samples[i].upstream)))) issues.push("PROGRESS_UNCONFIRMED");
  if (samples.some((s) => s.historyBase === null || (environment === "production" && s.historyBase !== 0) ||
    (walletStatus === "declared" && (d.startBlock > s.height || (s.historyBase > 0 && d.startBlock <= s.historyBase)))))
    issues.push("HISTORY_UNCONFIRMED");
  return {
    scope: "public-observations-only", environment, expectedCommit: commit, releaseMatched: revisions.every((v) => v === commit),
    admin: adminStatus, registration, reference: pin ? "project-supervisor" : "shared-explorer",
    wallet: walletStatus, privateLogin: login, samples, issues,
    unverified: ["volume", "staff-possession", "contract-authority", "key-isolation", "two-institution-login", "L2",
      "passkey-registration", ...(pin ? ["independent-reference"] : [])],
  };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      stable: { type: "boolean" }, "dedicated-genesis": { type: "string" }, "require-registration": { type: "boolean" },
    } });
    if (positionals.length !== 2) throw new TypeError("BAD_TARGET");
    const report = await observe(...positionals, { stable: values.stable, dedicatedGenesis: values["dedicated-genesis"],
      requireRegistration: values["require-registration"] });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.issues.length ? 2 : 0;
  } catch {
    console.error("node deploy/caloud/observe.mjs https://<host>.caloud.tw <commit7> [--stable] [--dedicated-genesis <0x...> [--require-registration]]");
    process.exitCode = 1;
  }
}

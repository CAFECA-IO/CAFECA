import { calculateJwkThumbprint } from "jose";
import { acceptanceVersion, loginScopes, requiredChecks } from "../src/lib/acceptance";
import { beginLogin, currentL2, currentLogin, finishLogin, type Attempt, type Institution } from "./cafeca-private";

function requireTest(value: unknown): asserts value {
  if (!value) throw new Error("ACCEPTANCE_FAILED");
}
const exact = (item: object, keys: string[]) => requireTest(Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item, k)));
const opaque = (v: string) => /^[\w-]{43}$/.test(v);

// Info: (20261225 - Luphia) 固定從已核准來源查詢，不追蹤重新導向，也不將探索文件回傳的網址當成新的信任根。
export async function verifyDiscovery(issuer: string) {
  requireTest(new URL(issuer).origin === issuer && issuer.startsWith("https://"));
  const get = async (path: string) => {
    const response = await fetch(issuer + path, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000) });
    requireTest(response.ok && response.headers.get("content-type")?.startsWith("application/json") &&
      response.headers.get("cache-control")?.includes("no-store") && response.headers.get("referrer-policy") === "no-referrer");
    return response.json();
  };
  const [first, second, keys] = await Promise.all([
    get("/.well-known/cafeca-configuration"), get("/.well-known/openid-configuration"), get("/api/federation/jwks"),
  ]);
  const expected = {
    issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/api/federation/token",
    pushed_authorization_request_endpoint: issuer + "/api/federation/par", require_pushed_authorization_requests: true,
    jwks_uri: issuer + "/api/federation/jwks", cafeca_status_endpoint: issuer + "/api/federation/status",
    cafeca_disclosure_jwks_uri: issuer + "/api/federation/disclosure-keys",
    response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
    id_token_signing_alg_values_supported: ["ES256"], subject_types_supported: ["pairwise"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"], code_challenge_methods_supported: ["S256"],
    scopes_supported: ["openid", "l2", "pairwise_id", "receipt"], cafeca_modes_supported: ["A"],
  };
  for (const [source, template] of [[first, { ...expected, protocol: "cafeca-private", enabled: true, versions: [2] }], [second, expected]]) {
    exact(source, Object.keys(template));
    for (const [k, v] of Object.entries(template)) requireTest(JSON.stringify(source[k]) === JSON.stringify(v));
  }
  exact(keys, ["keys", "cafeca_active_kid", "cafeca_next_keys"]);
  requireTest(keys.keys.length === 1 && Array.isArray(keys.cafeca_next_keys) && keys.cafeca_next_keys.length <= 1 &&
    keys.cafeca_active_kid === keys.keys[0].kid && keys.cafeca_active_kid !== keys.cafeca_next_keys[0]?.kid);
  for (const k of [...keys.keys, ...keys.cafeca_next_keys]) {
    exact(k, ["x", "y", "kid", "kty", "crv", "use", "alg"]);
    requireTest(k.kty === "EC" && k.crv === "P-256" && k.use === "sig" && k.alg === "ES256" &&
      opaque(k.x) && opaque(k.y) && k.kid === await calculateJwkThumbprint(k));
  }
  return keys.cafeca_active_kid as string;
}

type TestAccount = "A" | "B" | "C";
export type Runner = {
  institution: Institution;
  authorize: (url: string, account: TestAccount, allow: boolean, attempt: Attempt) => Promise<string>;
};
type Sample = { sub: string; pair?: string; receipt?: string };
type Matrix = Sample[][];
const schedule = ["A", "B", "C", "A"] as const;

// Info: (20261225 - Luphia) 只在隔離驗收後端記憶體比較，輸出為件數。機構不可傳送正式會員資料參與比對。
export function comparePilot(scope: string, rows: Matrix) {
  requireTest((loginScopes as readonly string[]).includes(scope) && rows.length === 2);
  const subs = new Set<string>(), pairs = new Set<string>(), receipts = new Set<string>();
  for (const values of rows) {
    requireTest(values.length === 4 && values[0].sub === values[3].sub);
    for (const [i, v] of values.entries()) {
      requireTest(Object.keys(v).every(k => ["sub", "pair", "receipt"].includes(k)) && opaque(v.sub));
      if (i !== 3) subs.add(v.sub);
      if (scope.includes("pairwise_id")) {
        requireTest(v.pair && /^0x[0-9a-f]{64}$/i.test(v.pair) && !/^0x0+$/.test(v.pair));
        requireTest(i === 2 ? v.pair.toLowerCase() !== values[0].pair?.toLowerCase() :
          v.pair.toLowerCase() === values[0].pair?.toLowerCase());
        pairs.add(v.pair.toLowerCase());
      } else requireTest(v.pair === undefined);
      if (scope.includes("receipt")) {
        requireTest(v.receipt && opaque(v.receipt));
        receipts.add(v.receipt);
      } else requireTest(v.receipt === undefined);
    }
  }
  requireTest(subs.size === 6 && pairs.size === (scope.includes("pairwise_id") ? 4 : 0) &&
    receipts.size === (scope.includes("receipt") ? 8 : 0) && [...receipts].every(v => !subs.has(v)));
  return { sameAccount: 2, accountsDistinct: 6, sitesDistinct: 3, claimAllowlist: 8,
    ...(pairs.size ? { samePerson: 2, differentPerson: 2, differentInstitution: 2 } : {}) };
}

// Info: (20261225 - Luphia) authorize 由兩家驗收後端各自實作，負責持有短期工作階段並使用真實瀏覽器及 Passkey，禁止模擬正式資格。
export async function exerciseLogin(runners: [Runner, Runner], scope: string) {
  const [a, b] = runners.map(r => r.institution);
  requireTest(a.clientId !== b.clientId && a.issuer === b.issuer && new Set([a.redirect, b.redirect, a.issuer]
    .map(url => new URL(url).hostname)).size === 3 && (loginScopes as readonly string[]).includes(scope));
  const kid = await verifyDiscovery(a.issuer);
  const rows: Matrix = [];
  const want = { pairwise: scope.includes("pairwise_id"), l2: scope.includes("l2"), receipt: scope.includes("receipt") };
  for (const { institution: c, authorize } of runners) {
    const samples: Sample[] = [];
    for (const account of [...schedule, "deny"] as const) {
      const { attempt, url } = await beginLogin(c, want);
      requireTest(attempt.scope === scope && attempt.state !== attempt.nonce);
      const callback = await authorize(url, account === "deny" ? "A" : account, account !== "deny", structuredClone(attempt));
      let used = false;
      const take = async (state: string) => {
        if (used || state !== attempt.state) return null;
        used = true;
        return attempt;
      };
      if (account === "deny") {
        requireTest(new URL(callback).searchParams.get("error") === "access_denied");
        const rejected = await finishLogin(c, callback, take).then(() => false, () => true);
        requireTest(rejected && used);
        continue;
      }
      const login = await finishLogin(c, callback, take);
      requireTest(used && login.l2 === want.l2 && await currentLogin(c, login.sub, login.access));
      if (want.l2) requireTest(await currentL2(c, login.sub, login.access));
      requireTest(await finishLogin(c, callback, take).then(() => false, () => true));
      samples.push({ sub: login.sub, pair: login.pairwise_id, receipt: login.receipt });
    }
    rows.push(samples);
  }
  requireTest(kid === await verifyDiscovery(a.issuer));
  const checks = { ...comparePilot(scope, rows), issuer: 2, endpoints: 2, currentKey: 2, httpsCallbacks: 2, consent: 8, deny: 2 };
  return { version: acceptanceVersion, checks, outstanding: requiredChecks(scope).filter(k => !Object.hasOwn(checks, k)) };
}

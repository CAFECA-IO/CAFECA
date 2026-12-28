import { projectNodeEnabled } from "@/server/borg-node";
import { allowLegacy, directory, ensure } from "@/server/federation/vault";
import { discovery } from "@/server/federation/tokens";
import { response } from "@/server/federation/http";
import { read } from "@/server/store";
import { DEPLOYMENT, CHAIN_ID, EXPLORER, NETWORK } from "@/lib/config";
import { CREDENTIAL_CLAIMS, CREDENTIAL_TTL } from "@/lib/kyc-credential";
import { CLAIMS, SIGNIN_VERSION } from "@/lib/signin";
import { BASES, FIELDS, disclosureJwks } from "@/server/disclosure";

/**
 * Info: (20261224 - Luphia)
 * GET /.well-known/cafeca-configuration（next.config rewrite 到這裡）
 * 私密登入只公布機構登入所需的端點與範圍。舊錢包與鏈設定只供本機示範。
 */
/**
 * Info: (20260929 - Luphia)
 * 對外網址：PUBLIC_ORIGIN 優先；沒有設定時依反向代理的 X-Forwarded-Host／X-Forwarded-Proto 推算，
 * 避免部署在代理後方時公布成 http://localhost:10002。
 */
function publicOrigin(req: Request): string {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN.replace(/\/+$/, "");
  const h = req.headers;
  const host = h.get("x-forwarded-host")?.split(",")[0].trim() || h.get("host");
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(req.url).protocol.replace(":", "");
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}

export async function GET(req: Request) {
  // Info: (20261228 - Luphia) 專用鏈待核准期間可查詢服務狀態，不公布登入端點、帳戶、機構或尚未核實的新鏈。
  if (process.env.CAFECA_STORAGE_LOCKED === "1" && process.env.CAFECA_AWAITING_CHAIN === "1")
    return response(async () => ({ protocol: "cafeca-private", enabled: false, versions: [], status: "awaiting-chain-review" }));
  if (!(await allowLegacy())) {
    return response(async () => {
      const s = await read();
      if (!process.env.CAFECA_FEDERATION && !s.federation) return { protocol: "cafeca-private", enabled: false, versions: [] };
      ensure(directory(s).mode === "private", "temporarily_unavailable", 503);
      return { ...discovery(), protocol: "cafeca-private", enabled: true, versions: [2] };
    });
  }
  const origin = publicOrigin(req);
  const body = {
    issuer: origin,
    protocol: "cafeca-signin",
    versions: [SIGNIN_VERSION],
    authorization_endpoint: `${origin}/dl/auth`,
    custom_scheme: "cafeca://auth",
    sdk: `${origin}/sdk/cafeca-connect.js`,
    modes: ["popup", "redirect", "post"],
    channel: { endpoint: `${origin}/dl/sign`, relay: `${origin}/api/channel`, methods: ["sign_message", "sign_typed_data"], max_ttl_seconds: 30 * 24 * 3600 },
    claims_supported: CLAIMS,
    max_ttl_seconds: 600,
    chain: { id: CHAIN_ID, rpc: (!projectNodeEnabled() && process.env.PUBLIC_RPC_URL?.trim()) || `${origin}/api/rpc`, explorer: EXPLORER, network: NETWORK.key },
    contracts: DEPLOYMENT.deployed
      ? { factory: DEPLOYMENT.factory, keyring: DEPLOYMENT.keyring, attestation: DEPLOYMENT.attestation, recovery: DEPLOYMENT.recovery, entryPoint: DEPLOYMENT.entryPoint, identityRegistry: DEPLOYMENT.identityRegistry ?? null }
      : null,
    eip712: { name: "CAFECA Sign-In", version: "1", primaryType: "SignIn", verifyingContract: "<account>" },
    kyc_credential: {
      claims: CREDENTIAL_CLAIMS,
      eip712: { name: "CAFECA KYC Credential", version: "1", primaryType: "KycCredential", verifyingContract: DEPLOYMENT.identityRegistry ?? null },
      max_ttl_seconds: CREDENTIAL_TTL,
    },
    // Info: (20260929 - Luphia) 依賴方資料調閱（須先向 CAFECA 登記取得 API 金鑰）；資料包以 jwks 驗章
    disclosure: { endpoint: `${origin}/api/rp/disclosures`, fields: FIELDS, legal_bases: BASES, package: { jwe: { alg: "ECDH-ES", enc: "A256GCM" }, jws: "ES256" }, jwks: await disclosureJwks() },
  };
  return Response.json(body, {
    headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
  });
}

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync } from "node:fs";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { sandbox } from "./sandbox";
import { hashOf, signedBytes } from "../server/activation/trust";
import { controlRecord, grantDigest, startStation } from "../server/activation/control";
import { staffAction } from "../server/activation/intent";
import { newProof } from "../server/activation/passkey";
import { read, type Staff } from "../server/store";

// Info: (20261225 - Luphia) 每組測試的裝置、註冊碼和兩位保管人都在測試程序內建立，不讀外部設定或憑證。
export const encode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
export const origin = "https://pilot.example";
export function authority() {
  const pair = generateKeyPairSync("ed25519");
  const x = pair.publicKey.export({ format: "jwk" }).x!;
  return { x, sign: (purpose: string, body: unknown) => sign(null, signedBytes(purpose, body), pair.privateKey).toString("base64url") };
}

export function device(issuer = origin) {
  const origin = issuer;
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = pair.publicKey.export({ format: "jwk" });
  const id = randomBytes(32);
  const credentialId = id.toString("base64url");
  const point = isoCBOR.encode(new Map<number, number | Uint8Array<ArrayBuffer>>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")],
  ]));
  const hash = (b: string | Buffer) => createHash("sha256").update(b).digest();
  const auth = (flags: number, n: number, rp = new URL(origin).hostname) =>
    Buffer.concat([hash(rp), Buffer.from([flags, 0, 0, 0, n])]);
  let count = 0;
  function register(challenge: string, flags = 69, overrides = {}, rp?: string) {
    const authData = Buffer.concat([auth(flags, 0, rp), Buffer.alloc(16), Buffer.from([0, id.length]), id, point]);
    const attestationObject = isoCBOR.encode(new Map<string, string | Uint8Array<ArrayBuffer> | Map<string, string>>([
      ["fmt", "none"], ["attStmt", new Map<string, string>()], ["authData", authData],
    ]));
    return {
      id: credentialId, rawId: credentialId, type: "public-key" as const, clientExtensionResults: {},
      response: { clientDataJSON: encode({ origin, challenge, type: "webauthn.create", ...overrides }),
        attestationObject: Buffer.from(attestationObject).toString("base64url") },
    };
  }
  function prove(challenge: string, flags = 5, overrides = {}, counter = ++count) {
    const client = Buffer.from(JSON.stringify({ origin, challenge, type: "webauthn.get", ...overrides }));
    const data = auth(flags, counter);
    return { credentialId, clientDataJSON: client.toString("base64url"), authenticatorData: data.toString("base64url"),
      signature: sign("sha256", Buffer.concat([data, hash(client)]), pair.privateKey).toString("base64url") };
  }
  function intent(staff: Staff, scope: string, payload: unknown) {
    const session = "synthetic";
    const { nonce, challenge } = newProof(origin, staffAction({ staff, origin, session }, scope, payload), staff);
    return { staff, origin, session, nonce, proof: prove(challenge) };
  }
  const pointHex = (v: string) => "0x" + Buffer.from(v, "base64url").toString("hex");
  return { register, prove, credentialId, intent, coordinates: { qx: pointHex(x!), qy: pointHex(y!) } };
}

export async function fixture(issuer = origin, purpose: "pilot" | "service" = "pilot") {
  const origin = issuer;
  const keys = [authority(), authority()];
  const profile = { v: 2, project: "cafeca", environment: "production", purpose,
    origin, rpId: new URL(origin).hostname, volume: "fixture", generation: 1, custodians: keys.map(k => k.x) };
  sandbox({
    CALOUD_ENV: "production", CALOUD_ORIGIN: origin, PUBLIC_ORIGIN: origin, CALOUD_COMMIT: "1".repeat(40),
    CAFECA_STATION: encode(profile), CAFECA_PREPARE_STATION: "1", CAFECA_ADMIN_SETUP: "", CAFECA_ADMIN_RECOVERY: "",
    CAFECA_ALLOW_NO_BOOTSTRAP: "", CAFECA_MODE: purpose === "service" ? "production" : "", KYC_REVIEW_TOKEN: "never-accept", SESSION_SECRET: randomBytes(32).toString("hex"),
  });
  mkdirSync("data");
  mkdirSync("deployments");
  const certificate = <T>(purpose: string, body: T) => ({ body, proofs: keys.map(k => k.sign(purpose, body)) });
  await startStation(read);
  const { anchor } = controlRecord();
  const code = randomBytes(24).toString("base64url");
  const issued = Date.now() - 500;
  const grant = { anchor, serial: randomBytes(16).toString("hex"), previous: "", issued, expires: issued + 86_400_000,
    restore: hashOf("synthetic-restore"), verified: "empty-site-restored" as const };
  const body = { ...grant, digest: grantDigest(grant, code) };
  const setting = "v2." + encode(certificate("claim", body));
  process.env.CAFECA_ADMIN_SETUP = setting;
  await startStation(read);
  return { code, setting, keys, profile, certificate, body, anchor };
}

export async function administrators(purpose: "pilot" | "service" = "pilot") {
  const { beginEnrollment, checkRegistration, finishEnrollment } = await import("../server/activation/enrollment");
  const { operatorFingerprint, trustDigest } = await import("../server/activation/approval");
  const { inviteStaff } = await import("../server/kyc-review");
  const origin = purpose === "service" ? "https://service.example" : "https://pilot.example";
  const site = await fixture(origin, purpose);
  async function enroll(code: string, first = false) {
    const key = device(origin);
    const a = await beginEnrollment(first ? "first" : "invite", code, origin, "測試");
    const b = await checkRegistration(a.nonce, origin, key.register(a.publicOptions.challenge));
    const staff = await finishEnrollment(b.nonce, origin, key.prove(b.publicOptions.challenge));
    return { staff, key };
  }
  async function backup(user: Awaited<ReturnType<typeof enroll>>) {
    const p = { action: "invite", staffId: user.staff.id };
    const token = await inviteStaff(user.key.intent(user.staff, "staff", p), p);
    return { ...await enroll(token.code), primary: user.key };
  }
  const first = await backup(await enroll(site.code, true));
  const p = { action: "invite", name: "第二人", roles: ["admin"] };
  const second = await backup(await enroll((await inviteStaff(first.key.intent(first.staff, "staff", p), p)).code));
  for (const key of ["CONTRACT", "WORKER", "ACCEPTANCE"]) process.env["CAFECA_" + key + "_SIGNER"] = authority().x;
  const publish = () => {
    const r = {
      anchor: site.anchor, commit: process.env.CALOUD_COMMIT!, image: hashOf("image"), compose: hashOf("compose"),
      runner: hashOf("runner"), restore: hashOf("restore"), isolation: purpose === "service" ? "production-only" as const : "synthetic-only" as const,
      trust: trustDigest(), operators: [first, second].map(x => operatorFingerprint(x.staff)),
      issued: Date.now() - 1000, expires: Date.now() + 86_400_000,
    };
    process.env.CAFECA_RELEASE = encode(site.certificate("release", r));
    return r;
  };
  publish();
  return { ...site, first, second, publish };
}

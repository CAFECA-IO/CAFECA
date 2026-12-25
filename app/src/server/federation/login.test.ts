import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { p256 } from "@noble/curves/p256";
import { compactDecrypt, compactVerify, createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair } from "jose";
import { type Hex } from "viem";
import { addr, sandbox } from "@/test/sandbox";
import { beginLogin, currentLogin, currentL2, finishLogin, verifyLogin, type Institution } from "../../../sdk/cafeca-private";
import type { KycCase, RelyingParty, Store } from "../store";
import { read, update } from "../store";
import { confirmClient, domainChallenge, manageClient } from "./clients";
import { directory, hash, initialize, opaque, saveDirectory, subjectFor, vaultKey } from "./vault";
import { consent, permissions, preview, pushRequest, redeem, revoke, status, uriPrefix } from "./grants";
import { checkAttestation, type Checker } from "./eligibility";
import { jwks } from "./tokens";
import { rootKeyIdOf } from "../passkey-auth/identities";
import { kycIdHash } from "../kyc";
import { invalidateKey } from "../access";
import { canOpenLink } from "../drophere";
import { claimsRootOf } from "../identity";
import { approveDisclosure, createDisclosure, disclosureJwks, fetchPackage, rpDisclosures } from "../disclosure";
import { GET, POST } from "@/app/api/federation/[op]/route";
import { localRotationReport, rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } from "../rotation/identity-rotation";
import { BORG_SCOPE, aliasFor, allowLegacy, unlock } from "./vault";
import { checkFederation } from "./startup";
import { localCredentialHints, walletKey } from "@/lib/local-wallet";

const issuer = "https://cafeca.io";
const hex = () => randomBytes(32).toString("hex");
sandbox({
  PUBLIC_ORIGIN: issuer, CAFECA_FEDERATION: "private", CAFECA_IDENTITY_VAULT_KEY: hex(), CAFECA_RECORD_SECRET: hex(),
  LOGIN_SIGNING_KEY: hex(), DISCLOSURE_SIGNING_KEY: hex(), KEY_BACKEND: "local",
});
function testDevice() {
  const privateKey = p256.utils.randomPrivateKey();
  const pub = Buffer.from(p256.getPublicKey(privateKey, false));
  const qx = ("0x" + pub.subarray(1, 33).toString("hex")) as Hex;
  const qy = ("0x" + pub.subarray(33).toString("hex")) as Hex;
  return { privateKey, qx, qy, credentialId: opaque(), keyId: rootKeyIdOf(qx, qy) };
}
const original = testDevice();
const { qx, qy, credentialId, keyId } = original;
const account = addr(456);
const rpIdHash = "0x" + hash("cafeca.io");
const index = kycIdHash("TEST-DOCUMENT");
const evidence = { id: "sample", createdAt: 1, purpose: "onboard", status: "approved", decidedBy: "reviewer",
  hashes: { front: hex(), back: hex(), face: hex() }, fields: { idNumberHash: index, name: "測試" } } as KycCase;
const good = { kind: 0, effective: 2, status: 1, cls: 2, expires: Math.floor(Date.now() / 1000) + 3600,
  pending: false, root: claimsRootOf(evidence) };
const eligible: Checker = async (s, who) => checkAttestation(s, who, good);
const encryption = generateKeyPair("ECDH-ES", { crv: "P-256" });
let rp: RelyingParty;
let a: Institution, b: Institution;
const credentials = (c: Institution) => ({ id: c.clientId, secret: c.secret });

function assertion(challenge: string, fields: object = {}, flags = 5, device = original) {
  const auth = Buffer.concat([Buffer.from(rpIdHash.slice(2), "hex"), Buffer.from([flags, 0, 0, 0, 0])]);
  const raw = Buffer.from(JSON.stringify({ type: "webauthn.get", origin: issuer, challenge, crossOrigin: false, ...fields }));
  const signature = p256.sign(createHash("sha256").update(auth).update(createHash("sha256").update(raw).digest()).digest(), device.privateKey);
  return { authenticatorData: auth.toString("base64url"), clientDataJSON: raw.toString("base64url"),
    signature: Buffer.from(signature.toDERRawBytes()).toString("base64url"), credentialId: device.credentialId };
}

async function enroll(origin: string, login: "A" = "A", disclosureRp?: string) {
  const redirect = origin + "/callback";
  const t = domainChallenge("admin", { name: "機構", redirect, login, evidence: "ticket-1", disclosureRp });
  await assert.rejects(confirmClient("admin", t.proof, async () => [["wrong"]]), /domain_unverified/);
  const registered = await confirmClient("admin", t.proof, async (name) => {
    assert.equal(name, t.host + ".");
    return [[t.value]];
  });
  return { issuer, clientId: registered.id, secret: registered.secret, redirect };
}

const initialKeys = { ...process.env };
beforeEach(async () => {
  Object.assign(process.env, initialKeys);
  rp = { id: "rp0123456789ab", name: "甲", domains: ["https://a.example"], active: true, keyHash: hex(),
    dpa: { signedAt: "2026-01-01", version: "1" }, encJwk: await exportJWK((await encryption).publicKey) } as RelyingParty;
  await update(async (s) => {
    delete s.federation;
    delete s.lostCredentials;
    delete s.accessVersions;
    delete s.accountDeletions;
    delete s.dropHere;
    delete s.emailCodes;
    delete s.staffInvites;
    s.pairings = {};
    s.federationGrants = {};
    s.disclosures = {};
    s.identities = { [account]: { id: account, rootKeyId: keyId, factoryKind: "v3", createdAt: 1, source: "register" } };
    s.identityKeys = { [account]: { [keyId]: { qx, qy, rpIdHash, keyClass: 1, credentialId, addedAt: 1, source: "register" } } };
    s.kyc = { [account]: { ts: 1, level: 2, idHash: index, cases: [evidence] } };
    s.relyingParties = { [rp.id]: rp };
    await initialize(s, "private");
  });
  a = await enroll("https://a.example", "A", rp.id);
  b = await enroll("https://b.example:8443");
});

function params(c: Institution, scope = "openid") {
  const verifier = opaque();
  return { verifier, form: new URLSearchParams({ state: opaque(), nonce: opaque(), mode: "A", action: "login", scope, redirect_uri: c.redirect,
    response_type: "code", code_challenge_method: "S256", code_challenge: Buffer.from(hash(verifier), "hex").toString("base64url") }) };
}

async function start(c: Institution, scope = "openid", device = original) {
  const { verifier, form } = params(c, scope);
  const out = await pushRequest(credentials(c), form);
  const ref = out.request_uri.slice(uriPrefix.length);
  const details = await preview(ref, c.clientId);
  const body = { ref, clientId: c.clientId, approve: true, scope, assertion: assertion(details.challenge, {}, 5, device) };
  return { verifier, form, body, challenge: details.challenge };
}

async function tokenRequest(c: Institution, scope = "openid", device = original) {
  const { verifier, body, form } = await start(c, scope, device);
  const ret = new URL((await consent(body)).redirect);
  assert.deepEqual([...ret.searchParams.keys()].sort(), ["code", "iss", "state"]);
  assert.equal(ret.searchParams.get("state"), form.get("state"));
  await assert.rejects(consent(body), /invalid_grant/);
  const p = new URLSearchParams({ grant_type: "authorization_code", code: ret.searchParams.get("code")!, code_verifier: verifier, redirect_uri: c.redirect });
  return { p, attempt: { ...c, verifier, scope, nonce: form.get("nonce")!, state: form.get("state")!, expires: Date.now() + 5000 } };
}

async function login(c: Institution, scope = "openid", device = original) {
  const { p, attempt } = await tokenRequest(c, scope, device);
  const t = await redeem(credentials(c), p, eligible);
  const keys = await jwks();
  const claims = await verifyLogin(t.id_token, t.access_token, attempt, keys);
  await assert.rejects(verifyLogin(t.id_token, t.access_token, { ...attempt, nonce: opaque() }, keys));
  await assert.rejects(verifyLogin(t.id_token, opaque(), attempt, keys));
  await assert.rejects(verifyLogin(t.id_token, t.access_token, { ...attempt, clientId: "another" }, keys));
  const data = JSON.stringify(decodeJwt(t.id_token));
  for (const value of [account, device.qx, device.qy, device.credentialId, device.keyId, index, good.root]) assert.ok(!data.includes(value));
  return { ...claims, access: t.access_token };
}

test("同一個 Passkey 對兩家機構回傳獨立代號，區分含非預設連接埠的來源", async () => {
  const basic = await login(a);
  assert.equal(basic.pairwise_id, undefined);
  const first = await login(a, "openid l2 pairwise_id");
  const second = await login(b, "openid l2 pairwise_id");
  assert.equal(basic.sub, first.sub);
  assert.notEqual(first.sub, second.sub);
  const alt = await enroll("https://b.example");
  assert.notEqual((await login(alt, "openid l2 pairwise_id")).pairwise_id, second.pairwise_id);
  assert.equal((await login(b, "openid l2 pairwise_id")).pairwise_id, second.pairwise_id);
  assert.notEqual(first.pairwise_id, second.pairwise_id);
  assert.deepEqual(await status(credentials(b), first.sub, first.access, eligible), { active: false });
  assert.deepEqual(await status(credentials(a), first.sub, first.access, eligible), { active: true, sub: first.sub, l2: true });
  assert.deepEqual(await status(credentials(a), first.sub, first.access, async () => { throw new Error(); }), { active: false });
  const data = await read();
  assert.ok(!JSON.stringify(data.federation).includes(first.sub));
  assert.ok(!JSON.stringify(data.federationGrants).includes(first.access));
  const d = directory(data);
  assert.notEqual(subjectFor(d, addr(457), "https://a.example").sub, first.sub);
});

test("同帳戶換裝置沿用登入代號，同人跨帳戶只共用本站同人代號，撤權依裝置及帳戶隔離", async () => {
  const other = addr(457);
  const phone = testDevice();
  const second = testDevice();
  const record = (device: typeof original) => ({
    qx: device.qx, qy: device.qy, credentialId: device.credentialId, rpIdHash, keyClass: 1, addedAt: 2,
  });
  await update((s) => {
    s.identityKeys![account][phone.keyId] = { ...record(phone), source: "device", addedBy: keyId };
    s.identities![other] = { ...s.identities![account], id: other, rootKeyId: second.keyId };
    s.identityKeys![other] = { [second.keyId]: { ...record(second), source: "register" } };
    s.kyc[other] = { ...s.kyc[account], cases: [{ ...evidence, id: "same-person", account: other }] };
  });
  const scope = "openid l2 pairwise_id";
  const first = await login(a, scope);
  const mobile = await login(a, scope, phone);
  const different = await login(a, scope, second);
  assert.equal(first.sub, mobile.sub);
  assert.equal(first.pairwise_id, mobile.pairwise_id);
  assert.notEqual(first.sub, different.sub);
  assert.equal(first.pairwise_id, different.pairwise_id);
  assert.ok(!JSON.stringify(different).includes(other));
  assert.notEqual(different.pairwise_id, (await login(b, scope, second)).pairwise_id);
  assert.equal((await login(a, "openid", second)).pairwise_id, undefined);
  const active = async ({ sub, access }: typeof first) => (await status(credentials(a), sub, access, eligible)).active;
  await update((s) => { s.identityKeys![account][phone.keyId].revokedAt = Date.now(); });
  assert.equal(await active(mobile), false);
  await assert.rejects(login(a, scope, phone), /access_denied/);
  assert.equal(await active(first), true);
  await update((s) => revoke(s, account, a.clientId));
  assert.equal(await active(first), false);
  assert.equal(await active(different), true);
  assert.equal((await login(a, scope)).sub, first.sub);
});

test("敏感操作、B 專用客戶端、未知欄位、重複參數與轉址差異都不允許", async () => {
  assert.throws(() => domainChallenge("admin", { name: "機構", redirect: "https://proof.example/cb",
    evidence: "case-123", login: "B" }), /independent_proof_unavailable/);
  await assert.rejects(enroll("https://a.example"), /origin_reserved/);
  for (const pair of [
    ["redirect_uri", a.redirect + "/"], ["action", "sensitive"], ["mode", "B"], ["code_challenge_method", "plain"],
    ["scope", "openid continuity"], ["action", "link"], ["legacy_proof", opaque()], ["scope", "openid pairwise_id"], ["scope", "openid account"], ["account", account], ["scope", "openid openid"],
  ]) {
    const { form } = params(a);
    form.set(pair[0], pair[1]);
    await assert.rejects(pushRequest(credentials(a), form));
  }
  const { form } = params(a);
  form.append("scope", "l2");
  await assert.rejects(pushRequest(credentials(a), form), /invalid_request/);
  const plain = params(a);
  await pushRequest(credentials(a), plain.form);
  await assert.rejects(pushRequest(credentials(a), plain.form), /invalid_request/);
  await assert.rejects(pushRequest(credentials(b), params(b, "openid receipt").form), /invalid_scope/);
});

test("不同來源、被嵌入、未驗證、非本人或已撤銷的 Passkey 都無法取得登入碼", async () => {
  const { body, challenge } = await start(a);
  for (const proof of [
    assertion(challenge, { origin: "https://b.example" }), assertion(challenge, { crossOrigin: true }), assertion(challenge, {}, 1),
    assertion(opaque()), { ...assertion(challenge), credentialId: opaque() },
  ]) await assert.rejects(consent({ ...body, assertion: proof }), /access_denied/);
  await assert.rejects(consent({ ...body, clientId: b.clientId }), /invalid_grant/);
  await assert.rejects(consent({ ...body, selected: addr(999) }), /access_denied/);
  await assert.rejects(consent({ ...body, scope: "openid l2" }), /invalid_request/);
  await update((s) => { s.identityKeys![account][keyId].revokedAt = Date.now(); });
  await assert.rejects(consent(body), /access_denied/);
  await update((s) => { delete s.identityKeys![account][keyId].revokedAt; });
  const declined = await consent({ ...body, approve: false });
  assert.equal(new URL(declined.redirect).searchParams.get("error"), "access_denied");
  await assert.rejects(consent(body), /invalid_grant/);
});

test("PKCE、客戶端與回呼都必須符合，並行兌換只成功一次", async () => {
  const { p } = await tokenRequest(a);
  const wrong = new URLSearchParams(p);
  wrong.set("code_verifier", opaque());
  await assert.rejects(redeem(credentials(a), wrong), /invalid_grant/);
  await assert.rejects(redeem(credentials(b), p), /invalid_grant/);
  wrong.set("code_verifier", p.get("code_verifier")!);
  wrong.set("redirect_uri", a.redirect + "/other");
  await assert.rejects(redeem(credentials(a), wrong), /invalid_grant/);
  const results = await Promise.allSettled([redeem(credentials(a), p), redeem(credentials(a), p)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const withKyc = await tokenRequest(a, "openid l2");
  await assert.rejects(redeem(credentials(a), withKyc.p), /temporarily_unavailable/);
  await assert.rejects(redeem(credentials(a), withKyc.p, eligible), /invalid_grant/);
});

test("鏈上或本機的資格有疑義就拒絕 L2，已失效的裝置不能再複查", async () => {
  const s = await read();
  for (const change of [
    { pending: true }, { status: 2 }, { status: 3 }, { cls: 1 }, { cls: 0 }, { effective: 0 }, { expires: 1 },
    { root: "0x" + hex() }, { kind: 1 },
  ]) assert.throws(() => checkAttestation(s, { account, keyId }, { ...good, ...change }), /access_denied/);
  s.kyc[account].cases![0].decidedBy = "prototype";
  assert.throws(() => checkAttestation(s, { account, keyId }, good));
  const r = await login(b, "openid l2");
  await update((s) => { s.identityKeys![account][keyId].revokedAt = Date.now(); });
  assert.deepEqual(await status(credentials(b), r.sub, r.access, eligible), { active: false });
  await update((s) => { delete s.identityKeys![account][keyId].revokedAt; });
});

test("調閱收據限原機構，雙人核准與加密保留，資料包和列表不含全域值，撤回後拒絕", async () => {
  const first = await login(a, "openid l2 receipt");
  const request = { receipt: first.receipt, fields: ["legal_name"], legalBasis: { type: "aml", ref: "test", text: "測試" }, reason: "測試" };
  await assert.rejects(createDisclosure(rp, { ...request, account }), /receipt_required/);
  await assert.rejects(createDisclosure(rp, { ...request, fields: ["kyc_history"] }), /unsupported_field/);
  await assert.rejects(createDisclosure({ ...rp, id: "rp000000000000" }, request), /access_denied/);
  const d = await createDisclosure(rp, request);
  assert.ok(!Object.hasOwn(d, "account"));
  await approveDisclosure("review1", d.id, request.fields);
  await assert.rejects(approveDisclosure("review1", d.id, request.fields));
  await approveDisclosure("review2", d.id, request.fields);
  const out = await fetchPackage(rp, d.id);
  const msg = await compactDecrypt(out.package!, (await encryption).privateKey);
  const { payload } = await compactVerify(msg.plaintext, createLocalJWKSet((await disclosureJwks())!));
  const data = JSON.parse(Buffer.from(payload).toString());
  assert.deepEqual(data.data, { legal_name: "測試" });
  const whole = JSON.stringify([data, await rpDisclosures(rp), d]);
  for (const v of ["account", account, "chainId", qx, keyId, "onchain", good.root, first.receipt!]) assert.ok(!whole.includes(v));
  assert.ok((await permissions(account)).some((c) => c.receipt));
  await update((s) => revoke(s, account, a.clientId));
  assert.deepEqual(await status(credentials(a), first.sub, first.access, eligible), { active: false });
  await assert.rejects(fetchPackage(rp, d.id), /access_denied/);
  await assert.rejects(createDisclosure(rp, request), /access_denied/);
  assert.equal((await login(a)).sub, first.sub);
});


test("兩家機構 SDK 跑過三個合成帳戶、重登與拒絕，只留下驗收件數", async t => {
  const { exerciseLogin } = await import("../../../sdk/acceptance");
  const { GET: config } = await import("@/app/api/signin/config/route");
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const req = new Request(url, options);
    const u = new URL(url);
    assert.equal(u.origin, issuer);
    if (u.pathname === "/.well-known/cafeca-configuration") return config(req);
    const op = u.pathname === "/.well-known/openid-configuration" ? "configuration" : u.pathname.split("/").at(-1)!;
    assert.ok(["par", "token", "jwks", "status", "configuration"].includes(op));
    return (req.method === "POST" ? POST : GET)(req, { params: Promise.resolve({ op }) });
  });
  const devices = { A: original, B: testDevice(), C: testDevice() };
  await update(s => {
    for (const [i, key] of [devices.B, devices.C].entries()) {
      const id = addr(i + 457);
      s.identities![id] = { ...s.identities![account], id, rootKeyId: key.keyId };
      s.identityKeys![id] = { [key.keyId]: { qx: key.qx, qy: key.qy, credentialId: key.credentialId,
        rpIdHash, keyClass: 1, addedAt: 2, source: "register" } };
    }
  });
  const runner = (institution: Institution) => ({
    institution,
    async authorize(url: string, id: keyof typeof devices, approve: boolean) {
      const ref = new URL(url).searchParams.get("request_uri")!.slice(uriPrefix.length);
      const clientId = institution.clientId;
      const { challenge, scope } = await preview(ref, clientId);
      return (await consent({ ref, clientId, scope, approve,
        assertion: approve ? assertion(challenge, {}, 5, devices[id]) : undefined })).redirect;
    },
  });
  const result = await exerciseLogin([runner(a), runner(b)], "openid");
  assert.equal(result.checks.accountsDistinct, 6);
  assert.equal(result.checks.deny, 2);
  assert.ok(result.outstanding.includes("keyRotation"));
  for (const secret of [a.secret, b.secret, a.clientId, b.redirect, original.credentialId, account])
    assert.ok(!JSON.stringify(result).includes(secret));
});

test("機構 SDK 經實際路由完成一次登入，回呼狀態與保管的伺服器工作階段一致", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const req = new Request(url, options);
    const op = new URL(url).pathname.split("/").at(-1)!;
    assert.ok(["par", "token", "jwks", "status"].includes(op));
    const r = await (req.method === "POST" ? POST : GET)(req, { params: Promise.resolve({ op }) });
    assert.equal(r.headers.get("cache-control"), "no-store");
    return r;
  });
  const { attempt, url } = await beginLogin(a);
  const p = new URL(url).searchParams;
  assert.deepEqual([...p.keys()].sort(), ["client_id", "request_uri"]);
  const ref = p.get("request_uri")!.slice(uriPrefix.length);
  const { scope, challenge } = await preview(ref, a.clientId);
  const { redirect } = await consent({ ref, scope, clientId: a.clientId, approve: true, assertion: assertion(challenge) });
  const take = async (state: string) => attempt.state === state ? attempt : null;
  await assert.rejects(finishLogin(a, redirect.replace(attempt.state, opaque()), take));
  const response = await finishLogin(a, redirect, take);
  assert.equal(response.issuer, issuer);
  assert.equal(await currentLogin(a, response.sub, response.access), true);
  assert.equal(await currentLogin(a, opaque(), response.access), false);
  assert.equal(await currentL2(a, response.sub, response.access), false);
  await update(s => revoke(s, account, a.clientId));
  assert.equal(await currentLogin(a, response.sub, response.access), false);
  await assert.rejects(finishLogin(a, redirect, take));
  const blocked = await POST(new Request(issuer + "/api/federation/consent", { method: "POST", headers: { origin: "https://untrusted.example" } }),
    { params: Promise.resolve({ op: "consent" }) });
  assert.equal(blocked.status, 403);
});

test("連續兩次獨立換鑰，原 Passkey、權限、資格及各機構代號保持一致，舊包與未知來源不放行", async () => {
  const scope = "openid l2 pairwise_id";
  const one = await login(a, scope);
  const two = await login(b, scope);
  const originalBorg = await update(async (s) => {
    const d = directory(s);
    const alias = await aliasFor(d, index, BORG_SCOPE);
    saveDirectory(s, d);
    return alias;
  });
  const origins = ["https://a.example", "https://b.example:8443"];
  let source = { vault: vaultKey(), record: process.env.CAFECA_RECORD_SECRET!, session: process.env.SESSION_SECRET! };
  const doc = "TEST-DOCUMENT";
  const options = { source, target: temporaryKeys(), documents: [doc], origins };
  const original = await read();
  await assert.rejects(rotateIdentityData(original, { ...options, documents: [] }), /DOCUMENT_EVIDENCE_MISSING/);
  await assert.rejects(rotateIdentityData(original, { ...options, documents: ["other"] }), /DOCUMENT_MISMATCH/);
  await assert.rejects(rotateIdentityData(original, { ...options, origins: origins.slice(1) }), /ORIGIN_INCOMPLETE/);
  await assert.rejects(rotateIdentityData(original, { ...options, target: source }), /KEY_REUSED/);
  const external = opaque();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(source.record + ":drophere-access-key").digest(), iv);
  const ct = Buffer.concat([cipher.update(external), cipher.final()]);
  const secret = Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
  await update((s) => {
    s.dropHere = { [account]: { keyId: "test", linkedAt: 1, secret } };
    const exp = Date.now() + 60000;
    s.staffInvites = { code: { name: "待註冊", roles: ["audit"], by: "admin", exp, used: false } };
    s.emailCodes = { test: { email: "example@example.org", hash: opaque(), exp, tries: 0, sentAt: [] } };
    s.pairings.test = { qx, qy, rpIdHash, name: "跨站請求", exp, createdAt: 1 };
    s.staff = { admin: { id: "admin", name: "管理員", passkeys: [{ credentialId: opaque(), qx, qy, label: "測試", addedAt: 1 }],
      active: true, createdAt: 1, createdBy: "test", roles: ["audit", "admin"] } };
  });
  const baseline = await read();
  for (let i = 0; i < 2; i++) {
    const current = await read();
    const target = temporaryKeys();
    const oldJwk = (await jwks()).keys[0].kid;
    const { projection } = await rotateIdentityData(current, { ...options, source, target });
    const packet = rotationPacket(current, projection, target);
    assert.ok(!packet.includes(one.sub) && !packet.includes(doc));
    assert.throws(() => verifyRotationPacket({ ...current, staff: {} }, packet, target), /ROTATION_SNAPSHOT_CHANGED/);
    const next = verifyRotationPacket(current, packet, target);
    assert.deepEqual(next.staff, baseline.staff);
    assert.deepEqual(next.identities, baseline.identities);
    assert.deepEqual(next.identityKeys, baseline.identityKeys);
    assert.deepEqual(next.federationGrants, {});
    assert.deepEqual(next.pairings, {});
    assert.deepEqual(next.staffInvites, {});
    assert.equal(next.emailCodes!.test.hash, "");
    assert.equal(next.emailCodes!.test.exp, 0);
    assert.ok(!packet.includes(external));
    assert.ok(canOpenLink(next.dropHere![account].secret, target.record));
    assert.ok(!canOpenLink(next.dropHere![account].secret, source.record));
    assert.ok(!canOpenLink(current.dropHere![account].secret, target.record));
    assert.throws(() => unlock(next, source.vault, source.record), /vault_unavailable/);
    const staged = unlock(next, target.vault, target.record);
    assert.equal(staged.mode, "private");
    assert.equal(await aliasFor(staged, next.kyc[account].idHash!, BORG_SCOPE), originalBorg);
    await update((s) => Object.assign(s, next));
    Object.assign(process.env, { CAFECA_RECORD_SECRET: target.record, CAFECA_IDENTITY_VAULT_KEY: target.vault.toString("hex"),
      SESSION_SECRET: target.session, LOGIN_SIGNING_KEY: hex(), DISCLOSURE_SIGNING_KEY: hex() });
    assert.notEqual(oldJwk, (await jwks()).keys[0].kid);
    assert.equal(next.kyc[account].idHash, kycIdHash(doc));
    assert.notEqual(current.kyc[account].idHash, next.kyc[account].idHash);
    assert.deepEqual(await status(credentials(a), one.sub, one.access, eligible), { active: false });
    for (const [c, expected] of [[a, one], [b, two]] as const) {
      const claim = await login(c, scope);
      assert.equal(claim.sub, expected.sub);
      assert.equal(claim.pairwise_id, expected.pairwise_id);
      assert.equal(claim.l2, true);
    }
    source = target;
  }
  const third = await enroll("https://third.example");
  const claim = await login(third, scope);
  assert.notEqual(claim.sub, one.sub);
  assert.notEqual(claim.pairwise_id, one.pairwise_id);
  const report = localRotationReport(await read());
  assert.equal(report.origins, 3);
  assert.equal(report.externalLinks, 1);
  assert.deepEqual(report.blockers, []);
});

test("網域重驗換鑰只能使用一次，舊客戶端和待處理請求均失效，原 sub 沿用", async () => {
  const first = await login(b);
  const { body } = await start(b);
  const challenge = await manageClient("admin", b.clientId, "renew");
  assert.ok("proof" in challenge);
  const renewed = await confirmClient("admin", challenge.proof, async () => [[challenge.value]]);
  await assert.rejects(confirmClient("admin", challenge.proof, async () => [[challenge.value]]), /client_conflict/);
  await assert.rejects(consent(body), /invalid_grant/);
  await assert.rejects(start(b), /invalid_client/);
  b = { ...b, secret: renewed.secret };
  assert.equal((await login(b)).sub, first.sub);
  await manageClient("admin", b.clientId, "disable");
  await assert.rejects(start(b), /invalid_client/);
  await assert.rejects(enroll("https://b.example:8443"), /origin_reserved/);
});

test("遺失對照、密文不符、索引換鑰或重複代號均阻止重配", async () => {
  const s: Store = await read();
  const d = directory(s);
  subjectFor(d, account, "https://a.example");
  d.subjects.push({ ...d.subjects[0], sub: opaque() });
  assert.throws(() => saveDirectory(s, d), /alias_conflict/);
  const secret = process.env.CAFECA_RECORD_SECRET;
  process.env.CAFECA_RECORD_SECRET = hex();
  assert.throws(() => directory(s), /index_key_changed/);
  process.env.CAFECA_RECORD_SECRET = secret;
  assert.throws(() => initializeMissing(s), /vault_unavailable/);
  assert.throws(() => directory({ ...s, federation: undefined }), /vault_unavailable/);
  function initializeMissing(state: Store) {
    const tampered = structuredClone(state);
    tampered.federation!.sealed += vaultKey().toString("base64url");
    return directory(tampered);
  }
});


test("撤回同時使已核准未兌換以及正查鏈中的授權碼失效，其他機構不受影響", async () => {
  const existing = await login(a);
  const independent = await login(b, "openid l2");
  const stale = await tokenRequest(a);
  const concurrent = await tokenRequest(a, "openid l2");
  await assert.rejects(redeem(credentials(a), concurrent.p, async (s, who) => {
    await update((s) => revoke(s, account, a.clientId));
    return eligible(s, who);
  }), /invalid_grant/);
  await assert.rejects(redeem(credentials(a), stale.p), /invalid_grant/);
  assert.deepEqual(await status(credentials(b), independent.sub, independent.access, eligible), {
    active: true, sub: independent.sub, l2: true,
  });
  assert.equal((await login(a)).sub, existing.sub);
});

test("預先公布的下一把登入公鑰無簽發權，換鑰後舊簽章不得用於新登入", async () => {
  const current = process.env.LOGIN_SIGNING_KEY;
  process.env.NEXT_LOGIN_SIGNING_KEY = hex();
  try {
    const staged = await jwks();
    assert.equal(staged.keys.length, 1);
    const { p, attempt } = await tokenRequest(a);
    const first = await redeem(credentials(a), p);
    process.env.LOGIN_SIGNING_KEY = process.env.NEXT_LOGIN_SIGNING_KEY;
    delete process.env.NEXT_LOGIN_SIGNING_KEY;
    const activated = await jwks();
    assert.equal(staged.cafeca_next_keys[0].kid, activated.cafeca_active_kid);
    const next = await tokenRequest(a);
    const second = await redeem(credentials(a), next.p);
    await assert.rejects(verifyLogin(first.id_token, first.access_token, attempt, activated));
    await assert.rejects(verifyLogin(second.id_token, second.access_token, next.attempt, staged));
    await verifyLogin(second.id_token, second.access_token, next.attempt, activated);
  } finally {
    process.env.LOGIN_SIGNING_KEY = current;
    delete process.env.NEXT_LOGIN_SIGNING_KEY;
  }
});


test("首次同意後立即撤回可攔截未兌換授權碼，授權清單不列出已撤回項目", async () => {
  const { p } = await tokenRequest(a);
  assert.equal((await permissions(account)).length, 1);
  await update((s) => revoke(s, account, a.clientId));
  assert.deepEqual(await permissions(account), []);
  await assert.rejects(redeem(credentials(a), p, eligible), /invalid_grant/);
});

test("掛失撤權同步擋下登入、原收據、尚未兌換及查鏈途中的授權", async () => {
  const first = await login(a, "openid l2 receipt");
  const waiting = await tokenRequest(a);
  const racing = await tokenRequest(b, "openid l2");
  await assert.rejects(redeem(credentials(b), racing.p, async (s, who) => {
    await update((draft) => invalidateKey(draft, account, keyId));
    return eligible(s, who);
  }), /invalid_grant/);
  assert.deepEqual(await status(credentials(a), first.sub, first.access, eligible), { active: false });
  await assert.rejects(redeem(credentials(a), waiting.p, eligible), /invalid_grant/);
  await assert.rejects(createDisclosure(rp, { receipt: first.receipt, fields: ["legal_name"] }), /access_denied/);
  assert.deepEqual(await permissions(account), []);
  await update((s) => { s.lostCredentials = { [account]: { [keyId]: Date.now() } }; });
  await assert.rejects(login(a), /access_denied/);
});

test("不自動切換到公開登入，舊捕捉模式與遺失密鑰均停止", async () => {
  assert.equal(await allowLegacy(), false);
  const s = await read();
  try {
    for (const mode of ["", "capture", "demo"]) {
      process.env.CAFECA_FEDERATION = mode;
      assert.equal(await allowLegacy(), false);
      await assert.rejects(checkFederation(s), /vault_scope_changed/);
    }
    delete process.env.CAFECA_FEDERATION;
    assert.equal(await allowLegacy(), false);
  } finally {
    process.env.CAFECA_FEDERATION = "private";
  }
});

test("背景工作啟動前先查核用途分離、原站、工作階段和封存目錄", async () => {
  const s = await read();
  await checkFederation(s);
  const prev = process.env.CAFECA_FEDERATION;
  const old = process.env.LOGIN_SIGNING_KEY;
  try {
    delete process.env.CAFECA_FEDERATION;
    await assert.rejects(checkFederation(s), /vault_scope_changed/);
    process.env.CAFECA_FEDERATION = prev;
    process.env.LOGIN_SIGNING_KEY = process.env.SESSION_SECRET;
    await assert.rejects(checkFederation(s), /key_reused/);
    process.env.LOGIN_SIGNING_KEY = old;
    for (const key of ["KYC_PAIRWISE_KEY", "NEXT_KYC_PAIRWISE_KEY", "PKCS11_PAIRWISE_LABEL", "PKCS11_NEXT_PAIRWISE_LABEL"]) {
      process.env[key] = hex();
      try { await assert.rejects(checkFederation(s), /legacy_key_retired/); }
      finally { delete process.env[key]; }
    }
    delete s.federation;
    await assert.rejects(checkFederation(s), /vault_unavailable/);
  } finally {
    process.env.CAFECA_FEDERATION = prev;
    process.env.LOGIN_SIGNING_KEY = old;
  }
});

test("本機錢包只提供原裝置的選取提示，錯誤帳戶不可登入，回呼不包含地址、憑證編號及錢包資料", async (t) => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  let value = "broken";
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => k === walletKey ? value : null,
  } });
  assert.equal(localCredentialHints(), null);
  const secret = opaque();
  const set = (address: string) => {
    value = JSON.stringify({ address, passkeys: [{ credentialId: "*" }, { credentialId, qx, qy }], kycLeaves: [{ value: secret }] });
    return localCredentialHints();
  };
  assert.equal(set("invalid"), null);
  const { body } = await start(a);
  await assert.rejects(consent({ ...body, selected: set(addr(234))!.selected }), /access_denied/);
  const hints = set(account)!;
  assert.equal(hints.allowCredentials.length, 1);
  assert.equal(Buffer.from(hints.allowCredentials[0].id as Uint8Array).toString("base64url"), credentialId);
  const result = await consent({ ...body, selected: hints.selected });
  for (const raw of [account, credentialId, qx, qy, secret]) {
    assert(!result.redirect.includes(raw));
  }
});

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, concat, encodeAbiParameters, hashTypedData, keccak256, stringToHex, zeroHash, type Address, type Hex } from "viem";
import { addr, sandbox } from "../test/sandbox";

const K1 = addr(0xa001);
const K2 = addr(0xa002);
sandbox({
  RPC_URL: "http://127.0.0.1:1",
  CAFECA_DEPLOYMENT: JSON.stringify({ chainId: 28222, deployed: true, keyring: K1, keyring2: K2, recovery: addr(0xb001), recovery2: addr(0xb002), factory: addr(0xc001), factory3: addr(0xc003), accountImpl: addr(0xd001) }),
});

let e!: typeof import("../lib/erc7739");
let verifySite!: typeof import("./passkey-auth/account-signature").verifyAccountSignature;
const verify = (account: Address, hash: Hex, signature: Hex) => verifySite(account, hash, signature, "https://cafeca.io");
let update!: typeof import("./store").update;

// Info: (20261211 - Luphia) 由 contracts/src/lib/Erc7739Lib.sol（Erc7739Hasher，chainId 31337）算出的值，確保鏈下與合約一致
const ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
test("PersonalSign 與合約一致", () => {
  assert.equal(e.personalSignHash(ACCOUNT, 31337, keccak256(stringToHex("hello"))), "0x2cd3d8c0e199085f705913539e173b2ff81ff41696d939b1ad93060f6c24c91b");
});

test("TypedDataSign（隱含模式、巢狀型別）與合約一致；Permit 類別被標出", () => {
  const signIn = {
    domain: { name: "CAFECA Sign-In", version: "1", chainId: 31337, verifyingContract: ACCOUNT },
    types: { SignIn: [{ name: "domain", type: "string" }, { name: "nonce", type: "string" }, { name: "issuedAt", type: "uint256" }] },
    primaryType: "SignIn",
    message: { domain: "https://shop.example", nonce: "abc", issuedAt: 123n },
  } as const;
  const p = e.typedParts(signIn);
  assert.equal(p.hash, hashTypedData(signIn));
  assert.equal(e.typedSignHash(ACCOUNT, 31337, p.hash, p.appDomainSeparator, p.contents, p.contentsDescription), "0x8622a742c2666308eb03fab88be820a5d73a030be108bcac6456763c95dab603");
  const permit2 = {
    domain: { name: "Permit2", chainId: 31337, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
    types: {
      PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
      PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
    },
    primaryType: "PermitSingle",
    message: { details: { token: ACCOUNT, amount: 1n, expiration: 2, nonce: 3 }, spender: ACCOUNT, sigDeadline: 4n },
  } as const;
  const q = e.typedParts(permit2);
  const r = e.signedHashFor(ACCOUNT, 31337, q.hash, q)!;
  assert.equal(r.hash, "0x9b94f19157d17b0f745a8ce74d9de665f60316c4280c04ef278cefd50fcc42dc");
  assert.equal(r.isPermit, true);
});

test("明確模式與不合規的 contentsDescription", () => {
  const contents = keccak256("0x01");
  const app = keccak256("0x02");
  const h = keccak256(concat(["0x1901", app, contents]));
  assert.equal(e.typedSignHash(ACCOUNT, 31337, h, app, contents, "Mail(Person to)Person(address w)Mail"), "0x2b697ceb05fe3bc0302fe2345a224b62db53a6e20da9b82e063aab35b23fc033");
  for (const bad of ["mail(uint256 a)", "A(uint256 x)B", "Ma il(uint256 a)", ""]) assert.equal(e.typedSignHash(ACCOUNT, 31337, h, app, contents, bad), null, bad);
  assert.equal(e.typedSignHash(ACCOUNT, 31337, zeroHash, app, contents, "Mail(Person to)Person(address w)Mail"), null);
});

// Info: (20261211 - Luphia) ── 伺服器驗證（verifyAccountSignature） ──

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const priv = p256.utils.randomPrivateKey();
const pub = p256.getPublicKey(priv, false);
const qx = bytesToHex(pub.slice(1, 33));
const qy = bytesToHex(pub.slice(33, 65));
const rpIdHash = bytesToHex(sha256(new TextEncoder().encode("cafeca.io")));
const keyId = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [qx, qy]));

function webauthn(challenge: Hex) {
  const ad = new Uint8Array(37);
  ad.set(sha256(new TextEncoder().encode("cafeca.io")), 0);
  ad[32] = 0x05;
  const clientDataJSON = `{"type":"webauthn.get","challenge":"${b64url(Buffer.from(challenge.slice(2), "hex"))}","origin":"https://cafeca.io"}`;
  const msg = sha256(new Uint8Array([...ad, ...sha256(new TextEncoder().encode(clientDataJSON))]));
  const sig = p256.sign(msg, priv, { lowS: true });
  return {
    authenticatorData: bytesToHex(ad),
    clientDataJSON,
    challengeIndex: BigInt(clientDataJSON.indexOf('"challenge":"')),
    typeIndex: BigInt(clientDataJSON.indexOf('"type":"webauthn.get"')),
    r: ("0x" + sig.r.toString(16).padStart(64, "0")) as Hex,
    s: ("0x" + sig.s.toString(16).padStart(64, "0")) as Hex,
  };
}

const V3 = addr(0x3333);
const MIGRATED = addr(0x2222);
const HASH = keccak256(stringToHex("server challenge"));

before(async () => {
  e = await import("../lib/erc7739");
  ({ verifyAccountSignature: verifySite } = await import("./passkey-auth/account-signature"));
  ({ update } = await import("./store"));
  await update((s) => {
    const key = { qx, qy, rpIdHash, keyClass: 1, addedAt: 1, source: "register" as const };
    s.identities = {
      [V3.toLowerCase()]: { id: V3, rootKeyId: keyId, factoryKind: "v3", createdAt: 1, source: "register" },
      [MIGRATED.toLowerCase()]: { id: MIGRATED, rootKeyId: keyId, factoryKind: "v2", createdAt: 1, source: "register", keyring2At: 2 },
    };
    s.identityKeys = { [V3.toLowerCase()]: { [keyId]: key }, [MIGRATED.toLowerCase()]: { [keyId]: key } };
  });
});

const v1sig = (h: Hex) =>
  concat([
    K1,
    encodeAbiParameters(
      [{ type: "tuple", components: [{ name: "keyId", type: "bytes32" }, { name: "sig", type: "tuple", components: [{ name: "authenticatorData", type: "bytes" }, { name: "clientDataJSON", type: "string" }, { name: "challengeIndex", type: "uint256" }, { name: "typeIndex", type: "uint256" }, { name: "r", type: "bytes32" }, { name: "s", type: "bytes32" }] }] }],
      [{ keyId, sig: webauthn(h) }],
    ),
  ]);

for (const [name, account] of [["v3 身分", V3], ["已遷移的第一代身分", MIGRATED]] as const) {
  test(`${name}：ERC-7739 簽章通過，第一代格式與未重雜湊的簽章拒絕`, async () => {
    const ok = e.encode7739(K2, keyId, webauthn(e.personalSignHash(account, 28222, HASH)));
    assert.deepEqual(await verify(account, HASH, ok), { ok: true, keyId, source: "directory" });
    assert.deepEqual(await verifySite(account, HASH, ok, "https://cafeca.io:8443"), { ok: false, reason: "invalid" });
    // Info: (20261211 - Luphia) 綁定帳戶：同一把金鑰給另一個帳戶簽的不能用
    const other = account === V3 ? MIGRATED : V3;
    assert.equal((await verify(other, HASH, ok)).ok, false);
    assert.deepEqual(await verify(account, HASH, e.encode7739(K2, keyId, webauthn(HASH))), { ok: false, reason: "invalid" });
    assert.deepEqual(await verify(account, HASH, v1sig(HASH)), { ok: false, reason: "unsupported-validator" });
  });
}

test("TypedDataSign：同意 SignIn；Permit 類結構一律拒絕", async () => {
  const typed = {
    domain: { name: "CAFECA Sign-In", version: "1", chainId: 28222, verifyingContract: V3 },
    types: { SignIn: [{ name: "nonce", type: "string" }] },
    primaryType: "SignIn",
    message: { nonce: "n" },
  } as const;
  const p = e.typedParts(typed);
  const s = e.encode7739(K2, keyId, webauthn(e.typedSignHash(V3, 28222, p.hash, p.appDomainSeparator, p.contents, p.contentsDescription)!), p);
  assert.equal((await verify(V3, p.hash, s)).ok, true);
  const permit = { ...typed, types: { Permit: [{ name: "nonce", type: "string" }] }, primaryType: "Permit" } as const;
  const q = e.typedParts(permit);
  const s2 = e.encode7739(K2, keyId, webauthn(e.typedSignHash(V3, 28222, q.hash, q.appDomainSeparator, q.contents, q.contentsDescription)!), q);
  assert.deepEqual(await verify(V3, q.hash, s2), { ok: false, reason: "invalid" });
});

test("編碼與解碼一致", () => {
  const w = webauthn(HASH);
  const d = e.decode7739(e.encode7739(K2, keyId, w, { appDomainSeparator: keccak256("0x01"), contents: keccak256("0x02"), contentsDescription: "A(uint256 x)" }))!;
  assert.equal(d.validator.toLowerCase(), K2.toLowerCase());
  assert.equal(d.keyId, keyId);
  assert.equal(d.contentsDescription, "A(uint256 x)");
  assert.equal(d.sig.r, w.r);
});

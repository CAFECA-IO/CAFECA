import { test } from "node:test";
import assert from "node:assert/strict";
import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, concat, encodeAbiParameters, type Hex } from "viem";
import { decode1271, verifyWebAuthn, type WebAuthnSig } from "./webauthn-verify";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const N = p256.CURVE.n;

function setup(opts: { flags?: number; rpId?: string; highS?: boolean; type?: string } = {}) {
  const priv = p256.utils.randomPrivateKey();
  const pub = p256.getPublicKey(priv, false);
  const qx = bytesToHex(pub.slice(1, 33));
  const qy = bytesToHex(pub.slice(33, 65));
  const rpIdHash = bytesToHex(sha256(new TextEncoder().encode("wallet.cafeca.io")));
  const challenge = sha256(new TextEncoder().encode("login"));
  const ad = new Uint8Array(37);
  ad.set(sha256(new TextEncoder().encode(opts.rpId ?? "wallet.cafeca.io")), 0);
  ad[32] = opts.flags ?? 0x05;
  const clientDataJSON = `{"type":"${opts.type ?? "webauthn.get"}","challenge":"${b64url(challenge)}","origin":"https://wallet.cafeca.io"}`;
  const cd = new TextEncoder().encode(clientDataJSON);
  const msg = sha256(new Uint8Array([...ad, ...sha256(cd)]));
  const sig = p256.sign(msg, priv, { lowS: true });
  const s = opts.highS ? N - sig.s : sig.s;
  const w: WebAuthnSig = {
    authenticatorData: bytesToHex(ad),
    clientDataJSON,
    challengeIndex: BigInt(clientDataJSON.indexOf('"challenge":"')),
    typeIndex: BigInt(clientDataJSON.indexOf('"type":"webauthn.get"')),
    r: ("0x" + sig.r.toString(16).padStart(64, "0")) as Hex,
    s: ("0x" + s.toString(16).padStart(64, "0")) as Hex,
  };
  return { qx, qy, rpIdHash, challenge, w };
}

test("有效的 WebAuthn 斷言通過", () => {
  const t = setup();
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, t.qx, t.qy), true);
});

test("挑戰不符時拒絕", () => {
  const t = setup();
  assert.equal(verifyWebAuthn(sha256(new TextEncoder().encode("other")), t.w, t.rpIdHash, t.qx, t.qy), false);
});

test("rpId 不符時拒絕", () => {
  const t = setup({ rpId: "evil.example" });
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, t.qx, t.qy), false);
});

test("未經使用者驗證（UV）時拒絕", () => {
  const t = setup({ flags: 0x01 });
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, t.qx, t.qy), false);
});

test("high-s 簽章拒絕（與合約一致）", () => {
  const t = setup({ highS: true });
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, t.qx, t.qy), false);
});

test("type 不是 webauthn.get 時拒絕", () => {
  const t = setup({ type: "webauthn.create" });
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, t.qx, t.qy), false);
});

test("其他人的公鑰驗不過", () => {
  const t = setup();
  const o = setup();
  assert.equal(verifyWebAuthn(t.challenge, t.w, t.rpIdHash, o.qx, o.qy), false);
});

test("ERC-1271 簽章格式可解回 keyId 與斷言", () => {
  const t = setup();
  const keyId = bytesToHex(sha256(new TextEncoder().encode("key"))) as Hex;
  const validator = "0xD2e9608f692714F302864947c58BDBe679E6f493";
  const data = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "keyId", type: "bytes32" },
          {
            name: "sig",
            type: "tuple",
            components: [
              { name: "authenticatorData", type: "bytes" },
              { name: "clientDataJSON", type: "string" },
              { name: "challengeIndex", type: "uint256" },
              { name: "typeIndex", type: "uint256" },
              { name: "r", type: "bytes32" },
              { name: "s", type: "bytes32" },
            ],
          },
        ],
      },
    ],
    [{ keyId, sig: t.w }],
  );
  const d = decode1271(concat([validator, data]));
  assert.ok(d);
  assert.equal(d.keyId, keyId);
  assert.equal(d.validator.toLowerCase(), validator.toLowerCase());
  assert.equal(verifyWebAuthn(t.challenge, d.sig, t.rpIdHash, t.qx, t.qy), true);
  assert.equal(decode1271("0x1234"), null);
});

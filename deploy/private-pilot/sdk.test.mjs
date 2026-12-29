import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { finishLogin, verifyLogin } from "../../app/sdk/cafeca-private.ts";
import { token } from "./vault.mjs";

const { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } =
  createRequire(new URL("../../app/package.json", import.meta.url))("jose");

// Info: (20261229 - Luphia) 機構在成功驗章後仍要核對允許欄位。用合成簽發者驗證錯站、錯身分及過度揭露的回應會被拒絕。
test("openid 拒絕錯誤對象、時效、nonce、範圍和任何額外身分欄位", async t => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const pub = await exportJWK(publicKey), kid = await calculateJwkThumbprint(pub);
  const keys = { keys: [{ ...pub, kid, alg: "ES256", use: "sig" }], cafeca_active_kid: kid };
  const access = token(), now = Math.floor(Date.now() / 1000);
  const attempt = { issuer: "https://pilot.example", clientId: "cl_" + token(), nonce: token(), scope: "openid",
    redirect: "https://one.example/callback", expires: Date.now() + 120000, state: token(), verifier: token() };
  const claims = { iss: attempt.issuer, aud: attempt.clientId, sub: token(), nonce: attempt.nonce, iat: now, exp: now + 90,
    action: "login", mode: "A", auth_time: now - 2, at_hash: createHash("sha256").update(access).digest().subarray(0, 16).toString("base64url") };
  const sign = delta => new SignJWT({ ...claims, ...delta }).setProtectedHeader({ alg: "ES256", typ: "cafeca-id+jwt", kid }).sign(privateKey);
  const good = await sign({});
  assert.equal((await verifyLogin(good, access, attempt, keys)).sub, claims.sub);
  const invalid = [{ iss: "https://wrong.example" }, { aud: "cl_" + token() }, { nonce: token() }, { action: "sign" },
    { mode: "B" }, { auth_time: now - 61 }, { exp: now - 1 }, { exp: now + 121 }, { l2: true },
    { receipt: token() }, { account: "0x" + "a".repeat(40) }, { pairwise_id: "0x" + "b".repeat(64) }, { email: "test@example.invalid" }];
  for (const extra of invalid) await assert.rejects(verifyLogin(await sign(extra), access, attempt, keys));
  await assert.rejects(verifyLogin(good, token(), attempt, keys));
  await assert.rejects(verifyLogin(good, access, { ...attempt, scope: "openid l2" }, keys));
  await assert.rejects(verifyLogin(good, access, { ...attempt, expires: Date.now() - 1 }, keys));
  await assert.rejects(verifyLogin(good, access, attempt, { ...keys, cafeca_active_kid: token() }));
  const c = { issuer: attempt.issuer, clientId: attempt.clientId, secret: token(), redirect: attempt.redirect };
  const callback = attempt.redirect + "?" + new URLSearchParams({ iss: attempt.issuer, code: token(), state: attempt.state });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw Error("UNEXPECTED"); });
  for (const bad of [callback.replace("one.example", "two.example"), callback.replace("pilot.example", "other.example"),
    callback + "&state=duplicate", callback.replace(attempt.state, token())]) {
    await assert.rejects(finishLogin(c, bad, async state => state === attempt.state ? attempt : null));
  }
  await assert.rejects(finishLogin(c, callback, async () => ({ ...attempt, clientId: "cl_" + token() })));
  assert.equal(calls, 0);
  t.diagnostic("正確權杖通過。17 個權杖條件和 5 個錯誤回呼均被拒絕，錯誤回呼沒有進入兌換。");
});

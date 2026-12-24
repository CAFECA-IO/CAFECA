/**
 * Info: (20261224 - Luphia)
 * HSM（PKCS#11）檢查：npm run hsm -- status
 * 讀 .env.local 的 PKCS11_* 設定，確認每把金鑰存在、不可匯出，並各做一次簽章自我測試。
 * 一般輪替只準備 KYC 簽發者。登入、調閱與舊版代號物件均須分開管理。
 */
import { existsSync, readFileSync } from "fs";

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== "status"))
  throw new Error("用法 npm run hsm -- status");

if (existsSync(".env.local"))
  for (const l of readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
const { pkcs11DigestSigner, pkcs11Extractable, pkcs11Mac, pkcs11P256 } = await import("../src/server/keys-pkcs11");
const { keccak256, toHex, recoverAddress } = await import("viem");
const { p256 } = await import("@noble/curves/p256");
const { createHash } = await import("crypto");

let bad = 0;
const row = (ok: boolean, msg: string) => {
  if (!ok) bad++;
  console.log(`${ok ? "✓" : "✕"} ${msg}`);
};
const configured = ["PKCS11_KYC_SIGNER_LABEL", "PKCS11_NEXT_KYC_SIGNER_LABEL", "PKCS11_LOGIN_LABEL",
  "PKCS11_NEXT_LOGIN_LABEL", "PKCS11_DISCLOSURE_LABEL", "PKCS11_PAIRWISE_LABEL", "PKCS11_NEXT_PAIRWISE_LABEL"]
  .map(k => process.env[k]).filter(Boolean);
if (!configured.length || new Set(configured).size !== configured.length) {
  console.error("HSM 檢查需要有效且用途分離的金鑰標籤");
  process.exit(1);
}
if (process.env.CAFECA_FEDERATION === "private" && (!process.env.PKCS11_LOGIN_LABEL ||
    process.env.PKCS11_PAIRWISE_LABEL || process.env.PKCS11_NEXT_PAIRWISE_LABEL)) {
  console.error("私密登入須指定登入簽章標籤並停用舊版代號金鑰");
  process.exit(1);
}
for (const env of ["PKCS11_KYC_SIGNER_LABEL", "PKCS11_NEXT_KYC_SIGNER_LABEL"]) {
  if (!process.env[env]) continue;
  try {
    const s = pkcs11DigestSigner(env);
    const addr = await s.address();
    const d = keccak256(toHex(`hsm-selftest-${Date.now()}`));
    const ok = (await recoverAddress({ hash: d, signature: await s.signDigest(d) })) === addr;
    const ex = await pkcs11Extractable("ec", process.env[env]!);
    row(ok && !ex, `${env} secp256k1 ${addr}${ex ? "（可匯出！）" : ""}`);
  } catch {
    row(false, env + " 自我測試失敗");
  }
}
const signingKeys = new Set<string>();
for (const env of ["PKCS11_DISCLOSURE_LABEL", "PKCS11_LOGIN_LABEL", "PKCS11_NEXT_LOGIN_LABEL"]) {
  const label = process.env[env];
  if (!label) continue;
  try {
    const s = pkcs11P256(env)!;
    const { x, y } = await s.publicXY();
    const msg = new TextEncoder().encode("hsm-selftest");
    const sig = await s.signSha256(msg);
    const ok = p256.verify(sig, createHash("sha256").update(msg).digest(), new Uint8Array([4, ...x, ...y]), { lowS: false });
    const ex = await pkcs11Extractable("ec", label);
    const point = Buffer.from([...x, ...y]).toString("hex");
    const reused = signingKeys.has(point);
    signingKeys.add(point);
    row(ok && !ex && !reused, env + " P-256" + (ex ? "（可匯出）" : "") + (reused ? "（金鑰重用）" : ""));
  } catch {
    row(false, env + " 自我測試失敗");
  }
}
for (const env of ["PKCS11_PAIRWISE_LABEL", "PKCS11_NEXT_PAIRWISE_LABEL"]) {
  if (!process.env[env]) continue;
  try {
    const m = pkcs11Mac(env)!;
    const a = await m.hmacHex("selftest"), b = await m.hmacHex("selftest");
    const ex = await pkcs11Extractable("hmac", process.env[env]!);
    row(a === b && a.length === 66 && !ex, `${env} HMAC-SHA256${ex ? "（可匯出！）" : ""}`);
  } catch {
    row(false, env + " 自我測試失敗");
  }
}
process.exit(bad ? 1 : 0);

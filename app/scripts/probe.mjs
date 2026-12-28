#!/usr/bin/env node
/**
 * Info: (20261207 - Luphia)
 * 對外連線探測（計畫 R-10）：在 Caloud 預備環境的容器內執行，確認服務需要的外部端點都連得到。
 *   node scripts/probe.mjs            （容器內：docker exec／Caloud 主控台）
 *   npm run probe                      （本機）
 * 任何 HTTP 回應（含 4xx）都算「連得到」；逾時、DNS 失敗、連線被拒才算「被擋」。
 * 結束碼：必要端點全部連得到為 0，否則為 1。
 */

const dedicated = process.env.CAFECA_BORG_PROFILE === "dedicated-v1";
const RPC = dedicated ? "http://borg-reader:8555" : process.env.CAFECA_BORG_NODE === "1" ? "http://borg-node:8555" : process.env.RPC_URL ?? "https://borg-rpc.caloud.tw";
const CHAIN_ID = dedicated ? 0xcafeca : 28222;

/** Info: (20261207 - Luphia) [名稱, 網址, 是否必要, 選項] */
const TARGETS = [
  ["BorgChain RPC（eth_chainId）", RPC, true, { method: "POST", rpc: true }],
  ...(dedicated ? [] : [["BorgChain 瀏覽器", "https://borg-explorer.caloud.tw/", false]]),
  ["DropHere（備份，S3 相容）", "https://drophere.io/s3", true, { method: "HEAD" }],
  ["TapPay（正式）", "https://prod.tappaysdk.com/", true],
  ["TapPay（測試）", "https://sandbox.tappaysdk.com/", false],
  ["Apple Pay 閘道", "https://apple-pay-gateway.apple.com/", true],
  ["Google Pay", "https://pay.google.com/gp/p/js/pay.js", true],
  ["Sign in with Apple（JWKS）", "https://appleid.apple.com/auth/keys", true],
  ["Google OIDC", "https://accounts.google.com/.well-known/openid-configuration", true],
  ["Web Push：Apple", "https://web.push.apple.com/", true],
  ["Web Push：Google（FCM）", "https://fcm.googleapis.com/", true],
  ["Web Push：Mozilla", "https://updates.push.services.mozilla.com/", true],
  ["商工登記（法人監控）", process.env.GCIS_COMPANY_URL ?? "https://data.gcis.nat.gov.tw/", false],
  ["MediaPipe 模型（建置時）", "https://storage.googleapis.com/", false],
  ["Hugging Face（KYC 模型，建置時）", "https://huggingface.co/", false],
];

async function probe([name, url, required, opt = {}]) {
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const init = { method: opt.method ?? "GET", signal: ctrl.signal, redirect: "manual" };
    if (opt.rpc) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
    }
    const res = await fetch(url, init);
    let note = `HTTP ${res.status}`;
    let ok = true;
    if (opt.rpc) {
      const j = await res.json().catch(() => null);
      const id = j?.result ? parseInt(j.result, 16) : null;
      ok = id === CHAIN_ID;
      note = id === null ? `RPC 無回應內容（HTTP ${res.status}）` : `chainId ${id}${ok ? "" : `（應為 ${CHAIN_ID}）`}`;
    }
    return { name, url, required, ok, note, ms: Date.now() - started };
  } catch (e) {
    const cause = e?.cause?.code ?? e?.name ?? "error";
    return { name, url, required, ok: false, note: cause === "AbortError" ? "逾時" : String(cause), ms: Date.now() - started };
  } finally {
    clearTimeout(t);
  }
}

const results = await Promise.all(TARGETS.map(probe));
for (const r of results) {
  const mark = r.ok ? "✓" : r.required ? "✕" : "!";
  console.log(`${mark} ${r.name.padEnd(28)} ${String(r.ms).padStart(5)} ms  ${r.note}  ${r.url}`);
}
const blocked = results.filter((r) => r.required && !r.ok);
if (blocked.length) {
  console.log(`\n${blocked.length} 個必要端點連不到，請 Caloud 管理員開放：\n${blocked.map((r) => `  - ${new URL(r.url).host}`).join("\n")}`);
  process.exit(1);
}
console.log("\n必要端點全部連得到");

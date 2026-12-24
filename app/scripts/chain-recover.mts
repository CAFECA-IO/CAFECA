/**
 * Info: (20261224 - Luphia)
 * 鏈重置復原（docs/chain-reset.md）。在保存資料（data/）的那台主機、App 目錄下執行；
 * 也可以改用後台 /admin/chain（Caloud 上的 App 請用後台）。
 *
 *   npm run chain:recover -- plan                 預覽：創世區塊檢查、存證序列的接續、實名證明的重新簽發（不送交易）
 *   npm run chain:recover -- checkpoint           新的 CafecaAnchor 接續本機歷史
 *   npm run chain:recover -- redeploy [--limit N] 重新部署已登記身分的錢包合約（鏈上功能與 L2 查核需要有效裝置）
 *   npm run chain:recover -- reattest [--limit N] 依資料庫的核准結果重新簽發實名證明（可重跑，已簽發的略過）
 *
 * 部署位址優先讀後台版本，再讀 CAFECA_DEPLOYMENT 或 deployments/<network>.<env>.json。
 */
import { existsSync, readFileSync } from "fs";
import { deploymentFile, ENV_FILE, NETWORK } from "./network.mjs";

const [cmd, ...flags] = process.argv.slice(2);
if (!["plan", "checkpoint", "redeploy", "reattest"].includes(cmd ?? "")) {
  console.log("用法：npm run chain:recover -- plan | checkpoint | redeploy | reattest [--limit N]");
  process.exit(1);
}

if (existsSync(ENV_FILE))
  for (const l of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
const p = deploymentFile();
if (p && !process.env.CAFECA_DEPLOYMENT) process.env.CAFECA_DEPLOYMENT = JSON.stringify(JSON.parse(readFileSync(p, "utf8")));
if (!process.env.NEXT_PUBLIC_CAFECA_NETWORK) process.env.NEXT_PUBLIC_CAFECA_NETWORK = JSON.stringify(NETWORK);

await (await import("../src/server/contract-settings")).loadContractSettings();
const { chainResetStatus, runCheckpoints, runReattest, runRedeploy } = await import("../src/server/chain-reset");
const limitArg = () => {
  const i = flags.indexOf("--limit");
  return i >= 0 ? Number(flags[i + 1]) : undefined;
};
const who = `cli:${process.env.USER ?? "unknown"}`;

if (cmd === "plan") {
  const r = await chainResetStatus();
  console.log(`部署 ${r.deployment}（startBlock ${r.startBlock}）`);
  console.log(r.genesis.ok ? `創世區塊 ✓ ${r.genesis.expected ?? "（部署檔沒有記錄，不檢查）"}` : `✗ ${r.genesis.error}`);
  console.log("\n存證序列");
  if (!Array.isArray(r.anchors)) console.log(`  ✗ ${r.anchors.error}`);
  else if (!r.anchors.length) console.log("  （沒有紀錄）");
  else for (const a of r.anchors) console.log(`  ${a.seqType.padEnd(16)} 本機 ${a.localLast} · 合約 ${a.chainHead} · 待送 ${a.pending} → ${a.action}${a.problem ? `（${a.problem}）` : ""}`);
  console.log("\n錢包合約");
  if ("error" in r.accounts) console.log(`  ✗ ${r.accounts.error}`);
  else {
    console.log(`  待部署 ${r.accounts.todo.length} · 已部署 ${r.accounts.done} · 無法代為部署 ${r.accounts.skipped.length}`);
    for (const i of r.accounts.todo) console.log(`  + ${i.account} ${i.kind} · ${i.why}`);
    for (const i of r.accounts.skipped) console.log(`  - ${i.account} · ${i.why}`);
  }
  console.log("\n實名證明");
  if ("error" in r.reattest) console.log(`  ✗ ${r.reattest.error}`);
  else {
    console.log(`  待簽發 ${r.reattest.todo.length} · 已有證明 ${r.reattest.done.length} · 不簽發 ${r.reattest.skipped.length}`);
    for (const i of r.reattest.todo) console.log(`  + ${i.account} ${i.kind} L${i.level} 到期 ${new Date(i.expiry * 1000).toISOString().slice(0, 10)} · ${i.why}`);
    for (const i of r.reattest.skipped) console.log(`  - ${i.account} ${i.kind} · ${i.why}`);
  }
} else if (cmd === "checkpoint") {
  const rs = await runCheckpoints(who);
  for (const r of rs) console.log(`${r.seqType.padEnd(16)} ${r.txHash ? `✓ 接續第 ${r.localLast} 筆 ${NETWORK.explorer}/tx/${r.txHash}` : r.error ? `✗ ${r.error}` : `${r.action}${r.problem ? `（${r.problem}）` : ""}`}`);
  if (rs.some((r) => r.error)) process.exitCode = 1;
} else if (cmd === "redeploy") {
  const r = await runRedeploy(who, { limit: limitArg() });
  for (const x of r.results) console.log(`${x.account} ${x.kind} ${x.tx ? `✓ ${x.tx === "exists" ? "已部署" : `${NETWORK.explorer}/tx/${x.tx}`}` : `✗ ${x.error}`}`);
  console.log(`\n完成 ${r.results.filter((x) => x.tx).length}，失敗 ${r.results.filter((x) => x.error).length}，已部署 ${r.alreadyDone}，無法代為部署 ${r.skipped.length}，尚餘 ${r.remaining}`);
  if (r.results.some((x) => x.error)) process.exitCode = 1;
} else {
  const r = await runReattest(who, { limit: limitArg() });
  for (const x of r.results) console.log(`${x.account} ${x.kind} ${x.tx ? `✓ ${NETWORK.explorer}/tx/${x.tx}` : `✗ ${x.error}`}`);
  console.log(`\n完成 ${r.results.filter((x) => x.tx).length}，失敗 ${r.results.filter((x) => x.error).length}，已有證明 ${r.alreadyDone}，不簽發 ${r.skipped.length}，尚餘 ${r.remaining}`);
  if (r.results.some((x) => x.error)) process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);

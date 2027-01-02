import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapNode } from "./borg-prefetch.mjs";
import { startBorgPeer } from "./borg-peer.mjs";
import { watchBorg, watchDedicated } from "./borg-watch.mjs";
import { handoffAssets } from "./asset-handoff.mjs";

// Info: (20261228 - Luphia) 部署與領獎各自在隔離工作程序執行。任何一把包裝鑰誤配到網站都停止啟動。
if (process.env.CAFECA_DEPLOY_WALLET_WRAP || process.env.CAFECA_REWARD_WRAP) throw new Error("WALLET_ISOLATION");

// Info: (20261227 - Luphia) 包裝金鑰只交給 production 的網站子程序。節點監看、同步和其他環境都不需要。
const pilotWrap = process.env.CALOUD_ENV === "production" ? process.env.CAFECA_PILOT_WRAP_KEY : undefined;
delete process.env.CAFECA_PILOT_WRAP_KEY;
delete process.env.CAFECA_BORG_GENESIS;
delete process.env.CAFECA_AWAITING_CHAIN;
const dedicated = process.env.CAFECA_BORG_PROFILE === "dedicated-v1";
const web = process.env.CAFECA_DEPLOYMENT_MODE === "web-v1";
if (process.env.CAFECA_DEPLOYMENT_MODE && (!web || process.env.CALOUD_ENV !== "production" ||
    process.env.CAFECA_PROOF_VOLUME !== "1" || process.env.CAFECA_BORG_NODE !== "1" || process.env.BORG_BOOTNODE ||
    !process.env.CAFECA_STATION || process.env.CAFECA_BACKGROUND_JOBS === "off")) throw new Error("WEB_DEPLOYMENT_PROFILE");
if (process.env.CAFECA_BORG_PROFILE && !dedicated) throw new Error("BORG_PROFILE_INVALID");
if (dedicated && (process.env.CALOUD_ENV !== "production" || process.env.CAFECA_BORG_NODE !== "1" ||
    process.env.BORG_CHAIN_ID !== "13303498" || process.env.BORG_BOOTNODE || process.env.BORG_CHECKPOINT))
  throw new Error("DEDICATED_BORG_MISMATCH");

// Info: (20270102 - Luphia) 在啟動任何子程序前核對公開資源，專用快取金鑰不交給 Next 或節點。
try {
  const result = handoffAssets(process.cwd(), process.env);
  if (result) console.log("ASSET_HANDOFF_READY", result);
} catch {
  throw new Error("ASSET_HANDOFF_FAILED");
}

// Info: (20261228 - Luphia) 獨立網不啟動舊鏈橋接、快照或修補流程。父程序保存觀測時間，重載 Next.js 不會跳過驗收。
function localProof() {
  if (process.env.CAFECA_PROOF_VOLUME === "1") {
    const proofFile = "/app/borg-evidence/peer";
    const reset = () => rmSync(proofFile + ".health", { force: true });
    reset();
    return { proofFile, stop: reset };
  }
  const dir = mkdtempSync(join(tmpdir(), "cafeca-chain-"));
  return { proofFile: join(dir, "proof"), stop() { rmSync(dir, { recursive: true, force: true }); } };
}
const shared = web && !dedicated ? localProof() : undefined;
const peer = dedicated ? localProof() : startBorgPeer(process.env);
const monitor = new AbortController();
const watch = dedicated ? watchDedicated(peer.proofFile, monitor.signal) : watchBorg(process.env, peer, monitor.signal, shared?.proofFile);
void watch.catch(() => {
  if (!monitor.signal.aborted) console.error("[BORG] WATCH_FAILED");
});
if (!dedicated) void bootstrapNode(process.env).catch((err) => console.error("[BORG] 初始化失敗", err.message));

// Info: (20261220 - Luphia) 容器 PID 1 保持不變。等舊的 Next.js 程序結束後才啟動下一版，兩者不共寫 data。
let child;
let stopping = false;
function start() {
  const env = { ...process.env, CAFECA_SUPERVISED: "1", CAFECA_PEER_PROOF: peer?.proofFile,
    ...(pilotWrap ? { CAFECA_PILOT_WRAP_KEY: pilotWrap } : {}) };
  child = fork("./server.js", [], { env });
  let reload = false;
  child.on("message", (message) => {
    if (message === "cafeca:reload-contracts" && !stopping && !reload) {
      reload = true;
      /**
       * Info: (20261220 - Luphia)
       * after() 通知時 HTTP socket 可能還在處理回應。讓 Node 先完成收尾，
       * 避免立即查詢版本的 keep-alive 連線阻擋 server.close()。
       */
      const previous = child;
      setTimeout(() => {
        if (!stopping && previous === child) previous.kill("SIGTERM");
      }, 200).unref();
    }
  });
  child.on("exit", (code) => {
    if (reload && !stopping) start();
    else {
      monitor.abort();
      peer?.stop();
      shared?.stop();
      process.exitCode = stopping ? 0 : (code ?? 1);
    }
  });
}
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    monitor.abort();
    child.kill(signal);
  });
}
start();

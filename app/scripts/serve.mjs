import { fork } from "node:child_process";
import { bootstrapNode } from "./borg-prefetch.mjs";
import { startBorgPeer } from "./borg-peer.mjs";
import { watchBorg } from "./borg-watch.mjs";

// Info: (20261227 - Luphia) 包裝金鑰只交給 production 的網站子程序。節點監看、同步和其他環境都不需要。
const pilotWrap = process.env.CALOUD_ENV === "production" ? process.env.CAFECA_PILOT_WRAP_KEY : undefined;
delete process.env.CAFECA_PILOT_WRAP_KEY;
const peer = startBorgPeer(process.env);
const monitor = new AbortController();
void watchBorg(process.env, peer, monitor.signal).catch(() => {
  if (!monitor.signal.aborted) console.error("[BORG] WATCH_FAILED");
});
void bootstrapNode(process.env).catch((err) => console.error("[BORG] 初始化失敗", err.message));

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

import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Info: (20261220 - Luphia)
 * 只有 borg-node 主動撥號。此連線只傳輸 BORG 的 libp2p，Noise 握手與 Peer ID 驗證由節點負責。
 * 在容器的父程序維持連線，後台套用合約並重啟 Next.js 時不打斷同步。
 */
export function startBorgPeer(env, dial = request, listen = { host: "0.0.0.0", port: 4721 }) {
  const target = env.CALOUD_ENV;
  if (env.CAFECA_BORG_NODE !== "1" || !["staging", "production"].includes(target) || env.BORG_BOOTNODE) return;
  const dir = mkdtempSync(join(tmpdir(), "cafeca-peer-"));
  const proofFile = join(dir, "proof");
  const protocol = "borgchain-p2p";
  let current;
  const server = createServer({ pauseOnConnect: true }, (local) => {
    if (current) return local.destroy();
    current = local;
    const nonce = randomBytes(32).toString("hex");
    const proof = createHash("sha256").update(nonce).digest("hex");
    // Info: (20261220 - Luphia) 只在握手期間共享摘要。原碼留在記憶體，透過 TLS 交給指定的對端。
    writeFileSync(proofFile, JSON.stringify({ proof, expires: Date.now() + 10_000 }), { mode: 0o600 });
    const req = dial("https://borg-rpc.caloud.tw/p2p/28222", {
      agent: false,
      headers: {
        Connection: "Upgrade", Upgrade: protocol, Authorization: `Bearer ${nonce}`, "X-CAFECA-Env": target,
      },
    });
    let remote;
    const timer = setTimeout(() => close(), 9500);
    function clearProof() {
      clearTimeout(timer);
      rmSync(proofFile, { force: true });
    }
    function close() {
      if (current !== local) return;
      current = undefined;
      rmSync(proofFile + ".connected", { force: true });
      clearProof();
      req.destroy();
      local.destroy();
      remote?.destroy();
    }
    local.on("error", close).on("close", close);
    req.once("error", (err) => {
      if (current === local) console.warn("[BORG] 同步連線失敗", err.code);
      close();
    });
    req.once("response", (res) => {
      console.warn(`[BORG] 對等連線尚未就緒 (HTTP ${res.statusCode})`);
      res.destroy();
      close();
    });
    req.once("upgrade", (res, socket, head) => {
      remote = socket;
      if (current !== local) return socket.destroy();
      if (res.statusCode !== 101 || res.headers.upgrade?.toLowerCase() !== protocol) return close();
      clearProof();
      writeFileSync(proofFile + ".connected", "", { mode: 0o600 });
      local.setNoDelay();
      socket.setNoDelay();
      socket.on("error", close).on("close", close).setTimeout(105_000, close);
      if (head.length) local.write(head);
      socket.pipe(local).pipe(socket);
      console.info(`[BORG] 已連接 ${target} 的 P2P 同步入口`);
    });
    req.end();
  });
  server.on("close", () => rmSync(dir, { force: true, recursive: true }));
  server.listen(listen);
  return { server, proofFile, stop() { server.close(); current?.destroy(); } };
}

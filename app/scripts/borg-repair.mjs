import { setTimeout as delay } from "node:timers/promises";
import { genesis, metadata, networkStatus } from "./borg-bootstrap.mjs";
import { prefetch } from "./borg-prefetch.mjs";

const internal = "http://borg-node:8556";
const check = (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); };

/**
 * Info: (20261225 - Luphia)
 * c054 在大量標頭未命中快取時可能整批逾時。只在同一個專案卷上啟動無出塊金鑰的跟隨節點。
 * 8556 限補塊期間使用，不能代理使用者請求。鏈的驗證與執行仍由 BORG 負責。
 */
export async function refill({
  floor, command, linked, signal, request = fetch, now = Date.now,
  pause = (ms) => delay(ms, undefined, { signal }), preload = prefetch, info = console.info,
}) {
  let turn = 0;
  let reconnecting;
  let covered = floor;
  let stopped = false;
  const limit = () => {
    signal.throwIfAborted();
    check(!stopped, "STOPPED");
  };
  const rpc = async (method, params = []) => {
    limit();
    const r = await request(internal, {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error", cache: "no-store",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    });
    const body = await r.json();
    check(r.ok && body?.id === 1 && !body.error && body.result != null, "RPC_NOT_READY");
    return body.result;
  };
  const height = async () => {
    const head = await rpc("eth_blockNumber");
    check(/^0x[0-9a-f]+$/i.test(head) && Number.isSafeInteger(Number(head)) && Number(head) >= covered, "BAD_HEAD");
    return Number(head);
  };
  async function ready() {
    const until = now() + 130_000;
    while (now() < until) {
      limit();
      const peers = Number(await rpc("net_peerCount").catch(() => -1));
      if (peers > 0 || (turn && peers === 0 && linked())) {
        const id = await rpc("eth_chainId");
        const zero = await rpc("eth_getBlockByNumber", ["0x0", false]);
        check(Number(id) === 28222 && zero?.hash === genesis, "WRONG_CHAIN");
        covered = await height();
        info("[BORG] CONNECTED", turn, covered);
        return;
      }
      await pause(turn ? 500 : 1200);
    }
    check(false, "NO_PEER");
  }
  // Info: (20261225 - Luphia) 同一波兩批取回失敗只重撥一次。節點正在重播時不打斷它，也不重新送出任何交易。
  async function reconnect(generation) {
    if (reconnecting) return reconnecting;
    if (generation !== turn) return;
    reconnecting = (async () => {
      limit();
      const h = await height();
      if (h > covered) { covered = h; return; }
      check(turn < 14, "DIAL_LIMIT");
      limit();
      command("refill");
      info("[BORG] REDIAL", ++turn);
      await pause(6500);
      await ready();
    })().finally(() => { reconnecting = undefined; });
    return reconnecting;
  }
  const guarded = async (url, init) => {
    limit();
    const bounded = { ...init, signal: AbortSignal.any([signal, init.signal]) };
    if (url !== internal) {
      check(/^https:\/\/borg-explorer\.caloud\.tw\/api\/(?:status|epoch\/\d+|block\/\d+)$/.test(url), "BAD_PROVIDER");
      return request(url, bounded);
    }
    const { method, params } = JSON.parse(init.body);
    check(["net_peerCount", "eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "borgchain_getBlocks"].includes(method), "BAD_METHOD");
    if (method !== "borgchain_getBlocks") return request(url, bounded);
    check(params[0].length > 0 && params[0].length <= 64, "BATCH");
    for (let retry = 0; retry <= 14; retry++) {
      limit();
      if (reconnecting) await reconnecting;
      const generation = turn;
      let raw;
      try {
        const r = await request(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(12_500)]) });
        if (r.ok) raw = await r.json();
      } catch { /* Info: (20261225 - Luphia) 暫時失聯時只重取原本的 CID。 */ }
      if (raw && (!raw.error || !/time[do ]*out|timeout|unavailable|peer|fetch/i.test(String(raw.error.message)))) return Response.json(raw);
      await reconnect(generation);
    }
    check(false, "FETCH_LIMIT");
  };
  try {
    limit();
    command("refill");
    await ready();
    await preload("genesis", guarded, info, { retry: false });
    info("[BORG] CACHE_CHECKED");
    let at = now();
    for (;;) {
      limit();
      const h = await height();
      const reference = await networkStatus(guarded);
      if (h >= reference.finalized - 3 && h <= reference.finalized) {
        const block = await rpc("eth_getBlockByNumber", ["0x" + h.toString(16), false]);
        const ref = await metadata("block/" + h, guarded);
        check(ref.number === h && ref.final === true && /^0x[0-9a-f]{64}$/i.test(block?.hash) && ref.hash === block.hash, "BLOCK_MISMATCH");
        info("[BORG] MATCH", h);
        return h;
      }
      if (h > covered) { covered = h; at = now(); info("[BORG] REPLAY", h); }
      else if (now() - at > 95_000 && h < reference.finalized - 3) { await reconnect(turn); at = now(); }
      await pause(12_000);
    }
  } finally {
    stopped = true;
    command("follow");
  }
}

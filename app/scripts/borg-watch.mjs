import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { genesis, metadata, networkStatus, publish } from "./borg-bootstrap.mjs";
import { refill } from "./borg-repair.mjs";

const base = "/app/borg-history-init/";
const count = (v) => Number.isSafeInteger(v) && v >= 0;

// Info: (20261225 - Luphia) 只比對專案節點已確認的區塊。瀏覽器不提供錢包 RPC，無法藉由單次延遲要求重啟。
export async function sampleBorg(request = fetch) {
  const r = await request("http://127.0.0.1:10002/api/rpc/health", {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6500),
  });
  const d = await r.json();
  if (d?.source !== "project" || d.chainId !== 28222 || d.genesisHash !== genesis ||
      !count(d.height) || d.historyBase !== 0 || d.finalized !== d.height || !count(d.peers) ||
      !count(d.ageSeconds) || !/^0x[0-9a-f]{64}$/.test(d.blockHash) ||
      !["ready", "disconnected", "syncing"].includes(d.status)) throw new Error("NODE_UNCONFIRMED");
  const [status, ref] = await Promise.all([networkStatus(request), metadata("block/" + d.height, request)]);
  if (ref.number !== d.height || ref.final !== true || ref.hash !== d.blockHash || status.finalized < d.height)
    throw new Error("REFERENCE_UNCONFIRMED");
  const tip = status.finalized;
  const ok = r.ok && d.height > 0 && d.status === "ready" && d.peers > 0 && d.ageSeconds <= 60 && tip - d.height <= 3;
  return { height: d.height, hash: d.blockHash, peers: d.peers, tip, ok };
}

export function observeProgress(previous, sample, at) {
  if (!sample) return { at, ok: false, action: "wait" };
  const { height, hash, peers, tip, ok } = sample;
  const continuous = previous && at > previous.at && at - previous.at <= 55_000 &&
    height >= previous.height && tip >= previous.tip && (height !== previous.height || hash === previous.hash);
  const same = continuous && height === previous.height;
  const stillSince = same ? previous.stillSince : at;
  const disconnectedSince = same && !peers && !previous.peers ? previous.disconnectedSince : at;
  const tipAtRest = same ? previous.tipAtRest : tip;
  const healthySince = ok && continuous && previous.ok && !same ? previous.healthySince : at;
  let action = "wait";
  if (!ok && tip > tipAtRest && tip > height) {
    if (at - stillSince >= 180_000 && tip - height >= 128) action = "refill";
    else if (at - disconnectedSince >= 90_000 || at - stillSince >= 180_000) action = "follow";
  }
  return { at, height, hash, tip, peers, ok, healthySince, stillSince, disconnectedSince, tipAtRest, action };
}

export function retryDelay(failures) {
  return Math.min(3_600_000, 120_000 * 2 ** Math.min(5, failures));
}

/**
 * Info: (20261225 - Luphia)
 * 發布識別限制命令的生命週期。共用卷只傳送兩種固定狀態，不傳入參數或可執行檔。
 * 連續五分鐘正常才清掉退避。重新啟動監測時一律重新取樣。
 */
export async function watchBorg(env, peer, signal) {
  if (!peer || env.CALOUD_ENV !== "production" || env.BORG_BOOTNODE || env.CAFECA_BORG_NODE !== "1") return;
  const generation = env.CALOUD_DEPLOYED_AT;
  const enabled = env.CAFECA_BORG_WATCH === "1" && !!generation && env.CAFECA_STORAGE_LOCKED !== "1";
  const heartbeat = () => publish(base + "heartbeat", generation + " " + Math.floor(Date.now() / 1000) + "\n");
  let serial = Date.now();
  const command = (mode) => {
    if (mode === "refill") heartbeat();
    publish(base + "action", generation + " " + mode + " " + (++serial) + "\n");
  };
  let previous, failures = 0, next = 0, misses = 0;
  while (!signal.aborted) {
    await delay(previous ? 30_000 : 12_000, undefined, { signal, ref: false });
    const sample = await sampleBorg().catch(() => null);
    signal.throwIfAborted();
    const state = observeProgress(previous, sample, Date.now());
    previous = state;
    publish(peer.proofFile + ".health", JSON.stringify(state));
    if (state.ok) {
      if (misses >= 2) console.info("[BORG] FOLLOWING", state.height);
      misses = 0;
      if (state.at - state.healthySince >= 300_000) failures = 0;
      continue;
    }
    if (++misses === 2 || misses % 20 === 0) console.warn("[BORG] FOLLOW_UNCONFIRMED", state.height ?? "unknown", state.peers ?? "unknown");
    if (!enabled || state.action === "wait" || state.at < next) continue;
    try {
      if (readFileSync(base + "prefetched", "utf8").trim() !== "genesis") continue;
      console.info("[BORG] RECOVER", state.action, state.height, state.tip);
      if (state.action === "follow") command("follow");
      else {
        const lease = new AbortController();
        const timer = setInterval(() => {
          try { heartbeat(); } catch { lease.abort(); }
        }, 15_000);
        try {
          await refill({
            floor: state.height, command, linked: () => existsSync(peer.proofFile + ".connected"),
            signal: AbortSignal.any([signal, lease.signal, AbortSignal.timeout(3_600_000)]),
          });
        } finally { clearInterval(timer); }
      }
    } catch (e) {
      if (!signal.aborted) console.warn("[BORG] REFILL_INCOMPLETE", /^[A-Z_]{2,32}$/.test(e?.code) ? e.code : "UNAVAILABLE");
    } finally {
      next = Date.now() + retryDelay(failures++);
      previous = undefined;
    }
  }
}

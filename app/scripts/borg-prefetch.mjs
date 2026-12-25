import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decode } from "@ipld/dag-cbor";
import { epoch, genesis, metadata, networkStatus, prepareBorg, publish } from "./borg-bootstrap.mjs";

const groupSize = 1024;
const batch = 64;
function invalid() { throw new Error("區塊索引與測試網不符"); }
const link = (cid) => {
  const id = cid?.toString();
  if (typeof id !== "string" || !/^bafyrei[a-z2-7]{52}$/.test(id)) invalid();
  return id;
};

function envelope(bytes, height, hash) {
  const e = decode(bytes);
  const h = e?.header;
  if (e?.v !== 1 || e.height !== height || h?.code !== 0x90 || h?.multihash?.code !== 0x1b ||
      h.multihash.digest.length !== 32 || h.asCID !== h || (hash && "0x" + Buffer.from(h.multihash.digest).toString("hex") !== hash)) invalid();
  return { header: h.toString(), parent: link(e.parent) };
}

// Info: (20261221 - Luphia) 限兩批並行。節點逐一核對 CID 並只將通過的區塊寫入自己的快取。
async function batches(ids, get) {
  const results = [];
  for (let i = 0; i < ids.length; i += 2 * batch) {
    const work = [get(ids.slice(i, i + batch))];
    if (i + batch < ids.length) work.push(get(ids.slice(i + batch, i + 2 * batch)));
    const got = await Promise.all(work);
    for (const part of got) results.push(...part);
  }
  return results;
}

// Info: (20261221 - Luphia) c054 需要整個週期的標頭與封裝資料。從自己的節點取回索引，依序驗證相鄰區塊，最後對照檢查點。
export async function loadEpoch(info, hash, get, report = console.info) {
  const { first, last } = info;
  if (!/^0x[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(last) || last < epoch || last % epoch || info.epoch !== last / epoch - 1 ||
      info.complete !== true || first !== last - epoch + 1) invalid();
  const root = decode((await get([link(info.index)]))[0]);
  if (root.v !== 1 || root.epoch !== info.epoch || root.first !== first || root.count !== epoch ||
      !Array.isArray(root.groups) || root.groups.length !== Math.ceil(epoch / groupSize)) invalid();
  const groups = await get(root.groups.map(link));
  let height = first;
  let previous;
  for (const bytes of groups) {
    const group = decode(bytes);
    if (!Array.isArray(group) || group.length !== Math.min(groupSize, last - height + 1)) invalid();
    const ids = group.map(link);
    const data = await batches(ids, get);
    const headers = data.map((block, i) => {
      const e = envelope(block, height, height === last ? hash : undefined);
      if (previous && e.parent !== previous) invalid();
      previous = ids[i];
      height++;
      return e.header;
    });
    await batches(headers, get);
    report("[BORG] 已預取週期資料", height - first, "/", epoch);
  }
  if (height !== last + 1) invalid();
}

/**
 * Info: (20261221 - Luphia)
 * 進行中的週期沒有索引。向既定瀏覽器取得最多 32 個已確認的區塊識別碼，再由自己的節點
 * 沿各段的父區塊連結下載。每次把下一批封裝資料及上一批標頭合在同一個請求。
 */
export async function loadTail(first, last, blockAt, get, report = console.info) {
  const count = last - first + 1;
  if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(count) || count < 1 || count > epoch) invalid();
  const step = Math.ceil(count / 32);
  const lanes = [];
  for (let hi = last; hi >= first; hi -= step) {
    const b = await blockAt(hi);
    if (b.number !== hi || b.final !== true || !/^0x[0-9a-f]{64}$/.test(b.hash)) invalid();
    lanes.push({ top: hi, bottom: Math.max(first, hi - step + 1), id: link(b.ipfs?.root), hash: b.hash });
  }
  let pending = lanes.map((l) => l.id);
  let headers = [];
  for (let offset = 0; offset < step; offset++) {
    const n = pending.length;
    const data = await get([...pending, ...headers]);
    pending = [];
    headers = [];
    for (let i = 0; i < n; i++) {
      const lane = lanes[i];
      const h = lane.top - offset;
      const e = envelope(data[i], h, offset === 0 ? lane.hash : undefined);
      headers.push(e.header);
      if (h > lane.bottom) pending.push(e.parent);
      else if (lanes[i + 1] && lanes[i + 1].id !== e.parent) invalid();
    }
    if ((offset + 1) % 32 === 0) report("[BORG] 已預取最近區塊", offset + 1, "/", step);
  }
  await get(headers);
  report("[BORG] 最近區塊已預取", first, last);
}

// Info: (20261221 - Luphia) 8556 僅在首次預取時由節點開啟。只讀取節點資料，無需金鑰，絕不代替正常的 8555。
export async function prefetch(cp, request = fetch, report = console.info, { retry = true } = {}) {
  const archive = cp === "genesis";
  const timeout = AbortSignal.timeout(archive ? 4_680_000 : 660_000);
  const bounded = (url, init) => request(url, { ...init, signal: AbortSignal.any([timeout, init.signal]) });
  const rpc = async (method, params = []) => {
    const res = await bounded("http://borg-node:8556", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(25_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!res.ok) throw new Error("無法讀取預取節點");
    const data = await res.json();
    if (data.error || data.id !== 1) throw new Error("節點未能取得預取資料");
    return data.result;
  };
  const getOnce = async (ids) => {
    if (!ids.length || ids.length > batch) invalid();
    const result = await rpc("borgchain_getBlocks", [ids]);
    if (!Array.isArray(result) || result.length !== ids.length) invalid();
    return result.map((item) => {
      if (typeof item !== "string" || item.length > 2 * 1024 * 1024 + 2 || !/^0x[0-9a-f]+$/i.test(item) || item.length % 2) invalid();
      return Buffer.from(item.slice(2), "hex");
    });
  };
  const get = async (ids) => {
    for (let attempt = 0; ; attempt++) {
      try { return await getOnce(ids); }
      catch (error) {
        if (!retry || !archive || attempt >= 5 || timeout.aborted) throw error;
        await delay(2000, undefined, { signal: timeout });
      }
    }
  };
  const until = Date.now() + 150_000;
  while (!(Number(await rpc("net_peerCount").catch(() => 0)) > 0)) {
    if (Date.now() >= until) throw new Error("等待同儕連線逾時");
    await delay(2000, undefined, { signal: timeout, ref: false });
  }
  const [chainId, zero, height, status] = await Promise.all([
    rpc("eth_chainId"), rpc("eth_getBlockByNumber", ["0x0", false]), rpc("eth_blockNumber"), networkStatus(bounded),
  ]);
  const head = Number(height);
  const [number, hash] = cp.split(":");
  const base = archive ? 0 : Number(number);
  if (Number(chainId) !== 28222 || zero?.hash !== genesis || !/^0x[0-9a-f]+$/i.test(height) || !Number.isSafeInteger(head) ||
      !Number.isSafeInteger(base) || (!archive && base < epoch) || base % epoch || base > status.finalized) invalid();
  const last = Math.floor(status.finalized / epoch) * epoch;
  if (head && status.finalized - head < 128) return;
  if (archive) {
    // Info: (20261221 - Luphia) 先拉近鏈頭的封裝，讓原生同步沿父鏈往回走時能直接命中快取。仍由節點從創世逐塊執行。
    for (let end = last; end > head; end -= epoch) {
      const [info, block] = await Promise.all([metadata("epoch/" + (end / epoch - 1), bounded), metadata("block/" + end, bounded)]);
      if (info.last !== end || block.number !== end || block.final !== true) invalid();
      report("[BORG] 預取完整歷史週期", info.epoch);
      await loadEpoch(info, block.hash, get, report);
    }
  } else if (head === 0) {
    const info = await metadata("epoch/" + (base / epoch - 1), bounded);
    if (info.last !== base) invalid();
    await loadEpoch(info, hash, get, report);
  }
  // Info: (20261221 - Luphia) 舊卷首次升級時可能已跨一個週期。預取最多再一個完整週期，其餘仍由原生同步處理。
  if (!archive && last > Math.max(head, base)) {
    const [info, block] = await Promise.all([metadata("epoch/" + (last / epoch - 1), bounded), metadata("block/" + last, bounded)]);
    if (info.last !== last || block.number !== last || block.final !== true) invalid();
    await loadEpoch(info, block.hash, get, report);
  }
  const first = Math.max(head, last) + 1;
  if (first <= status.finalized) await loadTail(first, status.finalized, (n) => metadata("block/" + n, bounded), get, report);
}

export async function bootstrapNode(env, dir, warm = prefetch) {
  const archive = env.CALOUD_ENV === "production";
  dir ??= archive ? "/app/borg-history-init" : "/app/borg-bootstrap";
  const cp = await prepareBorg(archive ? { ...env, BORG_CHECKPOINT: "genesis" } : env, dir);
  if (!cp || (!archive && cp === "genesis") || env.BORG_BOOTNODE) return;
  const done = join(dir, "prefetched");
  if (existsSync(done) && readFileSync(done, "utf8").trim() === cp) return;
  try {
    if (archive || !env.BORG_CHECKPOINT) await warm(cp);
  } catch (err) {
    console.warn("[BORG] 預取未完成，交由節點原生同步", err.message);
  } finally {
    // Info: (20261221 - Luphia) 此檔只結束預取。是否已驗證快照與追上鏈頭，由正常模式的節點決定。
    publish(done, cp + "\n");
  }
}

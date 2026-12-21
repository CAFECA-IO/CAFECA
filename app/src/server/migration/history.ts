import "server-only";
import { decodeAbiParameters, encodeFunctionData, parseAbiItem, type Address, type Hex, type Log } from "viem";
import { join } from "node:path";
import type { Deployment } from "@/lib/config";
import { BORG_NODE, type NodeStatus } from "../borg-node";
import { checkContracts, type ContractReader } from "../contract-checks";
import { decodeEvents, fingerprint, sources, type IndexedEvent } from "../indexer";
import { atomic } from "./control";
import { check, sha, type ChainReport } from "./model";

type Method =
  "eth_getBlockByNumber" | "eth_getLogs" | "eth_getTransactionReceipt" | "eth_getCode" | "eth_call" | "eth_chainId";
type Query = [Method, unknown[]];
export type Rpc = (q: Query[]) => Promise<unknown[]>;
const hex = (n: number | bigint) => "0x" + n.toString(16);
const hash = (h: string) => /^0x[0-9a-f]{64}$/.test(h);
export function rpc(url: string, request: typeof fetch = fetch): Rpc {
  return async (queries) => {
    check(queries.length > 0 && queries.length <= 100, "RPC_BATCH");
    const r = await request(url, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(35_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(queries.map(([method, params], i) => ({ id: i + 1, method, params, jsonrpc: "2.0" }))),
    });
    check(r.ok, "RPC_UNAVAILABLE");
    const body = await r.json();
    check(Array.isArray(body) && body.length === queries.length, "RPC_INCOMPLETE");
    return queries.map((_, i) => {
      const item = body.find((x) => x.id === i + 1);
      check(item && !item.error && item.result != null, "RPC_INCOMPLETE");
      return item.result;
    });
  };
}

type Block = {
  number: string;
  hash: string;
  parentHash: string;
  stateRoot: string;
  timestamp: string;
  transactions: string[];
};
type Raw = {
  address: Address;
  data: Hex;
  topics: Hex[];
  removed?: boolean;
  blockNumber: string;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: string;
};
type Receipt = { blockHash: Hex; transactionHash: Hex; logs: Raw[] };
const blockQuery = (n: number): Query => ["eth_getBlockByNumber", [hex(n), false]];
const row = (l: Raw) => [
  Number(l.blockNumber),
  l.blockHash.toLowerCase(),
  l.transactionHash.toLowerCase(),
  Number(l.logIndex),
  l.address.toLowerCase(),
  l.topics.map((t) => t.toLowerCase()),
  l.data.toLowerCase(),
];

// Info: (20261221 - Luphia) 合約驗證分兩批向同一高度讀取程式碼與相依地址，減少外部連線與跨越歷史狀態保留期的風險。
function batch(query: Rpc) {
  let pending: { q: Query; resolve: (value: Hex) => void; reject: (err: unknown) => void }[] = [];
  return (q: Query) =>
    new Promise<Hex>((resolve, reject) => {
      pending.push({ q, resolve, reject });
      if (pending.length > 1) return;
      queueMicrotask(async () => {
        const group = pending;
        pending = [];
        try {
          const results = await query(group.map((item) => item.q));
          group.forEach((item, i) => item.resolve(results[i] as Hex));
        } catch (err) {
          group.forEach((item) => item.reject(err));
        }
      });
    });
}

export function requireHistory(node: NodeStatus, start: number) {
  check(
    node.source === "project" &&
      node.status === "ready" &&
      node.chainId === 28222 &&
      node.genesisHash === BORG_NODE.genesis &&
      node.peers &&
      node.peers > 0 &&
      node.height &&
      node.finalized &&
      node.finalized === node.height,
    "NODE_NOT_READY",
  );
  check(node.historyBase === 0 && start === 235 && node.finalized >= 100801, "HISTORY_GAP");
  return node.finalized;
}

// Info: (20261221 - Luphia) 只允許相同創世與同一部署。兩組摘要分別涵蓋全部日誌與索引器實際採用的事件，避免兩站同時回空陣列。
export const reference = {
  addresses: "060b9b29f6e0bf6354adc970548e5de6e23f525096844c993445bd0f437337cc",
  all: "0da58cc3d7d78eadea3445322c65bc12aa44cf5a82606c1d9aa27e05404bb220",
  indexed: "bdba7b69459c50ba8c1a7943297f96bf112f95170c10eee78ffb8485c547a267",
};

export async function history(d: Deployment, node: NodeStatus, query: Rpc, directory?: string, compare?: Rpc) {
  const height = requireHistory(node, d.startBlock);
  check(d.chainId === 28222 && d.genesisHash === BORG_NODE.genesis && d.deployed, "WRONG_CHAIN");
  const src = sources(d);
  const ids = [d.keyring, d.keyring2, d.recovery, d.recovery2, d.identityRegistry, d.memberValidator, d.entityFactory].map(
    (a) => a?.toLowerCase(),
  );
  check(sha(JSON.stringify(ids)) === reference.addresses, "DEPLOYMENT_MISMATCH");
  const checkpoints = [0, 235, 247, 7790, 8868, 86400, 100800, 100801, height];
  const blockCalls = checkpoints.map(blockQuery);
  const [chain, ...blocks] = (await query([["eth_chainId", []], ...blockCalls])) as [string, ...Block[]];
  check(
    Number(chain) === 28222 &&
      blocks[0].hash === BORG_NODE.genesis &&
      blocks[6].hash === "0xf5171b465ec203d9fd4758468636fd5eacede3d12b5ad64a25ae03f81bdbd732" &&
      blocks[7].parentHash === blocks[6].hash &&
      blocks.every((b, i) => Number(b.number) === checkpoints[i] && hash(b.hash) && hash(b.stateRoot)),
    "WRONG_CHAIN",
  );
  const head = blocks[blocks.length - 1];
  if (compare) {
    const peer = (await compare(blockCalls)) as Block[];
    check(
      blocks.every((b, i) => b.hash === peer[i].hash && b.stateRoot === peer[i].stateRoot),
      "BLOCK_MISMATCH",
    );
  }
  check(node.source === "project" && node.blockHash === head.hash, "BLOCK_MISMATCH");
  function readerFor(request: Rpc): ContractReader {
    const read = batch(request);
    return {
      network: async () => ({ chainId: 28222, genesis: BORG_NODE.genesis, head: BigInt(height), historyBase: 0 }),
      code: (address, n) => read(["eth_getCode", [address, hex(n)]]),
      read: async (to, fn, n) => {
        const abi = [parseAbiItem(`function ${fn}() view returns (address)`)];
        const data = await read(["eth_call", [{ to, data: encodeFunctionData({ abi, functionName: fn }) }, hex(n)]]);
        return decodeAbiParameters([{ type: "address" }], data)[0];
      },
    };
  }
  const contracts = await checkContracts(d, readerFor(query));
  if (compare) {
    const peer = await checkContracts(d, readerFor(compare));
    check(
      JSON.stringify(contracts.codes) === JSON.stringify(peer.codes) && peer.links === contracts.links,
      "CONTRACT_MISMATCH",
    );
  }
  const events: IndexedEvent[] = [];
  const raw: Raw[] = [];
  const seen = new Set<string>();
  const heights = new Map<number, Block>();
  const boundaries: string[] = [];
  for (let lo = d.startBlock; lo <= height;) {
    const hi = Math.min(lo + 9999, lo <= 100800 ? 100800 : height);
    const q: Query[] = [["eth_getLogs", [{ address: ids, fromBlock: hex(lo), toBlock: hex(hi) }]]];
    const [logs] = (await query(q)) as Raw[][];
    check(Array.isArray(logs), "HISTORY_GAP");
    if (compare) {
      const [other] = (await compare(q)) as Raw[][];
      check(sha(JSON.stringify(other.map(row))) === sha(JSON.stringify(logs.map(row))), "EVENT_MISMATCH");
    }
    for (const l of logs) {
      const n = Number(l.blockNumber);
      const key = l.transactionHash + ":" + Number(l.logIndex);
      check(
        !l.removed &&
          Number.isSafeInteger(n) &&
          n >= lo &&
          n <= hi &&
          hash(l.blockHash) &&
          hash(l.transactionHash) &&
          ids.includes(l.address.toLowerCase()) &&
          !seen.has(key),
        "EVENT_MISMATCH",
      );
      seen.add(key);
      const [b, receipt] = (await query([blockQuery(n), ["eth_getTransactionReceipt", [l.transactionHash]]])) as [
        Block,
        Receipt,
      ];
      check(
        b.hash === l.blockHash &&
          Number(b.number) === n &&
          b.transactions.includes(l.transactionHash) &&
          receipt.blockHash === b.hash &&
          receipt.transactionHash === l.transactionHash &&
          receipt.logs.some(
            (entry) =>
              Number(entry.logIndex) === Number(l.logIndex) &&
              entry.address.toLowerCase() === l.address.toLowerCase() &&
              JSON.stringify(entry.topics) === JSON.stringify(l.topics) &&
              entry.data === l.data,
          ),
        "RECEIPT_MISMATCH",
      );
      heights.set(n, b);
      raw.push(l);
    }
    boundaries.push(sha(JSON.stringify([lo, hi, logs.map(row)])));
    lo = hi + 1;
  }
  raw.sort(
    (a, b) =>
      Number(a.blockNumber) - Number(b.blockNumber) ||
      Number(a.logIndex) - Number(b.logIndex) ||
      a.transactionHash.localeCompare(b.transactionHash),
  );
  const subset: Raw[] = [];
  for (const l of raw) {
    const log = {
      ...l,
      blockNumber: BigInt(l.blockNumber),
      logIndex: Number(l.logIndex),
      removed: false,
      transactionIndex: 0,
    } as Log;
    const [event] = decodeEvents(src, [log]);
    if (!event) continue;
    events.push({ ...event, t: Number(heights.get(event.b)!.timestamp) * 1000 });
    if (event.b <= 100800) subset.push(l);
  }
  const historical = raw.filter((l) => Number(l.blockNumber) <= 100800);
  check(
    sha(JSON.stringify(historical.map(row))) === reference.all &&
      sha(JSON.stringify(subset.map(row))) === reference.indexed,
    "HISTORY_GAP",
  );
  const [again] = (await query([blockQuery(height)])) as Block[];
  check(again.hash === head.hash && again.stateRoot === head.stateRoot, "BLOCK_MISMATCH");
  if (directory) {
    const output = join(directory, "index");
    atomic(join(output, "events.jsonl"), events.map((e) => JSON.stringify(e) + "\n").join(""));
    atomic(join(output, "state.json"), JSON.stringify({ v: 1, fingerprint: fingerprint(d), lastBlock: height }));
  }
  const report: ChainReport = {
    height,
    hash: head.hash,
    historyBase: 0,
    startBlock: d.startBlock,
    events: events.length,
    digest: sha(JSON.stringify([boundaries, contracts.codes])),
    links: contracts.links,
    codes: contracts.codes.length,
  };
  return {
    report,
    receipts: new Set(raw.map((l) => l.transactionHash)).size,
    logs: raw.length,
    historical: historical.length,
    indexed: subset.map((l) => Number(l.blockNumber)),
  };
}

import "server-only";
import { existsSync, readFileSync } from "node:fs";
import { http, type HttpTransportConfig } from "viem";
import { guarded, requireCondition } from "./activation/trust";
import { dedicated, NETWORK, PILOT_CHAIN } from "@/lib/config";
import { pilotGenesis, sharedGenesis } from "./activation/chain-profile";

/** Info: (20261220 - Luphia) 與鏈重置前的網路共用 chain ID，必須另外比對區塊 0。只接受專案內指定的跟隨節點。 */
export const BORG_NODE = {
  rpc: dedicated ? "http://borg-reader:8555" : "http://borg-node:8555",
  metrics: dedicated ? "http://borg-reader:9017/health" : "http://borg-node:9017/health",
  chainId: dedicated ? PILOT_CHAIN : 28222,
  genesis: dedicated ? pilotGenesis() : sharedGenesis,
} as const;

export const projectNodeEnabled = () => process.env.CAFECA_BORG_NODE === "1";

export type NodeStatus = { source: "external"; status: "unmanaged" } | {
  source: "project";
  status: "ready" | "unavailable" | "wrong-chain" | "disconnected" | "syncing";
  chainId?: number;
  genesisHash?: string;
  height?: number;
  blockHash?: string;
  finalized?: number;
  peers?: number;
  ageSeconds?: number;
  historyBase?: number;
};

const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const hash = (h: unknown): h is string => typeof h === "string" && /^0x[0-9a-f]{64}$/i.test(h);
const quantity = (n: unknown) => typeof n === "string" && /^0x[0-9a-f]+$/i.test(n) ? Number(n) : NaN;

/** Info: (20261220 - Luphia) c054 的 eth_syncing 固定回傳 false。另查節點的最終確認、區塊時間和實際連線，避免用尚未同步的狀態簽交易。 */
export async function inspectNode(request: typeof fetch = fetch): Promise<NodeStatus> {
  const unavailable = { source: "project", status: "unavailable" } as const;
  try {
    const init = { signal: AbortSignal.timeout(3500), cache: "no-store", redirect: "error" } as const;
    const [rpc, metrics] = await Promise.all([
      request(BORG_NODE.rpc, {
        ...init, method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
          { jsonrpc: "2.0", id: 2, method: "eth_getBlockByNumber", params: ["0x0", false] },
          { jsonrpc: "2.0", id: 3, method: "eth_getBlockByNumber", params: ["latest", false] },
        ]),
      }),
      request(BORG_NODE.metrics, init),
    ]);
    if (!rpc.ok || !metrics.ok) return unavailable;
    const [batch, m] = await Promise.all([rpc.json(), metrics.json()]);
    if (!Array.isArray(batch) || batch.length !== 3 || batch.some((item) => item?.error)) return unavailable;
    const result = (id: number) => batch.find((item) => item?.id === id)?.result;
    const chainId = quantity(result(1));
    const genesis = result(2);
    const head = result(3);
    const height = quantity(head?.number);
    const timestamp = quantity(head?.timestamp);
    if (!integer(chainId) || !integer(m?.chain_id) || !integer(m.head) || !integer(m.peers) || !integer(m.finalized) ||
        !integer(m.head_age_secs) || !integer(m.base) || m.base > m.head || !integer(height) || !integer(timestamp) || !hash(head?.hash) ||
        quantity(genesis?.number) !== 0 || !hash(genesis.hash)) return unavailable;
    const age = Math.floor(Date.now() / 1000) - timestamp;
    const ageSeconds = Math.max(age, m.head_age_secs);
    const data = {
      source: "project" as const, chainId, genesisHash: genesis.hash.toLowerCase(), height,
      historyBase: m.base, blockHash: head.hash.toLowerCase(), finalized: m.finalized, peers: m.peers, ageSeconds,
    };
    if (NETWORK.key !== (dedicated ? "cafeca-borg" : "borgchain") || NETWORK.chainId !== BORG_NODE.chainId || chainId !== BORG_NODE.chainId ||
        m.chain_id !== chainId || data.genesisHash !== BORG_NODE.genesis) return { ...data, status: "wrong-chain" };
    if (!m.peers) return { ...data, status: "disconnected" };
    if (height === 0 || age < -15 || ageSeconds > 60 || Math.abs(height - m.head) > 1 || m.finalized !== m.head)
      return { ...data, status: "syncing" };
    return { ...data, status: "ready" };
  } catch {
    // Info: (20261220 - Luphia) c054 匯入快照時尚未開啟 RPC，只有同步連線可供觀察。
    const proof = process.env.CAFECA_PEER_PROOF;
    if (proof && existsSync(proof + ".connected")) return { source: "project", status: "syncing" };
    return unavailable;
  }
}

// Info: (20261220 - Luphia) 同批查詢共用探測，快取短於一個 6 秒區塊。外部瀏覽器不能指定探測目標。
const cacheMs = dedicated ? 500 : 2500;
let cached: { at: number; value: Promise<NodeStatus> } | undefined;
export async function nodeStatus(): Promise<NodeStatus> {
  if (!projectNodeEnabled()) return { source: "external", status: "unmanaged" };
  if (!cached || Date.now() - cached.at > cacheMs) cached = { at: Date.now(), value: inspectNode() };
  return cached.value;
}

type WindowSample = {
  chainId?: number; genesisHash?: string;
  at: number; healthySince: number; height: number; hash: string; tip: number; ok: boolean; peers: number;
};

// Info: (20261225 - Luphia) 父程序獨立觀察五分鐘。應用重載不縮短恢復時間，父程序重啟會重新取樣。
function recentSample(): Partial<WindowSample> | undefined {
  const path = process.env.CAFECA_PEER_PROOF;
  if (!path) return;
  try { return JSON.parse(readFileSync(path + ".health", "utf8")); }
  catch { return; }
}

export function chainWindow(state: NodeStatus, sample = recentSample(), now = Date.now()) {
  const unconfirmed = { ready: false, seconds: 0, checkedAt: null };
  if (dedicated && (sample?.chainId !== PILOT_CHAIN || sample?.genesisHash !== BORG_NODE.genesis ||
      !hash(BORG_NODE.genesis))) return unconfirmed;
  if (state.source !== "project" || state.status !== "ready" || state.chainId !== BORG_NODE.chainId ||
      state.genesisHash !== BORG_NODE.genesis || state.historyBase !== 0 || !state.peers ||
      !integer(state.ageSeconds) || state.ageSeconds > 60 || !integer(state.height) || state.height !== state.finalized ||
      !hash(state.blockHash) || sample?.ok !== true || !integer(sample.at) || !integer(sample.healthySince) ||
      sample.at < sample.healthySince || sample.at > now || now - sample.at > 55_000 || !integer(sample.tip) ||
      !integer(sample.height) || !sample.height || !hash(sample.hash) || !integer(sample.peers) || !sample.peers ||
      sample.tip < sample.height || sample.tip - sample.height > 3 || sample.height > state.height ||
      state.height - sample.height > 16 || (sample.height === state.height && sample.hash !== state.blockHash)) return unconfirmed;
  const seconds = Math.floor((sample.at - sample.healthySince) / 1000);
  return { ready: seconds >= 300, seconds, checkedAt: sample.at };
}

export async function requireStableChain() {
  const state = await nodeStatus();
  if (state.source !== "project" || !chainWindow(state).ready)
    throw new Error("請等專案節點完整同步，且與同高已確認區塊連續相符五分鐘");
  return state;
}

export async function projectRpcFetch(_input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const state = await nodeStatus();
  if (state.status !== "ready") throw new Error(`BorgChain 節點尚未就緒（${state.status}）`);
  // Info: (20261220 - Luphia) c054 在缺少舊區塊時可能回傳空陣列。禁止將不完整的事件寫成已同步。
  if (typeof init?.body === "string") {
    const payload = JSON.parse(init.body);
    const calls = Array.isArray(payload) ? payload : [payload];
    for (const call of calls) {
      if (guarded() && /^eth_send/.test(call?.method)) {
        requireCondition(chainWindow(state).ready, "節點穩定性尚未確認，暫停送出交易", 503);
        const { requireLiveContracts } = await import("./activation/contracts");
        await requireLiveContracts(await (await import("./store")).committed(), false);
      }
      if (call?.method !== "eth_getLogs" || !state.historyBase) continue;
      const from = call.params?.[0]?.fromBlock;
      if (from === "earliest" || quantity(from) <= state.historyBase) {
        const message = `節點僅保留第 ${state.historyBase + 1} 塊起的事件，請先還原所需歷史資料`;
        return Response.json({ jsonrpc: "2.0", id: call.id ?? null, error: { code: -32001, message } });
      }
    }
  }
  return fetch(BORG_NODE.rpc, { ...init, cache: "no-store", redirect: "error" });
}

export function chainTransport(url: string, options: Pick<HttpTransportConfig, "timeout" | "retryCount">) {
  return projectNodeEnabled() || guarded() ? http(BORG_NODE.rpc, { ...options, fetchFn: projectRpcFetch }) : http(url, options);
}

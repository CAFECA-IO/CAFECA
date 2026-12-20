import "server-only";
import { chainTransport } from "@/server/borg-node";
import { createPublicClient, createWalletClient, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cafecaChain, DEPLOYMENT, EXPLORER, NETWORK } from "@/lib/config";
import { cafecaAnchorAbi } from "@/lib/contracts/abis";
import { checkGenesis } from "../chain-guard";
import { env } from "../env";
import type { AnchorSubmission, ChainAdapter } from "./chain-adapter";
import { seqTypeId } from "./header";

const TIMEOUT_MS = 15_000;

/** Info: (20261220 - Luphia) EVM 相容鏈（目前為 BorgChain 測試網 28222）上的 CafecaAnchor */
export class EvmAnchorAdapter implements ChainAdapter {
  readonly chainId = NETWORK.chainId;
  readonly name = NETWORK.name;
  private pub = createPublicClient({ chain: cafecaChain, transport: chainTransport(env.rpcUrl, { timeout: TIMEOUT_MS }) });

  txUrl(hash: Hex) {
    return `${EXPLORER}/tx/${hash}`;
  }

  configured() {
    return !!DEPLOYMENT.cafecaAnchor && !!(process.env.ANCHOR_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY);
  }

  async health() {
    try {
      const [id, block] = await Promise.all([this.pub.getChainId(), this.pub.getBlockNumber()]);
      if (id !== this.chainId) return { ok: false, error: `chainId ${id} 與設定 ${this.chainId} 不符` };
      // Info: (20261214 - Luphia) 鏈重置後 chainId 與合約地址都不變：以創世區塊確認還是部署時的那條鏈
      const g = await checkGenesis();
      if (!g.ok) return { ok: false, error: g.error };
      return { ok: true, block: Number(block) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
    }
  }

  async head(seqType: string) {
    const [seqId, headerHash] = await this.pub.readContract({
      address: DEPLOYMENT.cafecaAnchor!,
      abi: cafecaAnchorAbi,
      functionName: "heads",
      args: [seqTypeId(seqType)],
    });
    return { seqId: Number(seqId), headerHash };
  }

  contract() {
    return DEPLOYMENT.cafecaAnchor;
  }

  private wallet() {
    return createWalletClient({ account: privateKeyToAccount(env.anchorKey()), chain: cafecaChain, transport: chainTransport(env.rpcUrl, { timeout: TIMEOUT_MS }) });
  }

  async checkpoint(c: { seqType: string; seqId: number; headerHash: Hex; historyRoot: Hex; meta: Hex }) {
    const hash = await this.wallet().writeContract({
      address: DEPLOYMENT.cafecaAnchor!,
      abi: cafecaAnchorAbi,
      functionName: "checkpoint",
      args: [seqTypeId(c.seqType), BigInt(c.seqId), c.headerHash, c.historyRoot, c.meta],
    });
    const r = await this.pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status !== "success") throw new Error(`checkpoint 交易失敗 ${hash}`);
    return hash;
  }

  async submit(s: AnchorSubmission) {
    return this.wallet().writeContract({
      address: DEPLOYMENT.cafecaAnchor!,
      abi: cafecaAnchorAbi,
      functionName: "anchor",
      args: [seqTypeId(s.seqType), BigInt(s.seqId), s.root, s.prevHeaderHash, s.meta],
    });
  }

  async receipt(hash: Hex) {
    try {
      const r = await this.pub.getTransactionReceipt({ hash });
      return { status: r.status === "success" ? ("success" as const) : ("reverted" as const), block: Number(r.blockNumber) };
    } catch {
      return { status: "pending" as const };
    }
  }
}

let adapter: ChainAdapter | null = null;
export function activeAdapter(): ChainAdapter {
  return (adapter ??= new EvmAnchorAdapter());
}

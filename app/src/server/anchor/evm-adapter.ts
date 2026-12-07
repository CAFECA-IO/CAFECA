import "server-only";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cafecaChain, DEPLOYMENT, EXPLORER, NETWORK } from "@/lib/config";
import { cafecaAnchorAbi } from "@/lib/contracts/abis";
import { env } from "../env";
import type { AnchorSubmission, ChainAdapter } from "./chain-adapter";
import { seqTypeId } from "./header";

const TIMEOUT_MS = 15_000;

/** EVM 相容鏈（目前為 BorgChain 主網 28222）上的 CafecaAnchor */
export class EvmAnchorAdapter implements ChainAdapter {
  readonly chainId = NETWORK.chainId;
  readonly name = NETWORK.name;
  private pub = createPublicClient({ chain: cafecaChain, transport: http(env.rpcUrl, { timeout: TIMEOUT_MS }) });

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

  async submit(s: AnchorSubmission) {
    const wallet = createWalletClient({ account: privateKeyToAccount(env.anchorKey()), chain: cafecaChain, transport: http(env.rpcUrl, { timeout: TIMEOUT_MS }) });
    return wallet.writeContract({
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

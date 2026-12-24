import { concat, encodeAbiParameters, encodeFunctionData, formatEther, getAddress, isAddress, keccak256, numberToHex, parseEther, stringToHex, type Address, type Hex } from "viem";
import { cafecaBorgOwnerAbi } from "./contracts/abis";

const PROTOCOL_ABI = [
  { type: "function", name: "fund", stateMutability: "payable", inputs: [{ name: "drone", type: "address" }], outputs: [] },
  { type: "function", name: "transferFrom", stateMutability: "nonpayable", inputs: [{ name: "drone", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

export type ExecAction =
  | { kind: "fund"; drone: string; amount: string }
  | { kind: "reclaim"; drone: string; amount: string }
  | { kind: "add-passkey"; qx: string; qy: string; rpIdHash: string }
  | { kind: "remove-passkey"; keyId: string };

export type ExecutionScope = { chainId: number; owner: string; protocol: string };
export type OwnerTerms = { chainId: number; protocol: string; factory: string; keyId: Hex };
export function ownerFields(t: OwnerTerms) {
  return { chainId: String(t.chainId), protocol: getAddress(t.protocol), factory: getAddress(t.factory), keyId: t.keyId };
}

export function credentialFields(t: ExecutionScope, drone: string) {
  return { chainId: String(t.chainId), protocol: getAddress(t.protocol), owner: getAddress(t.owner), drone: getAddress(drone) };
}

// Info: (20261224 - Luphia) 配對雙方按同一規格核對網路、配對編號、代理與主人，不能只簽收自伺服器的摘要。
export function approveDigest(chainId: number, pair: string, drone: Address, owner: Address): Hex {
  return keccak256(concat([stringToHex("cafeca-borg-pair-approve"), numberToHex(chainId, { size: 32 }), keccak256(stringToHex(pair)), drone, owner]));
}
export type ExecutionResult = {
  chainId: number; tx: Hex; summary: string; status: "pending" | "confirmed" | "reverted" | "expired";
  block?: string; fee?: string;
};
export type PreparedExecution = ExecutionScope & {
  id: string; nonce: string; deadline: string; keyId: string; digest: Hex;
};

export function executeDigest(chainId: number, owner: Address, target: Address, value: bigint, data: Hex, nonce: bigint, deadline: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint64" }],
      ["cafeca-borg-owner-execute", BigInt(chainId), owner, target, value, keccak256(data), nonce, deadline],
    ),
  );
}

export function boltAmount(amount: string) {
  if (typeof amount !== "string" || !/^(0|[1-9]\d{0,58})(\.\d{1,18})?$/.test(amount)) throw new Error("請輸入有效的 BOLT 數量，最多 18 位小數");
  const value = parseEther(amount);
  if (value <= 0n || value >= 2n ** 256n) throw new Error("BOLT 數量超出可用範圍");
  return value;
}

export function executionCall(scope: ExecutionScope, action: ExecAction) {
  const owner = getAddress(scope.owner), protocol = getAddress(scope.protocol);
  let target: Address = owner;
  let value = 0n;
  let data: Hex;
  let summary: string;
  switch (action.kind) {
    case "fund":
    case "reclaim": {
      if (!isAddress(action.drone)) throw new Error("區塊鏈智能代理地址格式錯誤");
      const drone = getAddress(action.drone);
      const amount = boltAmount(action.amount);
      target = protocol;
      if (action.kind === "fund") {
        value = amount;
        data = encodeFunctionData({ abi: PROTOCOL_ABI, functionName: "fund", args: [drone] });
        summary = `撥 ${formatEther(amount)} BOLT 給區塊鏈智能代理 ${drone}`;
      } else {
        data = encodeFunctionData({ abi: PROTOCOL_ABI, functionName: "transferFrom", args: [drone, owner, amount] });
        summary = `從區塊鏈智能代理 ${drone} 收回 ${formatEther(amount)} BOLT 到主人合約`;
      }
      break;
    }
    case "add-passkey": {
      if (![action.qx, action.qy, action.rpIdHash].every(x => typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x))) throw new Error("裝置公鑰格式錯誤");
      data = encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "addPasskey", args: [action.qx as Hex, action.qy as Hex, action.rpIdHash as Hex] });
      summary = "讓另一台裝置的 Passkey 也能管理主人合約";
      break;
    }
    case "remove-passkey": {
      if (!/^0x[0-9a-fA-F]{64}$/.test(action.keyId)) throw new Error("keyId 格式錯誤");
      data = encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "removePasskey", args: [action.keyId as Hex] });
      summary = "讓這台裝置的 Passkey 不能再管理主人合約";
      break;
    }
    default:
      throw new Error("不支援的操作");
  }
  return { target, value, data, summary };
}

// Info: (20261224 - Luphia) 以使用者核對過的鏈、主人合約、指令和金額重建摘要。代送端提供的摘要只能用來比對。
export function checkPrepared(scope: ExecutionScope, action: ExecAction, p: PreparedExecution, now = Math.floor(Date.now() / 1000)) {
  if (scope.chainId !== p.chainId || getAddress(scope.owner) !== getAddress(p.owner) ||
    getAddress(scope.protocol) !== getAddress(p.protocol) || !/^\d{1,78}$/.test(p.nonce) || !/^\d{1,12}$/.test(p.deadline)
    || Number(p.deadline) <= now || Number(p.deadline) > now + 600) throw new Error("網路、合約或操作期限已改變");
  const { target, value, data, summary } = executionCall(scope, action);
  const digest = executeDigest(scope.chainId, getAddress(scope.owner), target, value, data, BigInt(p.nonce), BigInt(p.deadline));
  if (digest !== p.digest) throw new Error("操作與確認內容不符，已停止簽署");
  return { digest, summary };
}

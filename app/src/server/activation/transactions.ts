import "server-only";
import { decodeFunctionData, encodeFunctionData, keccak256, parseTransaction, recoverMessageAddress, recoverTransactionAddress,
  serializeTransaction, type Address, type Hex, type PublicClient } from "viem";
import { executeAbi, program, type Step } from "./program";
import { requireCondition } from "./trust";

export type Compiled = ReturnType<typeof program>;

export function remaining(built: Compiled, offset: number) {
  const steps = built.steps.slice(offset);
  return {
    count: steps.length, principal: steps.reduce((acc, s) => acc + s.value, 0n),
    maxFee: steps.reduce((acc, s) => acc + s.gas * BigInt(built.plan.maxFee), 0n),
  };
}

async function checkCall(built: Compiled, step: Step, data: Hex) {
  const c = step.council;
  if (!c) return requireCondition(data === step.data, "DATA_CHANGED");
  const { args: [to, value, call, sigs] } = decodeFunctionData({ abi: executeAbi, data });
  const r = built.plan.roles;
  requireCondition(to === c.target && value === c.value && call === c.call && sigs.length === r.threshold &&
    encodeFunctionData({ abi: executeAbi, functionName: "execute", args: [c.target, c.value, c.call, sigs] }) === data,
  "COUNCIL_CALL_CHANGED");
  let last = 0n;
  for (const signature of sigs) {
    requireCondition(/^0x[0-9a-f]{130}$/.test(signature), "SIGNATURE_FORMAT");
    const signer = await recoverMessageAddress({ message: { raw: c.digest }, signature });
    requireCondition(BigInt(signer) > last && r.members.some(a => a.toLowerCase() === signer.toLowerCase()), "COUNCIL_SIGNATURES_REQUIRED");
    last = BigInt(signer);
  }
}

// Info: (20261226 - Luphia) 隔離簽署前先核對多簽成員、順序、完整呼叫與交易欄位。這個函式不接受私鑰。
export async function unsignedBatch(built: Compiled, offset: number, chainId: number, signatures: Record<string, Hex[]>) {
  const steps = built.steps.slice(offset);
  requireCondition(Number.isSafeInteger(offset) && offset >= 0 && steps.length && signatures && typeof signatures === "object" &&
    !Array.isArray(signatures) && Object.keys(signatures).length === steps.filter(s => s.council).length, "COUNCIL_SIGNATURES_REQUIRED");
  return Promise.all(steps.map(async (step, i) => {
    const c = step.council;
    if (c) requireCondition(Array.isArray(signatures[c.digest]) && signatures[c.digest].length === built.plan.roles.threshold,
      "COUNCIL_SIGNATURES_REQUIRED");
    const data = c ? encodeFunctionData({ abi: executeAbi, functionName: "execute",
      args: [c.target, c.value, c.call, signatures[c.digest]] }) : step.data;
    const tx = { type: "eip1559" as const, chainId, nonce: step.nonce, to: step.to, value: step.value, gas: step.gas, data,
      maxFeePerGas: BigInt(built.plan.maxFee), maxPriorityFeePerGas: BigInt(built.plan.priority) };
    await verifyFields(built, offset + i, chainId, { ...tx, from: built.plan.roles.deployer });
    return tx;
  }));
}

type Fields = {
  from: Address; type?: string; chainId?: number; nonce?: number; to?: Address | null; data?: Hex;
  gas?: bigint; value?: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint; accessList?: readonly unknown[];
};
export async function verifyFields(built: Compiled, i: number, chainId: number, tx: Fields) {
  const step = built.steps[i], p = built.plan;
  requireCondition(step && tx.type === "eip1559" && tx.chainId === chainId && tx.nonce === step.nonce &&
    tx.from.toLowerCase() === p.roles.deployer.toLowerCase() && tx.to?.toLowerCase() === step.to?.toLowerCase() &&
    tx.gas === step.gas && (tx.value ?? 0n) === step.value && tx.maxFeePerGas === BigInt(p.maxFee) &&
    tx.maxPriorityFeePerGas === BigInt(p.priority) && !tx.accessList?.length, "TX_NOT_APPROVED");
  await checkCall(built, step, tx.data ?? "0x");
}

// Info: (20261225 - Luphia) 僅核對既簽 EIP-1559 封包。重編碼不符、不同目的、金額、合約、簽署者或額外欄位一律拒收。
export async function verifyRaw(built: Compiled, i: number, chainId: number, raw: Hex) {
  requireCondition(typeof raw === "string" && /^0x02(?:[0-9a-f]{2})+$/.test(raw) && raw.length < 120_000, "SIGNED_TX_REQUIRED");
  const serializedTransaction = raw as `0x02${string}`;
  const tx = parseTransaction(serializedTransaction);
  requireCondition(tx.r && tx.s && serializeTransaction(tx) === serializedTransaction, "NONCANONICAL_TX");
  const from = await recoverTransactionAddress({ serializedTransaction });
  await verifyFields(built, i, chainId, { ...tx, from });
  return keccak256(raw);
}

export async function finalizedStep(client: PublicClient, built: Compiled, i: number, hash: Hex, chainId: number, finalized: number) {
  return (await verifiedReceipt(client, built, i, hash, chainId, finalized)).height;
}

export async function verifiedReceipt(client: PublicClient, built: Compiled, i: number, hash: Hex, chainId: number, finalized: number) {
  const step = built.steps[i];
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  requireCondition(tx.hash === hash && tx.blockHash === block.hash && tx.blockNumber === receipt.blockNumber &&
    receipt.transactionHash === hash && receipt.status === "success" && receipt.blockNumber <= BigInt(finalized) &&
    receipt.blockHash === block.hash && receipt.contractAddress?.toLowerCase() === step.created?.toLowerCase() &&
    receipt.gasUsed <= step.gas && receipt.effectiveGasPrice <= BigInt(built.plan.maxFee), "RECEIPT_UNCONFIRMED", 409);
  await verifyFields(built, i, chainId, { ...tx, data: tx.input });
  if (step.created) {
    const code = await client.getCode({ address: step.created, blockNumber: receipt.blockNumber });
    requireCondition(code && code.length > 2 && code === await client.getCode({ address: step.created, blockNumber: BigInt(finalized) }),
      "DEPLOYMENT_MISSING", 409);
  }
  return { height: Number(receipt.blockNumber), fee: receipt.gasUsed * receipt.effectiveGasPrice };
}

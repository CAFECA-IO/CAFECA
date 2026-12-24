import "server-only";
import { getAddress, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { DEPLOYMENT, IdentityStatus, SignerClass } from "@/lib/config";
import { attestationRegistryAbi, identityRegistryAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { publicClient } from "../chain";
import { BORG_NODE, inspectNode, projectNodeEnabled } from "../borg-node";
import { desiredAttestations } from "../chain-reset";
import { env } from "../env";
import type { Store } from "../store";
import { check } from "./model";

export type StatusRow = readonly [
  subject: number, level: number, effective: number, status: number, expiry: number, issuedAt: number,
  jurisdiction: Hex, nonce: bigint, signer: Address, signerClass: number, root: Hex,
];
export type Evidence = { level: number; subjectType: number; claimsRoot: Hex };
export type Reissue = { account: Address; row: StatusRow };
const is = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function localHandoff() {
  const url = URL.parse(env.rpcUrl);
  return !projectNodeEnabled() && url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) &&
    !url.username && !url.password && process.env.CAFECA_MODE !== "production" && DEPLOYMENT.chainId === 31337;
}

// Info: (20261222 - Luphia) 不把個別身分的查核送往公開 RPC。只允許專案節點與獨立的本機演練網路。
async function confirmedHead() {
  if (localHandoff()) return publicClient.getBlock();
  check(projectNodeEnabled() && DEPLOYMENT.chainId === BORG_NODE.chainId && DEPLOYMENT.genesisHash === BORG_NODE.genesis,
    "PROJECT_NODE_REQUIRED");
  const node = await inspectNode();
  check(node.source === "project" && node.status === "ready" && node.height && node.height === node.finalized &&
    node.blockHash, "NODE_NOT_READY");
  const head = await publicClient.getBlock({ blockNumber: BigInt(node.height) });
  check(is(head.hash, node.blockHash), "CHAIN_CHANGED");
  return head;
}

// Info: (20261222 - Luphia) 只容許全新簽發者或已開始接續的正式金鑰，不能重啟曾退役或原型金鑰。
export function signerHistoryValid(events: number[], legacy: boolean[], cls: number, allowed: boolean) {
  return events.every((c) => c === SignerClass.PRODUCTION) && legacy.every(Boolean) &&
    (events.at(-1) ?? 0) === cls && (legacy.at(-1) ?? false) === allowed;
}

// Info: (20261222 - Luphia) 一般換鑰只接續同等正式資格。原型升級、重置鏈補證及個案重審要走各自的審核程序。
export function classifyHandoff(row: StatusRow, expected: Evidence | undefined, source: Address,
  target: Address, now: number, pending: boolean) {
  const [subject, level, effective, status, expiry, , , nonce, signer, cls, root] = row;
  if (status === IdentityStatus.NONE) return expected ? "CHAIN_RECORD_MISSING" : "empty";
  if (status === IdentityStatus.SUSPENDED || status === IdentityStatus.REVOKED || expiry <= now) return "inactive";
  if (status !== IdentityStatus.ACTIVE || !level || effective !== level || !nonce || root === zeroHash) return "INVALID_STATUS";
  if (pending) return "RECOVERY_PENDING";
  if (cls !== SignerClass.PRODUCTION) return "SIGNER_CLASS_MISMATCH";
  if (!expected || expected.level !== level || expected.subjectType !== subject ||
    !is(root, expected.claimsRoot)) return "EVIDENCE_MISMATCH";
  if (is(signer, target)) return "done";
  return is(signer, source) ? "reissue" : "UNEXPECTED_SIGNER";
}

// Info: (20261222 - Luphia) 保留原 bytes2 管轄地及原效期。鏈上即使在簽署後撤銷，也只能提交原序號的下一號。
export function reissueArgs({ account, row }: Reissue, latest: StatusRow, now: number) {
  check(row.every((v, i) => v === latest[i]) && row[3] === IdentityStatus.ACTIVE &&
    row[9] === SignerClass.PRODUCTION && row[2] > 0 && row[2] === row[1] && row[4] > now, "KYC_STATE_CHANGED");
  return [account, row[0], row[1], row[4], row[10], row[6], row[7] + 1n] as const;
}

export function readKycRow(registry: Address, account: Address, blockNumber?: bigint) {
  return publicClient.readContract({ address: registry, abi: identityRegistryAbi, functionName: "statusOf", args: [account], blockNumber });
}

export async function recoveryPending(account: Address, blockNumber?: bigint) {
  for (const address of [DEPLOYMENT.recovery, DEPLOYMENT.recovery2]) {
    if (address && await publicClient.readContract({
      address, abi: recoveryValidatorAbi, functionName: "isPending", args: [account], blockNumber,
    })) return true;
  }
  return false;
}

// Info: (20261222 - Luphia) 以核准證據與完整 Attested 事件的聯集盤點，缺任一側都要明列，不能把空結果當作通過。
export async function planHandoff(s: Store, source: Address, target: Address) {
  const registry = DEPLOYMENT.identityRegistry;
  check(registry && registry !== zeroAddress && source !== zeroAddress && target !== zeroAddress && !is(source, target), "INVALID_SIGNER");
  const head = await confirmedHead();
  const genesis = await publicClient.getBlock({ blockNumber: 0n });
  check(DEPLOYMENT.genesisHash && is(DEPLOYMENT.genesisHash, genesis.hash) &&
    await publicClient.getChainId() === DEPLOYMENT.chainId, "CHAIN_CHANGED");
  check(Math.abs(Math.floor(Date.now() / 1000) - Number(head.timestamp)) <= 60, "STALE_CHAIN");
  const now = Math.max(Math.floor(Date.now() / 1000), Number(head.timestamp));
  const known = new Map<string, Evidence>();
  const blocked: Record<string, number> = {};
  const block = (code: string) => { blocked[code] = (blocked[code] ?? 0) + 1; };
  const desired = desiredAttestations(s, { allowPrototype: false, now: now * 1000 });
  for (const e of desired.items) {
    const id = e.account.toLowerCase();
    if (known.has(id)) block("DUPLICATE_SUBJECT");
    known.set(id, e);
  }
  const people = new Map(Object.entries(s.kyc).map(([addr, rec]) => [getAddress(addr).toLowerCase(), rec]));
  if (people.size !== Object.keys(s.kyc).length) block("DUPLICATE_SUBJECT");
  const accounts = new Set([...known.keys(), ...people.keys(), ...Object.keys(s.entities ?? {}).map((id) => getAddress(id).toLowerCase())]);
  const seen = new Set<string>();
  const events: number[] = [];
  const legacy: boolean[] = [];
  for (let fromBlock = 0n; fromBlock <= head.number; fromBlock += 1000n) {
    const range = { fromBlock, toBlock: fromBlock + 999n < head.number ? fromBlock + 999n : head.number, strict: true } as const;
    const [logs, permissions, old] = await Promise.all([
      publicClient.getContractEvents({ address: registry, abi: identityRegistryAbi, eventName: "Attested", ...range }),
      publicClient.getContractEvents({ address: registry, abi: identityRegistryAbi, eventName: "SignerSet", ...range }),
      publicClient.getContractEvents({ address: DEPLOYMENT.attestation, abi: attestationRegistryAbi, eventName: "KycSignerSet", ...range }),
    ]);
    for (const e of permissions) if (is(e.args.signer, target)) events.push(e.args.signerClass);
    for (const e of old) if (is(e.args.signer, target)) legacy.push(e.args.allowed);
    for (const e of logs) {
      const id = e.args.account.toLowerCase();
      seen.add(id);
      accounts.add(id);
    }
  }
  const [cls, allowed] = await Promise.all([
    publicClient.readContract({ address: registry, abi: identityRegistryAbi, functionName: "signerClass", args: [target], blockNumber: head.number }),
    publicClient.readContract({ address: DEPLOYMENT.attestation, abi: attestationRegistryAbi, functionName: "isKycSigner",
      args: [target], blockNumber: head.number }),
  ]);
  if (!signerHistoryValid(events, legacy, cls, allowed)) block("INVALID_SIGNER_HISTORY");
  const todo: Reissue[] = [];
  const done: Reissue[] = [];
  let inactive = 0;
  for (const id of accounts) {
    const account = getAddress(id);
    const row = await readKycRow(registry, account, head.number);
    if (seen.has(id) !== (row[3] !== IdentityStatus.NONE)) block("EVENT_GAP");
    const person = people.get(id);
    if (row[3] === IdentityStatus.NONE && !known.has(id) && (person?.level || s.entities?.[id]?.verified)) block("MISSING_EVIDENCE");
    if (person && row[3] === IdentityStatus.ACTIVE && row[4] > now) {
      const approved = (person.cases ?? []).filter((c) => c.status === "approved")
        .sort((a, b) => (b.processedAt ?? b.createdAt) - (a.processedAt ?? a.createdAt))[0];
      if (!approved || (approved.decidedBy !== "auto" && approved.decidedBy !== "reviewer") ||
        (approved.account && !is(approved.account, account)) || approved.result?.error) block("MISSING_EVIDENCE");
    }
    const result = classifyHandoff(row, known.get(id), source, target, now, await recoveryPending(account, head.number));
    if (result === "reissue") todo.push({ account, row });
    else if (result === "done") done.push({ account, row });
    else if (result === "inactive") inactive++;
    else if (result !== "empty") block(result);
  }
  if (!todo.length && !done.length) block("NO_ACTIVE_ATTESTATIONS");
  check((await publicClient.getBlock({ blockNumber: head.number })).hash === head.hash, "CHAIN_CHANGED");
  return { todo, done, summary: { block: Number(head.number), events: seen.size, reissue: todo.length, done: done.length, inactive, blocked } };
}

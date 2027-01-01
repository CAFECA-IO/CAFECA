import "server-only";
import { requireMemberLevel } from "./qualification";
import { concatHex, decodeFunctionData, encodeFunctionData, getAddress, hexToBytes, isAddress, isAddressEqual, keccak256,
  numberToHex, parseAbi, recoverAddress, sliceHex, stringToHex, type Address, type Hex } from "viem";
import { protocol } from "../activation/program";
import { projectReader } from "../activation/contract-chain";
import { requireCondition as check } from "../activation/trust";
import { BORG_NODE, requireStableChain } from "../borg-node";
import { read, update, type Store } from "../store";
import { grantPin, requirePermit } from "./authority";
import { shaParts } from "./drone-auth";
import { credentialDigest } from "./issuer";
import { availableNonce, signed1559 } from "./ledger";
import { kycOf } from "./owner";
import { checkIssuer } from "./provision";

export const registrationViewAbi = parseAbi([
  "function accountOf(address account) view returns (uint8,uint8,uint64,address,address,uint64,uint256,uint256,bytes32,uint64)",
  "function isIssuer(address issuer) view returns (bool)",
  "function ownerStatus(uint64 id) view returns (uint8,uint64,uint64)",
]);

// Info: (20270102 - Luphia) 限登記所需的區塊標頭、原收據、序號與協定查詢。禁止自訂呼叫目的地、狀態覆寫及整批 RPC。
export function registrationRead(method: string, params: unknown[], s: Store) {
  const [a, b] = params;
  switch (method) {
    case "eth_chainId":
    case "eth_blockNumber":
      return params.length === 0;
    case "eth_getBlockByNumber":
      return params.length === 2 && b === false && typeof a === "string" && /^0x(0|[1-9a-f][0-9a-f]{0,12})$/.test(a);
    case "eth_getTransactionReceipt":
      return params.length === 1 && typeof a === "string" && /^0x[0-9a-f]{64}$/.test(a) &&
        Object.values(s.borgDrones ?? {}).some(d => d.registrationTx === a);
    case "eth_getTransactionCount":
      return params.length === 2 && b === "pending" && typeof a === "string" && isAddress(a) &&
        s.borgDrones?.[a.toLowerCase()]?.status === "issued";
    case "eth_call": {
      if (params.length !== 2 || b !== "latest" || !a || typeof a !== "object" || Array.isArray(a) ||
          Object.keys(a).length !== 2 || !("to" in a) || a.to !== protocol || !("data" in a) ||
          typeof a.data !== "string" || !/^0x[0-9a-f]{72}$/.test(a.data)) return false;
      const abi = registrationViewAbi;
      try {
        const call = decodeFunctionData({ abi, data: a.data as Hex });
        return encodeFunctionData({ abi, ...call }) === a.data;
      } catch { return false; }
    }
    default: return false;
  }
}

export const registrationAbi = parseAbi([
  "function register(address owner,bytes32 nullifier,bytes credential,bytes nodeId)",
  "function claimOwner(address owner,bytes32 nullifier,uint64 expires,bytes signature)",
]);

// Info: (20270102 - Luphia) 支援 droned 與 RpcChain 的兩種登記識別碼，只接受標準 ABI 及與該代理相符的固定尾碼。
function canonicalCall(data: Hex, sender: Address) {
  const parsed = decodeFunctionData({ abi: registrationAbi, data });
  const [owner, nullifier, third, fourth] = parsed.args;
  const registration = parsed.functionName === "register";
  const me = sender.toLowerCase();
  check(!registration || fourth === "0x" || fourth === stringToHex(me), "BORG_NODE_ID_INVALID");
  const credential = typeof third === "bigint" ? concatHex([fourth, numberToHex(third, { size: 8 })]) : third;
  check(credential.length === 148, "BORG_CREDENTIAL_INVALID", 403);
  const call = encodeFunctionData({ abi: registrationAbi, ...parsed });
  const prefix = Buffer.from(parsed.functionName);
  const ids = [shaParts([prefix, Buffer.from(me), Buffer.from(credential)])];
  if (registration) ids.push(shaParts([prefix, Buffer.from(hexToBytes(sender)), Buffer.from(hexToBytes(credential))]));
  check(data === call || ids.some(id => data === call + Buffer.from("BORGIDEM").toString("hex") + id.toString("hex")),
    "BORG_CALL_NONCANONICAL", 403);
  return { credential, owner, nullifier, expires: BigInt(sliceHex(credential, 65)) };
}

export async function registrationEnvelope(raw: Hex, chainId: number, issuer: Address, height: number) {
  const tx = await signed1559(raw, chainId);
  check(isAddressEqual(tx.to, protocol) && tx.gas <= 1_000_000n && tx.maxFeePerGas === 0n &&
    tx.maxPriorityFeePerGas === 0n, "BORG_REGISTRATION_ONLY", 403);
  const call = canonicalCall(tx.data, tx.from);
  check(BigInt(height) < call.expires && call.expires <= BigInt(Number.MAX_SAFE_INTEGER) &&
    await recoverAddress({ hash: credentialDigest(chainId, tx.from, call.owner, call.nullifier, call.expires),
      signature: sliceHex(call.credential, 0, 65) }) === issuer, "BORG_CREDENTIAL_INVALID", 403);
  return { ...tx, ...call };
}

type Registration = Awaited<ReturnType<typeof registrationEnvelope>>;

export function approvedDrone(s: Store, job: Registration, factory: Address, chainId: number) {
  const d = s.borgDrones?.[job.from.toLowerCase()];
  const owner = d && s.borgOwners?.[d.account];
  check(s.borgSettings?.enabled && d && !s.identities?.[d.account]?.closedAt &&
    d.status !== "unlinked" && d.drone === job.from.toLowerCase() &&
    owner?.deployedAt && owner.chainId === chainId && owner.account.toLowerCase() === d.account &&
    getAddress(owner.factory) === factory && getAddress(owner.owner) === job.owner && getAddress(d.owner) === job.owner &&
    d.nullifier === job.nullifier && d.credentialHash === keccak256(job.credential) &&
    d.expiresBlock === Number(job.expires) && (!d.registrationTx || d.registrationTx === job.hash),
  "BORG_REGISTRATION_NOT_APPROVED", 403);
  const status = kycOf(s, d.account);
  check(status.l2 && status.idHash, "BORG_IDENTITY_REQUIRED", 403);
  return d;
}

export async function registerAgent(raw: Hex) {
  const s = await read();
  const p = requirePermit(s, "agents");
  const { chainId, factory } = p.binding;
  const state = await requireStableChain();
  check(state.height && state.genesisHash === p.binding.genesis, "BORG_CHAIN_CHANGED", 503);
  const job = await registrationEnvelope(raw, chainId, p.issuer!, state.height);
  const drone = approvedDrone(s, job, factory, chainId);
  await requireMemberLevel(s, drone.account);
  const client = projectReader();
  if (drone.registrationTx) {
    check((await client.getTransaction({ hash: job.hash })).hash === job.hash, "BORG_REGISTRATION_PENDING", 409);
    return job.hash;
  }
  const height = BigInt(state.height);
  await checkIssuer(client, p, height);
  check(await availableNonce(client, job.from, height) === job.nonce, "BORG_NONCE_CHANGED", 409);
  await client.call({ account: job.from, to: protocol, data: job.data, gas: job.gas });
  function recheck(current: Store) {
    requirePermit(current, "agents");
    check(grantPin(current) === grantPin(s), "BORG_PERMIT_CHANGED", 409);
    return approvedDrone(current, job, factory, chainId);
  }
  await update(current => {
    const d = recheck(current);
    check(!d.registrationTx && d.status === "issued", "BORG_REGISTRATION_PENDING", 409);
    d.registrationTx = job.hash;
  });
  // Info: (20270102 - Luphia) 沒有轉帳、代付或付費重試。雜湊先落盤，回覆中斷時只能依原雜湊查詢。
  await update(async current => {
    const state = await requireStableChain();
    check(recheck(current).registrationTx === job.hash && state.height && BigInt(state.height) < job.expires &&
      state.genesisHash === p.binding.genesis, "BORG_REGISTRATION_PENDING", 409);
    await requireMemberLevel(current, drone.account);
    const res = await fetch(BORG_NODE.rpc, { method: "POST", headers: { "content-type": "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] }) });
    const result = await res.json();
    check(res.ok && result.id === 1 && !result.error && result.result === job.hash, "BORG_REGISTRATION_PENDING", 409);
  });
  return job.hash;
}

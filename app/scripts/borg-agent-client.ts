import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { decodeFunctionResult, encodeFunctionData, getAddress, isAddress, keccak256, numberToHex,
  recoverAddress, sliceHex, stringToHex, zeroAddress, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { PILOT_CHAIN } from "../src/lib/config";
import { protocol } from "../src/server/activation/program";
import { droneMessage } from "../src/server/borg/drone-auth";
import { credentialDigest } from "../src/server/borg/issuer";
import { registrationAbi, registrationViewAbi as view } from "../src/server/borg/registration";

export type Credential = { credential: Hex; nullifier: Hex; owner: Address };
export type Pair = { pair: string; expires_at: number };
type Result = { status: "expired" | "declined" | "pending" } | Credential & { status: "approved"; chain_id: number };
export type AgentSite = { origin: string; genesis: Hex };
type Transport = (url: string, body: string) => Promise<unknown>;

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

export function agentSite(origin: string, genesis: string): AgentSite {
  const parsed = new URL(origin);
  check(parsed.protocol === "https:" && parsed.origin === origin && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(parsed.hostname)
    && !parsed.port && !parsed.password && !parsed.username && /^0x[0-9a-f]{64}$/.test(genesis) && BigInt(genesis) > 0n,
  "BORG_SITE_INVALID");
  return { origin, genesis: genesis as Hex };
}

async function request(url: string, body: string) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body,
    credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
  check(res.ok && res.headers.get("content-type")?.includes("application/json"), "BORG_SERVICE_UNAVAILABLE");
  return res.json();
}

// Info: (20270102 - Luphia) 試辦鏈專用。只簽自己登記主人及代理訊息，沒有通用交易介面、備援公網或自動重送。
export class PilotAgent {
  readonly site: AgentSite;
  constructor(site: AgentSite, private readonly account: PrivateKeyAccount, private readonly send: Transport = request) {
    this.site = agentSite(site.origin, site.genesis);
  }

  get address() { return this.account.address; }

  private async call<T>(channel: "drone" | "registration", method: string, params: unknown): Promise<T> {
    const id = randomBytes(8).toString("hex");
    const ts = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString("hex");
    const auth = channel === "drone" ? { addr: this.address, ts, nonce,
      sig: await this.account.sign({ hash: droneMessage(method, params, ts, nonce) }) } : undefined;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params, auth });
    const data = await this.send(this.site.origin + "/api/borg/" + channel, body) as {
      jsonrpc: string; id: string; result: T; error?: { code: number };
    };
    check(data?.jsonrpc === "2.0" && data.id === id, "BORG_REPLY_INVALID");
    check(!data.error && Object.hasOwn(data, "result"), data.error?.code === -32010 ? "BORG_CHECK_RECEIPT" : "BORG_REQUEST_DENIED");
    return data.result;
  }

  private async read(data: Hex) {
    return this.call<Hex>("registration", "eth_call", [{ to: protocol, data }, "latest"]);
  }

  async checkChain() {
    const chain = await this.call<Hex>("registration", "eth_chainId", []);
    const genesis = await this.call<{ hash: Hex }>("registration", "eth_getBlockByNumber", ["0x0", false]);
    check(BigInt(chain) === BigInt(PILOT_CHAIN) && genesis?.hash === this.site.genesis, "BORG_CHAIN_CHANGED");
  }

  async status() {
    await this.checkChain();
    const data = await this.read(encodeFunctionData({ abi: view, functionName: "accountOf", args: [this.address] }));
    const [kind, status, ownerId, owner] = decodeFunctionResult({ abi: view, functionName: "accountOf", data });
    let active = false;
    if (ownerId && owner !== zeroAddress) {
      const info = await this.read(encodeFunctionData({ abi: view, functionName: "ownerStatus", args: [ownerId] }));
      const [state] = decodeFunctionResult({ abi: view, functionName: "ownerStatus", data: info });
      active = kind === 1 && (status === 1 || status === 2) && state === 1;
    }
    return { address: this.address, kind, status, owner, active };
  }

  async open(owner: Address, label = "CAFECA BORG") {
    check(isAddress(owner) && owner !== zeroAddress, "BORG_OWNER_INVALID");
    const now = await this.status();
    check(now.owner === zeroAddress && [0, 1].includes(now.kind), "BORG_ALREADY_LINKED");
    const pair = await this.call<Pair>("drone", "cafeca_pair_open", { owner: getAddress(owner), chain_id: PILOT_CHAIN, label });
    check(typeof pair?.pair === "string" && !!pair.pair && Number.isSafeInteger(pair.expires_at), "BORG_REPLY_INVALID");
    return pair;
  }

  async wait(pair: Pair, owner: Address, wait = 10) {
    const until = Math.min(Date.now() + 15 * 60_000, pair.expires_at * 1000);
    while (Date.now() < until) {
      const r = await this.call<Result>("drone", "cafeca_pair_wait", { pair: pair.pair, wait });
      if (r.status === "approved") {
        check(r.chain_id === PILOT_CHAIN && getAddress(r.owner) === getAddress(owner), "BORG_OWNER_MISMATCH");
        return r;
      }
      check(r.status === "pending", "BORG_PAIR_CLOSED");
      await delay(1000);
    }
    throw new Error("BORG_PAIR_EXPIRED");
  }

  async cancel(pair: Pair) {
    return this.call("drone", "cafeca_pair_cancel", { pair: pair.pair });
  }

  async register(owner: Address, c: Credential, record: (hash: Hex) => void) {
    check(isAddress(owner) && owner !== zeroAddress && getAddress(owner) === getAddress(c.owner) &&
      /^0x[0-9a-f]{64}$/.test(c.nullifier) && /^0x[0-9a-f]{146}$/.test(c.credential), "BORG_CREDENTIAL_INVALID");
    const { kind, owner: current } = await this.status();
    check(current === zeroAddress && (kind === 0 || kind === 1), "BORG_ALREADY_LINKED");
    const expires = BigInt(sliceHex(c.credential, 65)), signature = sliceHex(c.credential, 0, 65);
    const issuer = await recoverAddress({ hash: credentialDigest(PILOT_CHAIN, this.address, owner, c.nullifier, expires), signature });
    const result = await this.read(encodeFunctionData({ abi: view, functionName: "isIssuer", args: [issuer] }));
    check(decodeFunctionResult({ abi: view, functionName: "isIssuer", data: result }), "BORG_ISSUER_UNKNOWN");
    const height = BigInt(await this.call<Hex>("registration", "eth_blockNumber", []));
    check(expires > height + 1n && expires <= height + 14_400n, "BORG_CREDENTIAL_EXPIRED");
    const data = kind === 0 ? encodeFunctionData({ abi: registrationAbi, functionName: "register",
      args: [owner, c.nullifier, c.credential, stringToHex(this.address.toLowerCase())] }) :
      encodeFunctionData({ abi: registrationAbi, functionName: "claimOwner", args: [owner, c.nullifier, expires, signature] });
    const nonce = Number(BigInt(await this.call<Hex>("registration", "eth_getTransactionCount", [this.address, "pending"])));
    check(Number.isSafeInteger(nonce) && nonce >= 0, "BORG_NONCE_INVALID");
    const raw = await this.account.signTransaction({ type: "eip1559", chainId: PILOT_CHAIN, to: protocol, nonce, value: 0n,
      data, gas: 800_000n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n });
    const hash = keccak256(raw);
    record(hash);
    check(await this.call<Hex>("registration", "eth_sendRawTransaction", [raw]) === hash, "BORG_CHECK_RECEIPT");
    const linked = await this.receipt(hash, owner);
    // Info: (20270102 - Luphia) 鏈上登記與首次通訊分開核對。只打招呼，不把會員尚未閱讀的訊息標為已送達。
    const connected = await this.inbox(Number.MAX_SAFE_INTEGER).then(
      result => result.next === Number.MAX_SAFE_INTEGER && result.messages.length === 0,
      () => false,
    );
    return { ...linked, connected };
  }

  async receipt(hash: Hex, owner: Address) {
    check(/^0x[0-9a-f]{64}$/.test(hash), "BORG_HASH_INVALID");
    await this.checkChain();
    for (let i = 0; i < 45; i++) {
      const r = await this.call<null | { transactionHash: Hex; from: Address; to: Address; status: Hex;
        blockNumber: Hex; blockHash: Hex; effectiveGasPrice: Hex }>("registration", "eth_getTransactionReceipt", [hash]);
      if (!r) { await delay(2000); continue; }
      check(r.transactionHash === hash && getAddress(r.from) === this.address && r.to.toLowerCase() === protocol &&
        BigInt(r.status) === 1n && BigInt(r.effectiveGasPrice) === 0n, "BORG_RECEIPT_INVALID");
      const block = await this.call<{ hash: Hex }>("registration", "eth_getBlockByNumber", [numberToHex(BigInt(r.blockNumber)), false]);
      const now = await this.status();
      check(block.hash === r.blockHash && now.owner === getAddress(owner) && now.active, "BORG_LINK_UNVERIFIED");
      return { ...now, hash, block: Number(BigInt(r.blockNumber)) };
    }
    throw new Error("BORG_CHECK_RECEIPT");
  }

  async inbox(since = 0) {
    check(Number.isSafeInteger(since) && since >= 0, "BORG_CURSOR_INVALID");
    await this.checkChain();
    return this.call<{ messages: { id: string; text: string; seq: number }[]; next: number }>(
      "drone", "cafeca_inbox", { since, limit: 50, wait: 0 });
  }

  async reply(text: string, replyTo?: string) {
    check(!!text.trim() && [...text].length <= 2000, "BORG_TEXT_INVALID");
    await this.checkChain();
    return this.call<{ id: string; seq: number }>("drone", "cafeca_reply",
      { text, kind: replyTo ? "reply" : "alert", ...(replyTo && { reply_to: replyTo }) });
  }
}

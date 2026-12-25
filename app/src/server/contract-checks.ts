import "server-only";
import { chainTransport, nodeStatus } from "@/server/borg-node";
import { createPublicClient, keccak256, parseAbiItem, type Address, type Hex } from "viem";
import { cafecaChain, NETWORK, type Deployment } from "@/lib/config";
import { contractKeys, managedRegistry, type ContractKey } from "@/lib/deployment";
import { env } from "./env";
import { HttpError } from "./session";

// Info: (20261220 - Luphia) 與 scripts/deploy.ts 的建構子對照。檢查同一高度的程式碼及不可變的合約關聯。
type Link = [ContractKey, string, ContractKey];
function links(d: Deployment): Link[] {
  return [
    ...(d.deployed && d.identityRegistry ? [
      ["attestation", "identityRegistry", "identityRegistry"], ["identityRegistry", "governance", "attestation"],
    ] as Link[] : []),
    ["accountImpl", "entryPoint", "entryPoint"],
    ["factory", "accountImpl", "accountImpl"], ["factory", "keyring", "keyring"], ["factory", "recovery", "recovery"],
    ["keyring", "recovery", "recovery"], ["keyring", "deviceDirectory", "deviceDirectory"],
    ["keyring", "channelManager", "channelManager"], ["keyring", "channelControl", "channelValidator"],
    ["keyring", "cardIssuerRegistry", "attestation"], ["recovery", "keyring", "keyring"], ["recovery", "authority", "attestation"],
    ["channelManager", "channelValidator", "channelValidator"], ["channelManager", "accountImpl", "accountImpl"],
    ["paymaster", "entryPoint", "entryPoint"], ["paymaster", "channels", "channelManager"],
    ["paymaster", "attestation", d.identityRegistry ? "identityRegistry" : "attestation"],
    ["memberValidator", "registry", "identityRegistry"], ["entityFactory", "memberValidator", "memberValidator"],
    ["entityFactory", "accountImpl", "accountImpl"], ["sharedAccountFactory", "implementation", "sharedAccountImpl"],
    ["factory3", "accountImpl", "accountImpl"], ["factory3", "keyring", "keyring2"], ["factory3", "recovery", "recovery2"],
    ["keyring2", "legacyKeyring", "keyring"], ["keyring2", "hasher", "erc7739Hasher"],
    ["keyring2", "cardIssuerRegistry", "attestation"], ["recovery2", "authority", "attestation"],
    ["keyring2", "deviceDirectory", "deviceDirectory"], ["keyring2", "channelManager", "channelManager"],
    ["keyring2", "channelControl", "channelValidator"],
    ["keyring2", "recovery", "recovery2"], ["recovery2", "keyring", "keyring2"],
  ];
}

export interface ContractReader {
  network(): Promise<{ chainId: number; genesis: Hex; head: bigint; historyBase?: number }>;
  code(address: Address, block: bigint): Promise<Hex | undefined>;
  read(address: Address, getter: string, block: bigint): Promise<Address>;
}

function rpcReader(): ContractReader {
  // Info: (20261220 - Luphia) 僅採用伺服器已設定的 RPC，不接受使用者指定網址，也不需要簽署金鑰。
  const client = createPublicClient({ chain: cafecaChain, transport: chainTransport(env.rpcUrl, { timeout: 8000, retryCount: 0 }) });
  return {
    async network() {
      const [chainId, block, head] = await Promise.all([client.getChainId(), client.getBlock({ blockNumber: 0n }), client.getBlockNumber({ cacheTime: 0 })]);
      const status = await nodeStatus();
      return { chainId, genesis: block.hash, head, historyBase: status.source === "project" ? status.historyBase : undefined };
    },
    code: (address, blockNumber) => client.getCode({ address, blockNumber }),
    read: (address, functionName, blockNumber) => client.readContract({
      address, blockNumber, functionName, abi: [parseAbiItem(`function ${functionName}() view returns (address)`)],
    }) as Promise<Address>,
  };
}

export async function checkContracts(input: Deployment, reader = rpcReader()) {
  if (input.deployed && (input.identityRegistry || process.env.CAFECA_FEDERATION === "private") && !managedRegistry(input))
    throw new HttpError(422, "請使用同一套 RotatingAttestationRegistry 與 IdentityRegistry 地址，禁止混用舊合約");
  const { chainId, genesis, head, historyBase } = await reader.network().catch(() => {
    throw new HttpError(502, "無法讀取鏈 ID、創世區塊或最新高度，請檢查伺服器 RPC 設定");
  });
  if (chainId !== NETWORK.chainId || chainId !== input.chainId) throw new HttpError(422, `RPC 連到鏈 ${chainId}，預期為 ${NETWORK.chainId}`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(genesis) || head < 0n) throw new HttpError(502, "RPC 回傳無效的創世區塊或高度");
  if (input.genesisHash && input.genesisHash !== genesis.toLowerCase())
    throw new HttpError(422, "genesisHash 與目前的鏈不符，請確認是否重置過並匯入正確的部署檔");
  if (BigInt(input.startBlock ?? 0) > head) throw new HttpError(422, `startBlock 超過目前鏈上高度 ${head}`);
  if (input.deployed && historyBase && input.startBlock <= historyBase)
    throw new HttpError(422, `此節點只保留第 ${historyBase + 1} 塊起的事件。請先還原涵蓋部署起始區塊的歷史資料`);
  const deployment = { ...input, genesisHash: genesis.toLowerCase() as Hex };
  const keys = contractKeys.filter((k) => deployment[k]);
  const codes = await Promise.all(keys.map(async (key) => {
    const code = await reader.code(deployment[key]!, head).catch(() => { throw new HttpError(502, `無法讀取 ${key} 的合約程式碼，請檢查 RPC`); });
    if (!code || !/^0x(?:[0-9a-fA-F]{2})+$/.test(code)) throw new HttpError(422, `${key} 在區塊 ${head} 沒有合約程式碼`);
    return keccak256(code);
  }));
  const checks = links(deployment).filter(([key]) => deployment[key]);
  await Promise.all(checks.map(async ([key, getter, target]) => {
    const address = await reader.read(deployment[key]!, getter, head).catch(() => {
      throw new HttpError(422, `無法驗證 ${key}.${getter}()，請檢查合約版本、地址及 RPC`);
    });
    if (address.toLowerCase() !== deployment[target]?.toLowerCase()) throw new HttpError(422, `${key}.${getter}() 與 ${target} 不符，請確認來自同一套部署`);
  }));
  return { deployment, block: head.toString(), codes, links: checks.length };
}

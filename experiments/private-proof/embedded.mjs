import assert from "node:assert/strict";
import { ContractDecoder, EdrContext, L1_CHAIN_TYPE, MineOrdering, l1GenesisState, l1HardforkFromString, l1ProviderFactory } from "@nomicfoundation/edr";
import { custom, hexToBytes, keccak256, toHex } from "viem";
import { privateKeyToAddress } from "viem/accounts";

// Info: (20261222 - Luphia) EDR 只在記憶體執行，沒有 RPC 監聽、分叉來源或主機金鑰。此測試帳戶只用於合成鏈。
const signer = keccak256(toHex("CAFECA/isolated-EVM/test-only"));
const ctx = new EdrContext();
const ready = ctx.registerProviderFactory(L1_CHAIN_TYPE, l1ProviderFactory());

export async function embedded(start) {
  await ready;
  const provider = await ctx.createProvider(L1_CHAIN_TYPE, {
    allowBlocksWithSameTimestamp: false, allowUnlimitedContractSize: false, bailOnCallFailure: true, bailOnTransactionFailure: true,
    chainId: 31337n, networkId: 31337n, coinbase: new Uint8Array(20), minGasPrice: 0n, hardfork: "prague",
    genesisState: [...l1GenesisState(l1HardforkFromString("prague")), { address: hexToBytes(privateKeyToAddress(signer)), balance: 10n ** 24n }],
    network: { genesisBlockGasLimit: 30_000_000n, genesisBlockTime: BigInt(start) },
    mining: { autoMine: true, memPool: { order: MineOrdering.Fifo } }, observability: {}, ownedAccounts: [signer], precompileOverrides: [],
  }, { enable: false, decodeConsoleLogInputsCallback: () => [], printLineCallback: () => {} },
  { subscriptionCallback: () => {} }, ContractDecoder.withContracts({ ignoreContracts: true }));
  let id = 0;
  const raw = async (body) => {
    const { data } = await provider.handleRequest(body);
    return typeof data === "string" ? JSON.parse(data) : data;
  };
  const url = "http://127.0.0.1:1";
  return {
    url,
    transport: custom({
      async request({ method, params }) {
        const res = await raw(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: params ?? [] }));
        if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
        return res.result;
      },
    }, { retryCount: 0 }),
    async fetch(input, opts) {
      assert.equal(new URL(input.toString()).href, url + "/");
      assert.equal(opts.method, "POST");
      const request = JSON.parse(opts.body);
      assert(!Array.isArray(request));
      return Response.json(await raw(JSON.stringify({ params: [], ...request })));
    },
  };
}

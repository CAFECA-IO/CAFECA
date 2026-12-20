/**
 * Info: (20261220 - Luphia)
 * 部署 Borg 主人合約工廠（ADR-15）：npm run borg:factory
 * 以 BORG_RELAYER_KEY 送出，連到 BORG_RPC_URL（預設 https://borg-rpc.caloud.tw），Borg 協定為 BORG_PROTOCOL（預設 0x…b046）。
 * 完成後在 /admin/borg 匯入地址。工廠沒有擁有者，任何人都只能部署「由某把 Passkey 控制」的主人合約。
 */
import { readFileSync } from "fs";
import { createPublicClient, createWalletClient, defineChain, encodeAbiParameters, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const rpc = process.env.BORG_RPC_URL || "https://borg-rpc.caloud.tw";
const protocol = (process.env.BORG_PROTOCOL || "0x000000000000000000000000000000000000b046") as Hex;
const pk = process.env.BORG_RELAYER_KEY as Hex | undefined;
if (!pk) throw new Error("缺少 BORG_RELAYER_KEY");
const art = JSON.parse(readFileSync(new URL("./artifacts/CafecaBorgOwnerFactory.json", import.meta.url), "utf8")) as { bytecode: Hex };
const pub = createPublicClient({ transport: http(rpc) });
const chain = defineChain({ id: await pub.getChainId(), name: "BorgChain", nativeCurrency: { name: "nanite", symbol: "NANITE", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const w = createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(rpc) });
const hash = await w.sendTransaction({ data: (art.bytecode + encodeAbiParameters([{ type: "address" }], [protocol]).slice(2)) as Hex });
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`CafecaBorgOwnerFactory：${r.contractAddress}（tx ${hash}）\n請在 /admin/borg 的「主人合約工廠」匯入上述地址。`);

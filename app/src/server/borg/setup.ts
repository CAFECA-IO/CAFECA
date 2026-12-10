import "server-only";
import { formatEther, type Address } from "viem";
import { borgIssuer, borgMac, pairwiseMac, backendName } from "../keys";
import { read } from "../store";
import { borgPublic } from "./chain";
import { borgConfig } from "./config";
import { privateKeyToAccount } from "viem/accounts";

/**
 * 管理後台的 Borg 設定檢查（ADR-15）：逐項檢查並附上設定指示。
 * 只回傳公開資訊（地址、餘額、是否已設定），任何金鑰、secret 的值都不離開伺服器。
 */

export type SetupItem = {
  key: string;
  title: string;
  ok: boolean | null; // null＝無法檢查（前置項目未完成或鏈無法連線）
  value?: string;
  detail?: string;
  how: string[];
};

const ISSUER_ABI = [{ type: "function", name: "isIssuer", stateMutability: "view", inputs: [{ name: "issuer", type: "address" }], outputs: [{ type: "bool" }] }] as const;

export async function borgSetup() {
  const cfg = borgConfig();
  const items: SetupItem[] = [];
  const pub = borgPublic();

  // 鏈
  let chainOk: boolean | null = null;
  let chainDetail = "";
  try {
    const id = await pub.getChainId();
    chainOk = id === cfg.chainId;
    chainDetail = chainOk ? `chain id ${id}` : `節點回報 chain id ${id}，與設定的 ${cfg.chainId} 不同`;
  } catch (e) {
    chainOk = false;
    chainDetail = `無法連線：${(e as Error).message.slice(0, 80)}`;
  }
  items.push({
    key: "chain",
    title: "BorgChain 節點",
    ok: chainOk,
    value: cfg.rpcUrl,
    detail: chainDetail,
    how: ["預設使用 https://borg-rpc.caloud.tw（chain id 28222）。", "要換節點時設定 BORG_RPC_URL 與 BORG_CHAIN_ID。"],
  });

  // 推導金鑰
  items.push({
    key: "secret",
    title: "主人合約推導金鑰（BORG_SECRET）",
    ok: !!borgMac(),
    detail: `金鑰後端：${backendName()}`,
    how: [
      "用來推導主人合約的 CREATE2 salt，設定後不可更換（會改變所有會員的主人合約地址）。",
      "本機：openssl rand -hex 32，設為 BORG_SECRET；HSM：在 HSM 產生 HMAC 金鑰，標籤設為 PKCS11_BORG_MAC_LABEL。",
      "這裡只顯示是否已設定，不會顯示內容。",
    ],
  });

  // nullifier
  items.push({
    key: "pairwise",
    title: "實名專屬代號金鑰（KYC_PAIRWISE_KEY）",
    ok: !!pairwiseMac(),
    how: ["與 KYC Credential 的 pairwise_id 共用，主人身分的 nullifier 由它推導。", "已用於 Sign in with CAFECA 時不需另外設定；不可更換。"],
  });

  // 發行者
  const issuer = borgIssuer();
  const issuerAddr = issuer ? await issuer.address().catch(() => null) : null;
  items.push({
    key: "issuer",
    title: "主人身分憑證的發行者金鑰（BORG_ISSUER_KEY）",
    ok: !!issuerAddr,
    value: issuerAddr ?? undefined,
    how: [
      "secp256k1 私鑰。本機：cast wallet new，把私鑰設為 BORG_ISSUER_KEY；HSM：標籤設為 PKCS11_BORG_ISSUER_LABEL。",
      "只用來簽主人身分憑證，不需要也不應該放 nanite。",
    ],
  });
  let recognized: boolean | null = null;
  if (issuerAddr && chainOk) recognized = await pub.readContract({ address: cfg.protocol, abi: ISSUER_ABI, functionName: "isIssuer", args: [issuerAddr as Address] }).catch(() => null);
  items.push({
    key: "issuer-listed",
    title: "Borg 平台已認可 CAFECA 為發行者",
    ok: recognized,
    value: issuerAddr ?? undefined,
    detail: recognized === null ? (issuerAddr && chainOk ? "無法查詢 Borg 協定的 isIssuer" : "需要先設定發行者金鑰並連上 BorgChain") : undefined,
    how: ["把上方的發行者地址交給 Borg 平台，由平台以 setIssuer(發行者地址, true) 加入認可清單。", "加入前簽發的憑證在鏈上登記時會被拒絕。"],
  });

  // 代送錢包
  let relayer: string | null = null;
  try {
    const pk = process.env.BORG_RELAYER_KEY?.trim();
    relayer = pk && /^0x[0-9a-fA-F]{64}$/.test(pk) ? privateKeyToAccount(pk as `0x${string}`).address : null;
  } catch {
    relayer = null;
  }
  let balance: string | null = null;
  if (relayer && chainOk) balance = await pub.getBalance({ address: relayer as Address }).then(formatEther).catch(() => null);
  items.push({
    key: "relayer",
    title: "代送錢包（BORG_RELAYER_KEY）",
    ok: !!relayer && balance !== null && Number(balance) > 0,
    value: relayer ? `${relayer}${balance !== null ? `（${balance} nanite）` : ""}` : undefined,
    detail: relayer && balance !== null && Number(balance) === 0 ? "餘額為 0，無法代付手續費" : undefined,
    how: [
      "secp256k1 私鑰，與存證用的上鏈錢包分開。本機：cast wallet new，把私鑰設為 BORG_RELAYER_KEY。",
      "由營運金庫補 nanite（只放約 90 天的用量）；每位會員每日代送上限 BORG_RELAY_PER_DAY（目前 " + cfg.relayPerDay + "）。",
    ],
  });

  // 工廠
  let factoryOk: boolean | null = null;
  if (cfg.ownerFactory && chainOk) {
    const code = await pub.getCode({ address: cfg.ownerFactory }).catch(() => undefined);
    factoryOk = !!code && code !== "0x";
  } else if (!cfg.ownerFactory) factoryOk = false;
  items.push({
    key: "factory",
    title: "主人合約工廠（BORG_OWNER_FACTORY）",
    ok: factoryOk,
    value: cfg.ownerFactory,
    detail: cfg.ownerFactory && factoryOk === false ? "這個地址在鏈上沒有合約" : undefined,
    how: ["代送錢包設定好並有 nanite 後，在 app/ 執行 npm run borg:factory（以 BORG_RELAYER_KEY 部署）。", "把印出的地址設為 BORG_OWNER_FACTORY。部署後不可更換，否則所有主人合約地址都會改變。"],
  });

  // 開關
  items.push({
    key: "enabled",
    title: "對會員開放（BORG_ENABLED=1）",
    ok: cfg.enabled,
    how: [
      "以上都完成，且條款與隱私權告知新版已生效、法務確認完成後再開放。",
      "關閉時會員看不到 Borg drone 的入口，drone 也無法來取訊息。",
    ],
  });

  const s = await read();
  const drones = Object.values(s.borgDrones ?? {});
  const day = Date.now() - 24 * 3600 * 1000;
  return {
    items,
    config: { chainId: cfg.chainId, protocol: cfg.protocol, relayPerDay: cfg.relayPerDay, credentialsPerDay: cfg.credentialsPerDay },
    stats: {
      owners: Object.keys(s.borgOwners ?? {}).length,
      deployed: Object.values(s.borgOwners ?? {}).filter((o) => o.deployedAt).length,
      drones: { issued: drones.filter((d) => d.status === "issued").length, active: drones.filter((d) => d.status === "active").length, unlinked: drones.filter((d) => d.status === "unlinked").length },
      relaysToday: (s.borgRelays ?? []).filter((r) => r.at > day).length,
      messagesToday: Object.values(s.borgMessages ?? {}).filter((m) => m.at > day).length,
    },
  };
}

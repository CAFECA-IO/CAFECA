import "server-only";
import { concat, encodeFunctionData, getAddress, isAddress, keccak256, numberToHex, toBytes, type Address, type Hex } from "viem";
import { writeAudit } from "../audit";
import { issuerSigner } from "./keys";
import { pairwiseId } from "../kyc-credential";
import { HttpError } from "../session";
import { read, update } from "../store";
import { requireBorg } from "./config";
import { kycOf, ownerOf } from "./owner";

/**
 * CAFECA 擔任 Borg 主人身分憑證的發行者（ADR-15；Borg CHAIN.md §4.3 的 OwnerRegistry）。
 *
 * 憑證＝發行者以 secp256k1 簽 keccak256("borg-owner-credential" ‖ chainId(32) ‖ drone(20) ‖ owner(20) ‖ nullifier(32))，
 * 65 位元組（r ‖ s ‖ v，v＝27/28），與 Borg `borg_protocol::credential_digest` 相同。
 * - owner：會員的主人合約（ERC-1271），由 CAFECA 為這位會員建立，所以簽發時不需要另外證明控制權；
 * - nullifier：與 KYC pairwise_id 相同的作法，audience 固定為 "borg-owner"：同一張證件永遠相同、推不回證號，
 *   Borg 依它維持「一人一個主人編號」。
 * 只發給完成實名（L2）的會員；平台以 setIssuer 把 CAFECA 的發行者地址加入認可清單後才有效。
 */

const AUDIENCE = "borg-owner";
const lower = (a: string) => a.toLowerCase();

export function credentialDigest(chainId: number, drone: Address, owner: Address, nullifier: Hex): Hex {
  return keccak256(concat([toBytes("borg-owner-credential"), numberToHex(chainId, { size: 32 }), drone, owner, nullifier]));
}

export async function issuerAddress(): Promise<Address | null> {
  const s = await issuerSigner().catch(() => null);
  return s ? s.address() : null;
}

async function nullifierOf(account: string): Promise<Hex> {
  const { l2, idHash } = kycOf(await read(), account);
  if (!l2 || !idHash) throw new HttpError(403, "成為區塊鏈智能代理主人需先完成實名驗證（L2）");
  const n = await pairwiseId(idHash, AUDIENCE);
  if (!n) throw new HttpError(503, "缺少 pairwise 金鑰（KYC_PAIRWISE_KEY），暫時無法簽發主人身分憑證");
  return n;
}

const DAY = 24 * 3600 * 1000;

export async function issueOwnerCredential(account: string, droneInput: string) {
  const cfg = await requireBorg();
  if (!isAddress(droneInput)) throw new HttpError(400, "區塊鏈智能代理地址格式錯誤（droned key 印出的 0x 地址）");
  const drone = getAddress(droneInput);
  const signer = await issuerSigner();
  if (!signer) throw new HttpError(503, "缺少發行者金鑰（BORG_ISSUER_KEY）");
  // 主人合約要先由會員以這台裝置的 Passkey 建立；不在這裡自動建立（避免綁到不在手邊的金鑰）
  const owner = await ownerOf(account);
  if (!owner) throw new HttpError(409, "請先建立主人合約，再為區塊鏈智能代理申請主人身分憑證");
  const nullifier = await nullifierOf(account);

  const s = await read();
  const prev = s.borgDrones?.[lower(drone)];
  if (prev && prev.account !== lower(account)) throw new HttpError(409, "這個區塊鏈智能代理已由其他會員申請過主人身分憑證");
  const today = Object.values(s.borgDrones ?? {}).filter((d) => d.account === lower(account) && d.issuedAt > Date.now() - DAY && d.drone !== lower(drone));
  if (today.length >= cfg.credentialsPerDay) throw new HttpError(429, `每天最多為 ${cfg.credentialsPerDay} 個區塊鏈智能代理申請主人身分憑證`);

  const digest = credentialDigest(cfg.chainId, drone, owner.owner as Address, nullifier);
  const credential = await signer.signDigest(digest);
  await update((st) => {
    st.borgDrones ??= {};
    const cur = st.borgDrones[lower(drone)];
    st.borgDrones[lower(drone)] = {
      drone: lower(drone),
      account: lower(account),
      owner: owner.owner,
      nullifier,
      issuedAt: cur?.issuedAt ?? Date.now(),
      registeredAt: cur?.registeredAt,
      lastSeenAt: cur?.lastSeenAt,
      lastCheckAt: cur?.lastCheckAt,
      nextSeq: cur?.nextSeq,
      status: cur?.status === "active" ? "active" : "issued",
    };
  });
  await writeAudit({ who: lower(account), action: "borg.credential.issue", drone: lower(drone), owner: owner.owner, issuer: await signer.address() });

  return {
    drone,
    owner: owner.owner as Address,
    nullifier,
    credential,
    chainId: cfg.chainId,
    issuer: await signer.address(),
    /** drone 自己送出的登記交易 */
    registerCall: encodeFunctionData({
      abi: [{ type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "bytes32" }, { type: "bytes" }, { type: "bytes" }], outputs: [] }],
      functionName: "register",
      args: [owner.owner as Address, nullifier, credential, "0x"],
    }),
    /** droned 的初始化指令（drone 之後自己到 CAFECA 的 /api/borg/drone 取訊息） */
    command: `droned init --owner ${owner.owner} --chain devnet --chain-url ${cfg.rpcUrl} --credential ${credential} --nullifier ${nullifier}`,
  };
}

export async function myDrones(account: string) {
  const s = await read();
  return Object.values(s.borgDrones ?? {})
    .filter((d) => d.account === lower(account) && d.status !== "unlinked")
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .map((d) => ({ drone: getAddress(d.drone), owner: d.owner, status: d.status, issuedAt: d.issuedAt, registeredAt: d.registeredAt ?? null, lastSeenAt: d.lastSeenAt ?? null }));
}

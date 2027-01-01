import "server-only";
import { requireMemberLevel } from "./qualification";
import { projectNodeEnabled } from "@/server/borg-node";
import { NETWORK } from "@/lib/config";
import { websiteOnly } from "../activation/website-policy";
import { requirePermit, grantPin } from "./authority";
import { checkIssuer } from "./provision";
import { concat, encodeFunctionData, getAddress, isAddress, keccak256, numberToHex, stringToHex, type Address, type Hex } from "viem";
import { writeAudit } from "../audit";
import { checkSession, type Actor } from "../access";
import { insist, takeAction } from "../authorization";
import { credentialFields } from "@/lib/borg-execution";
import type { Proof } from "@/lib/authorization";
import { issuerSigner } from "./keys";
import { pairwiseId } from "../kyc-credential";
import { aliasFor, BORG_SCOPE, directory, ensure, localDemo, saveDirectory } from "../federation/vault";
import { HttpError } from "../session";
import { read, update } from "../store";
import { borgPublic } from "./chain";
import { requireBorg } from "./config";
import { kycOf, ownerOf } from "./owner";

/**
 * Info: (20261224 - Luphia)
 * CAFECA 擔任 Borg 主人身分憑證的發行者（ADR-15；Borg CHAIN.md §4.3 的 OwnerRegistry）。
 *
 * 憑證＝發行者以 secp256k1 簽 keccak256("borg-owner-credential" ‖ chainId(32) ‖ drone(20) ‖ owner(20) ‖ nullifier(32))，
 * 65 位元組（r ‖ s ‖ v，v＝27/28），與 Borg `borg_protocol::credential_digest` 相同。
 * - owner：會員的主人合約（ERC-1271），由 CAFECA 為這位會員建立，所以簽發時不需要另外證明控制權；
 * - nullifier 取自加密目錄的 borg-owner 專屬隨機代號。同一人延續同一編號，與其他機構的代號隔離。
 * 只發給完成實名（L2）的會員；平台以 setIssuer 把 CAFECA 的發行者地址加入認可清單後才有效。
 */

const lower = (a: string) => a.toLowerCase();

/**
 * Info: (20261211 - Luphia)
 * 憑證摘要（Borg 配對規格第 2 版 §4）：
 * - 第 1 版：keccak256("borg-owner-credential" ‖ uint256(chainId) ‖ drone ‖ owner ‖ nullifier)
 * - 第 2 版：keccak256("borg-owner-credential-v2" ‖ uint256(chainId) ‖ drone ‖ owner ‖ nullifier ‖ uint64(expiresBlock))
 */
export function credentialDigest(chainId: number, drone: Address, owner: Address, nullifier: Hex, expiresBlock?: bigint): Hex {
  if (expiresBlock === undefined) return keccak256(concat([stringToHex("borg-owner-credential"), numberToHex(chainId, { size: 32 }), drone, owner, nullifier]));
  return keccak256(concat([stringToHex("borg-owner-credential-v2"), numberToHex(chainId, { size: 32 }), drone, owner, nullifier, numberToHex(expiresBlock, { size: 8 })]));
}

/** Info: (20270102 - Luphia) 憑證依區塊高度過期。14,400 塊在專用試辦鏈滿槽時約 8 小時。 */
export const V2_VALID_BLOCKS = 14_400n;

// Info: (20261224 - Luphia) 新簽發只接受有期限的第二版。節點無回覆時不得退回無到期高度的憑證。
export async function credentialVersion(): Promise<2> {
  const cfg = await requireBorg();
  const pub = await borgPublic();
  const r = await pub.call({ to: cfg.protocol, data: "0x0a800c40" }).catch(() => null);
  insist(r?.data && r.data === numberToHex(2, { size: 32 }) && await pub.getChainId() === cfg.chainId,
    "無法核對限時代理憑證協定或網路，已停止簽發", 503);
  return 2;
}

export async function issuerAddress(): Promise<Address | null> {
  const s = await issuerSigner().catch(() => null);
  return s ? s.address() : null;
}

async function nullifierOf(account: string): Promise<Hex> {
  const { l2, idHash } = kycOf(await read(), account);
  if (!l2 || !idHash) throw new HttpError(403, "成為區塊鏈智能代理主人需先完成實名驗證（L2）");
  const n = await update(async (s) => {
    const current = kycOf(s, account);
    ensure(current.l2 && current.idHash === idHash, "qualification_changed", 409);
    const d = localDemo() && !s.federation ? null : directory(s);
    const key = d ? await aliasFor(d, idHash, BORG_SCOPE) : await pairwiseId(idHash, BORG_SCOPE);
    for (const drone of Object.values(s.borgDrones ?? {})) {
      if (lower(drone.account) === lower(account)) ensure(drone.nullifier === key, "borg_reference_changed", 409);
    }
    if (d) saveDirectory(s, d);
    return key;
  });
  if (!n) throw new HttpError(503, "無法取得 BORG 專屬代號，暫時無法簽發主人身分憑證");
  return n;
}

const DAY = 24 * 3600 * 1000;

type CredentialRequest = { kind: "manual"; proof: Proof; origin: string } | { kind: "pair"; id: string; owner: Address };

export async function issueOwnerCredential(actor: Actor, droneInput: string, approval: CredentialRequest) {
  const account = actor.address;
  const cfg = await requireBorg();
  if (!isAddress(droneInput)) throw new HttpError(400, "區塊鏈智能代理地址格式錯誤（droned key 印出的 0x 地址）");
  const drone = getAddress(droneInput);
  const signer = await issuerSigner();
  if (!signer) throw new HttpError(503, "缺少發行者金鑰（BORG_ISSUER_KEY）");
  // Info: (20261210 - Luphia) 主人合約要先由會員以這台裝置的 Passkey 建立；不在這裡自動建立（避免綁到不在手邊的金鑰）
  const owner = await ownerOf(account);
  if (!owner?.deployedAt || owner.chainId !== cfg.chainId) throw new HttpError(409, "請先在目前網路完成主人合約部署");
  if (websiteOnly()) await requireMemberLevel(await read(), account);
  const person = await update(st => {
    checkSession(st, actor);
    const kyc = kycOf(st, account);
    insist(kyc.l2 && kyc.idHash, "請先完成有效實名驗證", 403);
    if (approval.kind === "manual") {
      const fields = credentialFields({ chainId: cfg.chainId, protocol: cfg.protocol, owner: owner.owner }, drone);
      takeAction(st, actor, approval.origin, "borg.credential", fields, approval.proof);
    } else {
      insist(lower(approval.owner) === lower(owner.owner), "主人合約已變更", 409);
    }
    return kyc.idHash;
  });
  const nullifier = await nullifierOf(account);

  const s = await read();
  const prev = s.borgDrones?.[lower(drone)];
  if (websiteOnly()) {
    const current = requirePermit(s, "agents");
    const client = await borgPublic();
    insist(current.issuer === await signer.address() && s.borgSettings?.enabled, "BORG_SIGNER_INVALID", 403);
    await checkIssuer(client, current, await client.getBlockNumber({ cacheTime: 0 }));
    if (prev?.registrationTx) {
      const receipt = await client.getTransactionReceipt({ hash: prev.registrationTx as Hex }).catch(() => null);
      insist(receipt?.status === "reverted", "先前的代理登記已送出，請查詢原收據", 409);
    }
  }
  if (prev && prev.account !== lower(account)) throw new HttpError(409, "這個區塊鏈智能代理已由其他會員申請過主人身分憑證");
  const today = Object.values(s.borgDrones ?? {}).filter((d) => d.account === lower(account) && d.issuedAt > Date.now() - DAY && d.drone !== lower(drone));
  if (today.length >= cfg.credentialsPerDay) throw new HttpError(429, `每天最多為 ${cfg.credentialsPerDay} 個區塊鏈智能代理申請主人身分憑證`);

  // Info: (20261211 - Luphia) 協定支援第 2 版時一律簽第 2 版（有效 14,400 塊）；第 2 版的 credential＝簽章 ‖ uint64(expiresBlock)
  const version = await credentialVersion();
  const expiresBlock = (await (await borgPublic()).getBlockNumber()) + V2_VALID_BLOCKS;
  const digest = credentialDigest(cfg.chainId, drone, owner.owner as Address, nullifier, expiresBlock);
  if (websiteOnly()) await requireMemberLevel(await read(), account);
  const signature = await signer.signDigest(digest);
  const credential = concat([signature, numberToHex(expiresBlock, { size: 8 })]);
  await update((st) => {
    checkSession(st, actor);
    const kyc = kycOf(st, account);
    insist(kyc.l2 && kyc.idHash === person && st.borgOwners?.[lower(account)]?.owner === owner.owner,
      "主人或實名資料已變更", 409);
    if (approval.kind === "pair") {
      const p = st.borgPairs?.[approval.id];
      insist(p && p.status === "pending" && !p.silent && p.expiresAt > Date.now() && p.account === lower(account) &&
        lower(p.drone) === lower(drone) && p.chainId === cfg.chainId, "配對已變更或失效", 409);
      p.status = "approved";
      p.endedAt = Date.now();
      p.result = { owner: lower(owner.owner), nullifier, credential, chainId: cfg.chainId, expiresBlock: Number(expiresBlock) };
    }
    st.borgDrones ??= {};
    const cur = st.borgDrones[lower(drone)];
    if (websiteOnly()) {
      requirePermit(st, "agents");
      insist(st.borgSettings?.enabled && grantPin(st) === grantPin(s) && cur?.credentialHash === prev?.credentialHash &&
        cur?.registrationTx === prev?.registrationTx, "代理授權已更新，請重新確認", 409);
    }
    insist(!cur || cur.account === lower(account), "代理已綁定其他主人", 409);
    insist(Object.values(st.borgDrones).filter(d => d.account === lower(account) && d.issuedAt > Date.now() - DAY &&
      d.drone !== lower(drone)).length < cfg.credentialsPerDay, "已達每日簽發上限", 429);
    st.borgDrones[lower(drone)] = {
      drone: lower(drone),
      account: lower(account),
      owner: owner.owner,
      nullifier,
      issuedAt: Date.now(),
      credentialHash: keccak256(credential), expiresBlock: Number(expiresBlock),
      messagingPaused: cur?.messagingPaused,
      registeredAt: cur?.registeredAt,
      lastSeenAt: cur?.lastSeenAt,
      lastCheckAt: cur?.lastCheckAt,
      nextSeq: cur?.nextSeq,
      status: cur?.status === "active" ? "active" : "issued",
    };
  });
  await writeAudit({ who: lower(account), action: "borg.credential.issue", drone: lower(drone), owner: owner.owner, issuer: await signer.address(), version });

  const binding = websiteOnly() ? requirePermit(s, "agents").binding : null;
  return {
    drone,
    owner: owner.owner as Address,
    nullifier,
    credential,
    /** Info: (20261211 - Luphia) 第 2 版：區塊高度超過後無效 */
    expiresBlock: Number(expiresBlock),
    version,
    chainId: cfg.chainId,
    issuer: await signer.address(),
    /** Info: (20261210 - Luphia) drone 自己送出的登記交易 */
    registerCall: encodeFunctionData({
      abi: [{ type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "bytes32" }, { type: "bytes" }, { type: "bytes" }], outputs: [] }],
      functionName: "register",
      args: [owner.owner as Address, nullifier, credential, "0x"],
    }),
    /** Info: (20261220 - Luphia) 使用者裝置的 droned 需自行送出已簽交易，不能連專案內網或錢包的唯讀代理。 */
    command: binding ? `npm run borg:agent -- register ${binding.origin} ${binding.genesis} ${owner.owner}` :
      `droned init --owner ${owner.owner} --chain devnet --chain-url ${projectNodeEnabled() ? NETWORK.rpc : cfg.rpcUrl} --credential ${credential} --nullifier ${nullifier} --cafeca ${process.env.PUBLIC_ORIGIN?.split(",")[0]?.trim() || "https://cafeca.io"}/api/borg/drone`,
  };
}

export async function myDrones(account: string) {
  const s = await read();
  return Object.values(s.borgDrones ?? {})
    .filter((d) => d.account === lower(account) && d.status !== "unlinked")
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .map((d) => ({ drone: getAddress(d.drone), owner: d.owner, status: d.status, issuedAt: d.issuedAt,
      messagingPaused: !!d.messagingPaused, expiresBlock: d.expiresBlock ?? null, registrationTx: d.registrationTx ?? null,
      registeredAt: d.registeredAt ?? null, lastSeenAt: d.lastSeenAt ?? null }));
}

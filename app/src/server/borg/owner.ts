import "server-only";
import { concat, encodeAbiParameters, getAddress, getContractAddress, type Address, type Hex } from "viem";
import ownerArtifact from "../../../scripts/artifacts/CafecaBorgOwner.json";
import { writeAudit } from "../audit";
import { saltMac } from "./keys";
import { HttpError } from "../session";
import { read, update, type BorgOwner, type Store } from "../store";
import { requireBorg } from "./config";

/**
 * 主人合約（contracts/src/borg/CafecaBorgOwner.sol）：每位申請成為 drone 主人的會員一個。
 * 地址以 CREATE2 預先算出：salt＝HMAC(BORG_SECRET, identityId)，鏈上無法反推回 CAFECA 身分；
 * 合約支援工作階段金鑰，但 CAFECA 不連到 drone（drone 自己來取訊息），所以目前不設定。
 * 根 Passkey 是會員啟用時使用的裝置金鑰，記下後不再改變（地址因此固定）。
 */

const lower = (a: string) => a.toLowerCase();

async function mac() {
  const m = await saltMac();
  if (!m) throw new HttpError(503, "缺少 Borg 推導金鑰（BORG_SECRET）");
  return m;
}

export async function ownerSalt(identityId: string): Promise<Hex> {
  return (await mac()).hmacHex(`cafeca-borg-owner-salt|${lower(identityId)}`);
}

export function predictOwner(factory: Address, protocol: Address, salt: Hex, qx: Hex, qy: Hex, rpIdHash: Hex): Address {
  const args = encodeAbiParameters(
    [{ type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
    [protocol, qx, qy, rpIdHash],
  );
  const bytecode = concat([ownerArtifact.bytecode as Hex, args]);
  return getAddress(getContractAddress({ opcode: "CREATE2", from: factory, salt, bytecode }));
}

/** 會員的實名狀態：L2 且有證號雜湊（nullifier 的來源） */
export function kycOf(s: Store, account: string) {
  const rec = Object.entries(s.kyc).find(([k]) => lower(k) === lower(account))?.[1];
  const idHash = rec?.idHash ?? rec?.cases?.filter((c) => c.status === "approved").at(-1)?.fields?.idNumberHash;
  return { l2: !!rec && rec.level >= 2 && !rec.reverify, idHash: idHash ?? null };
}

export async function ownerOf(account: string): Promise<BorgOwner | null> {
  return (await read()).borgOwners?.[lower(account)] ?? null;
}

/**
 * 建立主人合約紀錄（還不部署）：需完成實名 L2；根 Passkey 為指定的有效裝置金鑰，未指定時用身分的根金鑰。
 * 已有紀錄時原樣回傳（地址不變）。
 */
export async function prepareOwner(account: string, keyId?: string): Promise<BorgOwner> {
  const cfg = await requireBorg();
  const existing = await ownerOf(account);
  if (existing) return existing;
  const s0 = await read();
  if (!kycOf(s0, account).l2) throw new HttpError(403, "成為 drone 主人需先完成實名驗證（L2）");
  const keys = s0.identityKeys?.[lower(account)] ?? {};
  const root = s0.identities?.[lower(account)]?.rootKeyId;
  const pick = keyId ? keys[lower(keyId)] : root ? keys[lower(root)] : undefined;
  const chosenId = keyId ? lower(keyId) : root ? lower(root) : undefined;
  const k = pick && !pick.revokedAt ? pick : undefined;
  if (!k || !chosenId) throw new HttpError(409, "找不到可用的 Passkey，請以這台裝置的 Passkey 重新登入後再試");
  const salt = await ownerSalt(account);
  const owner = predictOwner(cfg.ownerFactory, cfg.protocol, salt, k.qx as Hex, k.qy as Hex, k.rpIdHash as Hex);
  const rec = await update((s) => {
    s.borgOwners ??= {};
    if (s.borgOwners[lower(account)]) return s.borgOwners[lower(account)];
    const r: BorgOwner = {
      account: lower(account),
      owner,
      salt,
      keyId: chosenId,
      qx: k.qx,
      qy: k.qy,
      rpIdHash: k.rpIdHash,
      factory: cfg.ownerFactory,
      chainId: cfg.chainId,
      createdAt: Date.now(),
    };
    s.borgOwners[lower(account)] = r;
    return r;
  });
  await writeAudit({ who: lower(account), action: "borg.owner.prepare", owner: rec.owner, keyId: rec.keyId });
  return rec;
}

/** 公開給前端的主人合約資料 */
export function publicOwner(r: BorgOwner) {
  return {
    owner: r.owner,
    chainId: r.chainId,
    keyId: r.keyId,
    deployed: !!r.deployedAt,
    deployTx: r.deployTx ?? null,
  };
}

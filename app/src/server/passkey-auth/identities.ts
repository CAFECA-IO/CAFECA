import "server-only";
import { invalidateKey } from "../access";
import { concat, encodeAbiParameters, getAddress, getContractAddress, keccak256, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { read, update, type IdentityKey, type IdentityRecord } from "../store";

/**
 * Info: (20261224 - Luphia)
 * 身分登記（資料庫為準，不需要區塊鏈；docs/identity-continuity-plan.md 第 1 階段）
 *
 * identityId＝CREATE2(工廠, keccak256(abi.encode(qx, qy)), 帳戶實作的 EIP-1167 clone)：
 *   - 新身分用確定性部署的工廠（每條鏈地址相同）；
 *   - Boltchain 時期的身分僅使用設定中已指明的舊工廠。
 * 兩者都與鏈無關，所以 identityId 在每條鏈上也正好是這個身分的錢包地址。
 */

export const rootKeyIdOf = (qx: Hex, qy: Hex): Hex => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [qx, qy]));

export function predictAccount(factory: Address, accountImpl: Address, qx: Hex, qy: Hex): Address {
  const bytecode = concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", accountImpl, "0x5af43d82803e903d91602b57fd5bf3"]);
  return getAddress(getContractAddress({ opcode: "CREATE2", from: factory, salt: rootKeyIdOf(qx, qy), bytecode }));
}

export function identityIdFor(kind: "v2" | "legacy" | "v3", qx: Hex, qy: Hex): Address | null {
  const f = kind === "v2" ? DEPLOYMENT.factory : kind === "v3" ? DEPLOYMENT.factory3 : DEPLOYMENT.legacyFactory;
  const impl = kind === "legacy" ? DEPLOYMENT.legacyAccountImpl : DEPLOYMENT.accountImpl;
  return f && impl ? predictAccount(f, impl, qx, qy) : null;
}

export async function getIdentity(id: Address): Promise<IdentityRecord | null> {
  return (await read()).identities?.[id.toLowerCase()] ?? null;
}

export async function activeKeysOf(id: Address): Promise<Record<string, IdentityKey>> {
  const all = (await read()).identityKeys?.[id.toLowerCase()] ?? {};
  return Object.fromEntries(Object.entries(all).filter(([, k]) => !k.revokedAt));
}

/** Info: (20261207 - Luphia) 擁有這把金鑰（有效）的身分 */
export async function identitiesOfKey(keyId: Hex, qx?: Hex, qy?: Hex): Promise<Address[]> {
  const s = await read();
  const out: Address[] = [];
  for (const [id, keys] of Object.entries(s.identityKeys ?? {})) {
    const k = keys[keyId.toLowerCase()];
    if (!k || k.revokedAt) continue;
    if (qx && qy && (k.qx.toLowerCase() !== qx.toLowerCase() || k.qy.toLowerCase() !== qy.toLowerCase())) continue;
    out.push(getAddress(id));
  }
  return out;
}

/** Info: (20261207 - Luphia) 登記身分與根金鑰（冪等）；呼叫端必須已驗證使用者持有這把金鑰 */
export async function registerIdentity(p: {
  revision?: number;
  checked?: { height: number; evidence: string } | null;
  kind: "v2" | "legacy" | "v3";
  qx: Hex;
  qy: Hex;
  rpIdHash: Hex;
  credentialId?: string;
  label?: string;
}): Promise<Address> {
  const id = identityIdFor(p.kind, p.qx, p.qy);
  if (!id) throw new Error(p.kind === "legacy" ? "這個網路尚未重建 Boltchain 時期的工廠" : "尚未部署錢包工廠");
  const keyId = rootKeyIdOf(p.qx, p.qy).toLowerCase();
  const k = id.toLowerCase();
  await update(async (s) => {
    let trial = false;
    const { guarded, station } = await import("../activation/trust");
    if (guarded()) {
      const { registrationVersion, scanComplete } = await import("../activation/contracts");
      const current = registrationVersion(s);
      if (current.revision !== p.revision) throw new Error("部署設定已變更，請重新載入");
      trial = (await import("../activation/website-policy")).websiteOnly();
      if (trial) {
        if (p.kind !== "v3" || !p.credentialId || !p.checked || p.checked.evidence !== current.decision.digest ||
            !current.confirmed || !Number.isSafeInteger(p.checked.height) || p.checked.height < current.confirmed.block ||
            !scanComplete(s, current.deployment, Math.max(current.confirmed.block, p.checked.height - 3)))
          throw new Error("試辦站設定已變更，請重新載入");
        // Info: (20261231 - Luphia) 試辦登記不得改綁舊帳戶、其他裝置、已撤權金鑰或鏈上既有身分。
        if (s.identities?.[k] || s.identityKeys?.[k] || s.keyDirectory?.[k] ||
            Object.values(s.identityKeys ?? {}).some(keys => keys[keyId] ||
              Object.values(keys).some(key => key.credentialId === p.credentialId)) ||
            Object.values(s.keyDirectory ?? {}).some(keys => keys[keyId]))
          throw new Error("請使用新的試辦 Passkey，已有身分請直接登入");
      }
      const { restrictRegistration } = await import("../activation/private");
      restrictRegistration(s, id);
      if (station().purpose === "pilot" && s.activation?.directory?.keys !== await (await import("../activation/directory")).keyVersion())
        throw new Error("請先重新核對站台金鑰");
      const used = Object.values(s.staff ?? {}).some(st => st.passkeys.some(key =>
        key.credentialId === p.credentialId || (key.qx.toLowerCase() === p.qx.toLowerCase() && key.qy.toLowerCase() === p.qy.toLowerCase())));
      if (used) throw new Error("請使用獨立的會員 Passkey");
    }
    s.identities ??= {};
    s.identityKeys ??= {};
    if (s.identities[k]?.closedAt) throw new Error("這把 Passkey 的身分已因長期未使用而刪除，請建立新的 Passkey");
    s.identities[k] ??= { id, rootKeyId: keyId, factoryKind: p.kind, createdAt: Date.now(), source: "register",
      ...(trial && { registration: "public-pilot" as const }) };
    const keys = (s.identityKeys[k] ??= {});
    keys[keyId] ??= { qx: p.qx, qy: p.qy, rpIdHash: p.rpIdHash, keyClass: 1, credentialId: p.credentialId, label: p.label, addedAt: Date.now(), source: "register" };
    if (keys[keyId].revokedAt) throw new Error("這把金鑰已從身分移除");
  });
  return id;
}

/** Info: (20261207 - Luphia) 由鏈上同步：把錢包 Keyring 的金鑰補進資料庫（既有身分、鏈上先發生的變更） */
export async function upsertKeyFromChain(account: Address, keyId: Hex, k: { qx: Hex; qy: Hex; rpIdHash: Hex; keyClass: number; addedAt: number }) {
  await update((s) => {
    const id = account.toLowerCase();
    s.identities ??= {};
    s.identityKeys ??= {};
    // Info: (20261208 - Luphia) 已刪除的帳號：不再從鏈上補回金鑰（鏈上的錢包合約無法刪除）
    if (s.identities[id]?.closedAt) return;
    if (!s.identities[id]) {
      const isRootV2 = identityIdFor("v2", k.qx, k.qy)?.toLowerCase() === id;
      const isRootLegacy = identityIdFor("legacy", k.qx, k.qy)?.toLowerCase() === id;
      const isRootV3 = identityIdFor("v3", k.qx, k.qy)?.toLowerCase() === id;
      s.identities[id] = {
        id: getAddress(account),
        rootKeyId: isRootV2 || isRootLegacy || isRootV3 ? keyId.toLowerCase() : "",
        factoryKind: isRootLegacy ? "legacy" : isRootV3 ? "v3" : "v2",
        createdAt: Date.now(),
        source: "chain",
      };
    }
    const keys = (s.identityKeys[id] ??= {});
    const cur = keys[keyId.toLowerCase()];
    if (!cur) keys[keyId.toLowerCase()] = { qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, keyClass: k.keyClass, addedAt: k.addedAt * 1000, source: "chain" };
    else {
      cur.keyClass = k.keyClass;
      // Info: (20261207 - Luphia) 使用者在資料庫移除的金鑰，鏈上還在時維持移除（等待同步）；只有因鏈上移除而失效的才恢復
      if (cur.revokedAt && cur.revokedBy !== "user") {
        delete cur.revokedAt;
        delete cur.revokedBy;
      }
    }
  });
}

/** Info: (20261207 - Luphia) 由鏈上同步：金鑰在鏈上被移除 */
export async function revokeKeyFromChain(account: Address, keyId?: Hex) {
  await update((s) => {
    const keys = s.identityKeys?.[account.toLowerCase()];
    if (!keys) return;
    for (const [kid, k] of Object.entries(keys)) {
      if (keyId && kid !== keyId.toLowerCase()) continue;
      if (!k.revokedAt) {
        k.revokedAt = Date.now();
        k.revokedBy = "chain";
        invalidateKey(s, account, kid);
      }
    }
  });
}

/** Info: (20261207 - Luphia) 資料庫已移除這把金鑰（不論鏈上是否還在） */
export async function isKeyRevoked(account: Address, keyId: Hex): Promise<boolean> {
  return !!(await read()).identityKeys?.[account.toLowerCase()]?.[keyId.toLowerCase()]?.revokedAt;
}

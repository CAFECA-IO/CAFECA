import "server-only";
import type { Address, Hex } from "viem";
import { ownerConfig } from "../borg/config";
import { verifySealedBorgKeys, type BorgKey } from "../borg/keys";
import { predictOwner } from "../borg/owner";
import { rootKeyIdOf } from "../passkey-auth/identities";
import type { BorgKeyRef, BorgSettings, Store } from "../store";
import { rehearsalMaterial } from "./continuity";
import { check, origin, type Pair } from "./model";

const roles = ["secret", "issuer", "relayer"] as const;
const prefix = origin + "#";
const saltReference = prefix + "borg-owner-salt";
const address = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);
const word = (value: unknown): value is Hex => typeof value === "string" && /^0x[\da-f]{64}$/i.test(value);
type Seals = Record<BorgKey, Extract<BorgKeyRef, { source: "sealed" }>>;

function sealedSet(keys: BorgSettings["keys"]): asserts keys is Seals {
  check(keys && Object.keys(keys).length === roles.length, "SEALED_BORG_KEY");
  for (const role of roles) {
    const k = keys[role];
    check(
      k?.source === "sealed" &&
        Object.keys(k).every((name) => ["source", "sealed", "address", "createdAt", "createdBy"].includes(name)) &&
        Number.isSafeInteger(k.createdAt) &&
        k.createdAt > 0 &&
        typeof k.createdBy === "string" &&
        (role === "secret" ? k.address === undefined : address(k.address)) &&
        typeof k.sealed === "string" &&
        k.sealed.length === 126 &&
        Buffer.from(k.sealed, "base64url").toString("base64url") === k.sealed,
      "BORG_KEY_MISMATCH",
    );
  }
}

// Info: (20261221 - Luphia) 兩端都從既有根 Passkey、工廠、協定及 salt 重算 CREATE2 地址。只有原站持有推導 salt 的密鑰。
function verifyPublicOwners(s: BorgSettings, store: Store) {
  const refs = s.sourceKeyRefs;
  check(
    refs &&
      !Object.hasOwn(s, "keys") &&
      Object.keys(refs).length === roles.length &&
      refs.secret === saltReference &&
      [refs.issuer, refs.relayer].every(
        (r) =>
          typeof r === "string" && r.startsWith(prefix) && r === r.toLowerCase() && address(r.slice(prefix.length)),
      ) &&
      refs.issuer !== refs.relayer,
    "BORG_REFERENCE_INVALID",
  );
  check(s.chainId === 28222 && address(s.protocol) && address(s.ownerFactory), "FACTORY_MISMATCH");
  const owners = Object.entries(store.borgOwners ?? {});
  check(owners.length > 0, "BORG_OWNER_MISMATCH");
  for (const [id, o] of owners) {
    check(
      o &&
        address(id) &&
        id === id.toLowerCase() &&
        o.account === id &&
        address(o.owner) &&
        o.chainId === s.chainId &&
        address(o.factory) &&
        o.factory.toLowerCase() === s.ownerFactory.toLowerCase() &&
        word(o.salt) &&
        word(o.qx) &&
        word(o.qy) &&
        word(o.rpIdHash) &&
        word(o.keyId) &&
        rootKeyIdOf(o.qx, o.qy) === o.keyId.toLowerCase() &&
        predictOwner(o.factory, s.protocol, o.salt, o.qx, o.qy, o.rpIdHash).toLowerCase() === o.owner.toLowerCase(),
      "BORG_OWNER_MISMATCH",
    );
  }
  return owners.length;
}

// Info: (20261221 - Luphia) 僅允許完整的三把原站金鑰。HSM 繼續走原證明流程，拒絕混用、其他環境及反向輸入。
export function prepareBorgReferences(store: Store, pair?: Pair) {
  const s = store.borgSettings;
  if (!s) return 0;
  const keys = s.keys;
  const hasRefs = Object.hasOwn(s, "sourceKeyRefs");
  if (!hasRefs && !Object.hasOwn(s, "keys")) return 0;
  if (Object.hasOwn(s, "keys")) check(keys && typeof keys === "object" && !Array.isArray(keys), "SEALED_BORG_KEY");
  if (
    !hasRefs &&
    keys &&
    Object.entries(keys).every(
      ([role, ref]) => roles.some((k) => k === role) && ref?.source === "hsm" && !Object.hasOwn(ref, "sealed"),
    )
  )
    return 0;
  check(pair?.rehearsalOnly === true && pair.expires > Date.now(), "SEALED_BORG_KEY");
  if (pair.side === "target") {
    check(hasRefs && !keys, "SEALED_BORG_KEY");
    return verifyPublicOwners(s, store);
  }
  check(pair.side === "source" && !hasRefs, "SEALED_BORG_KEY");
  sealedSet(keys);
  return projectOwners(store, s, keys, rehearsalMaterial(process.env, true));
}

// Info: (20261222 - Luphia) 離線比對只在記憶體驗證原站密文。絕不產生可交接的配對、重用服務密鑰或替換原始資料。
export function isolateBorgKeys(store: Store, protectedValues: string[]) {
  const s = store.borgSettings;
  if (!s) return 0;
  if (s.sourceKeyRefs) return verifyPublicOwners(s, store);
  const keys = s.keys;
  if (!keys || !Object.values(keys).some((v) => v.source === "sealed")) {
    check(Object.values(keys ?? {}).every((v) => v.source === "hsm" && !Object.hasOwn(v, "sealed")), "SEALED_BORG_KEY");
    return 0;
  }
  sealedSet(keys);
  check(!["BORG_SECRET", "BORG_ISSUER_KEY", "BORG_RELAYER_KEY", "PKCS11_BORG_MAC_LABEL",
    "PKCS11_BORG_ISSUER_LABEL", "PKCS11_BORG_RELAYER_LABEL"].some((k) => process.env[k]), "BORG_KEY_CONFLICT");
  return projectOwners(store, s, keys, protectedValues);
}

function projectOwners(store: Store, s: BorgSettings, keys: Seals, material: unknown) {
  const { chainId, protocol, ownerFactory } = ownerConfig(s);
  check(chainId.value === 28222 && (!s.chainId || s.chainId === chainId.value), "WRONG_CHAIN");
  check(
    address(protocol.value) &&
      address(ownerFactory.value) &&
      (!s.protocol || s.protocol.toLowerCase() === protocol.value.toLowerCase()) &&
      (!s.ownerFactory || s.ownerFactory.toLowerCase() === ownerFactory.value.toLowerCase()),
    "FACTORY_MISMATCH",
  );
  s.chainId = chainId.value;
  s.ownerFactory = ownerFactory.value;
  s.protocol = protocol.value;
  delete s.keys;
  s.sourceKeyRefs = {
    secret: saltReference,
    issuer: prefix + keys.issuer.address!.toLowerCase(),
    relayer: prefix + keys.relayer.address!.toLowerCase(),
  };
  const count = verifyPublicOwners(s, store);
  const error = verifySealedBorgKeys(keys, Object.values(store.borgOwners!), JSON.stringify([store, material]));
  if (error) check(false, error);
  return count;
}

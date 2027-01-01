import "server-only";
import { getAddress, isAddressEqual, type Address, type Hex } from "viem";
import { managedRegistry } from "@/lib/deployment";
import { deploymentSnapshot, IdentityStatus, SignerClass } from "@/lib/config";
import { cafecaAccountAbi, identityRegistryAbi, keyringValidatorAbi, recoveryValidatorAbi, rotatingAttestationRegistryAbi } from "@/lib/contracts/abis";
import { BORG_NODE, chainWindow, inspectNode, projectNodeEnabled } from "../borg-node";
import { usableKey } from "../access";
import { publicClient } from "../chain";
import { claimsRootOf } from "../identity";
import { rootKeyIdOf } from "../passkey-auth/identities";
import { recoverFromAssertion, type DeviceAssertion } from "../passkey-auth/device-login";
import type { Store } from "../store";
import { ensure, hash, issuer } from "./vault";

export type Holder = { account: Address; keyId: Hex };
export type Qualification = { index?: string; expiresAt: number };
export type Checker = (s: Store, who: Holder) => Promise<Qualification>;

export function currentDevice(s: Store, who: Holder) {
  const id = who.account.toLowerCase();
  const account = s.identities?.[id];
  const device = s.identityKeys?.[id]?.[who.keyId];
  ensure(account?.id.toLowerCase() === id && !account.closedAt && s.accountDeletions?.[id]?.status !== "deleted" &&
    !s.entities?.[id] && device && usableKey(s, id, who.keyId) && device.keyClass === 1 &&
    device.rpIdHash.toLowerCase() === "0x" + hash(new URL(issuer()).hostname) &&
    rootKeyIdOf(device.qx as Hex, device.qy as Hex) === who.keyId, "access_denied", 403);
  return device;
}

// Info: (20261222 - Luphia) 只接受本次挑戰下可唯一對應的原有裝置，不建立身分或改寫帳戶地址。
export function verifyHolder(s: Store, input: DeviceAssertion, challenge: string, selected?: string): Holder {
  try {
    ensure(input && /^[\w-]{1,1400}$/.test(input.credentialId) && Buffer.from(input.credentialId, "base64url").toString("base64url") === input.credentialId);
    const client = JSON.parse(Buffer.from(input.clientDataJSON, "base64url").toString("utf8"));
    const data = Buffer.from(input.authenticatorData, "base64url");
    ensure((client.crossOrigin === false || client.crossOrigin === undefined) && !client.topOrigin && !(data[32] & 0x40) &&
      (!(data[32] & 0x10) || (data[32] & 0x08)));
    const { keys } = recoverFromAssertion(input, challenge, issuer());
    const matches: Holder[] = [];
    for (const [account, entries] of Object.entries(s.identityKeys ?? {})) {
      if (selected && account !== selected.toLowerCase()) continue;
      for (const k of keys) {
        const device = entries[k.keyId];
        if (device && !device.revokedAt && (!device.credentialId || device.credentialId === input.credentialId)
          && device.qx.toLowerCase() === k.qx && device.qy.toLowerCase() === k.qy) {
          matches.push({ account: getAddress(account), keyId: k.keyId });
        }
      }
    }
    ensure(matches.length === 1);
    const device = currentDevice(s, matches[0]);
    const counter = data.readUInt32BE(33);
    ensure((!counter && !device.signCount) || counter > (device.signCount ?? 0));
    if (counter) device.signCount = counter;
    return matches[0];
  } catch {
    ensure(false, "access_denied", 403);
  }
}

type Attestation = {
  kind: number; effective: number; status: number; cls: number; expires: number; root: string; pending: boolean;
};

export function checkAttestation(s: Store, who: Holder, att: Attestation, now?: number): Qualification {
  return checkAccountAttestation(s, who.account, att, now);
}

// Info: (20270102 - Luphia) 共用核對本人實名案及鏈上有效資格。登入裝置與代理簽章由各自的入口另外驗證。
export function checkAccountAttestation(s: Store, account: Address, att: Attestation,
  now = Math.floor(Date.now() / 1000)): Qualification {
  const rows = Object.entries(s.kyc).filter(([id]) => id.toLowerCase() === account.toLowerCase());
  ensure(rows.length === 1, "access_denied", 403);
  const rec = rows[0][1];
  const approved = rec.cases?.filter((c) => c.status === "approved")
    .sort((a, b) => (b.processedAt ?? b.createdAt) - (a.processedAt ?? a.createdAt))[0];
  ensure(rec.level >= 2 && !rec.reverify && approved && (approved.decidedBy === "auto" || approved.decidedBy === "reviewer") &&
    (!approved.account || approved.account.toLowerCase() === account.toLowerCase()) &&
    !approved.result?.error && att.kind === 0 && att.effective >= 2 && att.status === IdentityStatus.ACTIVE &&
    att.cls === SignerClass.PRODUCTION && att.expires > now && !att.pending &&
    claimsRootOf(approved) === att.root.toLowerCase(), "access_denied", 403);
  const index = approved.fields?.idNumberHash;
  ensure(!index || !rec.idHash || index === rec.idHash, "access_denied", 403);
  return { index, expiresAt: att.expires };
}

// Info: (20261222 - Luphia) 正式 L2 逐次讀同一個已確認高度，驗證實際安裝的模組與裝置，禁止回退到原型簽發者或外部 RPC。
export const checkProduction: Checker = async (s, who) => {
  const d = deploymentSnapshot();
  ensure(projectNodeEnabled() && d.deployed && managedRegistry(d) && d.identityRegistry && d.genesisHash === BORG_NODE.genesis &&
    d.chainId === BORG_NODE.chainId, "temporarily_unavailable", 503);
  const node = await inspectNode();
  if (process.env.CALOUD_ENV === "production") ensure(chainWindow(node).ready, "temporarily_unavailable", 503);
  ensure(node.source === "project" && node.status === "ready" && node.height && node.height === node.finalized &&
    node.blockHash, "temporarily_unavailable", 503);
  return qualificationAt(s, who, BigInt(node.height), node.blockHash, d);
};

// Info: (20261222 - Luphia) 由呼叫者固定已核對的區塊。在合成鏈測試相同的狀態讀取，對外路由只使用 checkProduction。
export async function qualificationAt(s: Store, who: Holder, blockNumber: bigint, blockHash: string, d = deploymentSnapshot()) {
  const local = currentDevice(s, who);
  ensure(d.deployed && managedRegistry(d) && d.identityRegistry, "temporarily_unavailable", 503);
  const account = who.account;
  const installed = (module: Address) => publicClient.readContract({
    address: account, abi: cafecaAccountAbi, functionName: "isModuleInstalled", args: [1n, module, "0x"], blockNumber,
  });
  const v2 = !!d.keyring2 && await installed(d.keyring2);
  const keyring = v2 ? d.keyring2 : d.keyring;
  const recovery = v2 ? d.recovery2 : d.recovery;
  const id = s.identities![account.toLowerCase()];
  ensure(keyring && recovery && await installed(recovery) &&
    (v2 || (id.factoryKind !== "v3" && !id.keyring2At && await installed(keyring))), "access_denied", 403);
  // Info: (20261224 - Luphia) 登入和複查均以同一部署與高度核對資格、治理和實際安裝的兩個驗證模組。
  const parent = { address: d.attestation, abi: rotatingAttestationRegistryAbi, blockNumber } as const;
  const [child, governor, signerClass, cards, authority, validator, recoveryModule] = await Promise.all([
    publicClient.readContract({ ...parent, functionName: "identityRegistry" }),
    publicClient.readContract({ address: d.identityRegistry, abi: identityRegistryAbi, functionName: "governance", blockNumber }),
    publicClient.readContract({ ...parent, functionName: "issuerClass" }),
    publicClient.readContract({ address: keyring, abi: keyringValidatorAbi, functionName: "cardIssuerRegistry", blockNumber }),
    publicClient.readContract({ address: recovery, abi: recoveryValidatorAbi, functionName: "authority", blockNumber }),
    publicClient.readContract({ address: recovery, abi: recoveryValidatorAbi, functionName: "keyring", blockNumber }),
    publicClient.readContract({ address: keyring, abi: keyringValidatorAbi, functionName: "recovery", blockNumber }),
  ]);
  ensure(isAddressEqual(child, d.identityRegistry) && isAddressEqual(governor, d.attestation) &&
    signerClass === SignerClass.PRODUCTION && isAddressEqual(cards, d.attestation) && isAddressEqual(authority, d.attestation) &&
    isAddressEqual(validator, keyring) && isAddressEqual(recoveryModule, recovery), "temporarily_unavailable", 503);
  const [a, k, pending, oldPending] = await Promise.all([
    publicClient.readContract({ address: d.identityRegistry, abi: identityRegistryAbi, functionName: "statusOf", args: [account], blockNumber }),
    publicClient.readContract({ address: keyring, abi: keyringValidatorAbi, functionName: "getKey", args: [account, who.keyId], blockNumber }),
    publicClient.readContract({ address: recovery, abi: recoveryValidatorAbi, functionName: "isPending", args: [account], blockNumber }),
    v2 && publicClient.readContract({ address: d.recovery, abi: recoveryValidatorAbi, functionName: "isPending", args: [account], blockNumber }),
  ]);
  ensure(k.keyClass === 1 && k.qx === local.qx.toLowerCase() && k.qy === local.qy.toLowerCase() &&
    k.rpIdHash === local.rpIdHash.toLowerCase(), "access_denied", 403);
  const block = await publicClient.getBlock({ blockNumber });
  ensure(block.hash?.toLowerCase() === blockHash && Math.abs(Date.now() / 1000 - Number(block.timestamp)) <= 60,
    "temporarily_unavailable", 503);
  return checkAttestation(s, who, {
    kind: a[0], effective: a[2], status: a[3], cls: a[9], root: a[10], expires: Number(a[4]), pending: pending || oldPending,
  });
}

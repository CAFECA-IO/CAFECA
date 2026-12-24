import "server-only";
import { join } from "node:path";
import { p256 } from "@noble/curves/p256";
import { keccak256, recoverAddress, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deploymentSnapshot, deploymentTag, type Deployment } from "@/lib/config";
import { nodeStatus } from "../borg-node";
import { canOpenLink } from "../drophere";
import { unlock, vaultKey } from "../federation/vault";
import { localRotationReport } from "./identity-rotation";
import { env } from "../env";
import { backendName, disclosureSigner, kycSigner, pairwiseMac, rehearsalSigners } from "../keys";
import { pkcs11DigestSignerByLabel, pkcs11Extractable, pkcs11MacByLabel } from "../keys-pkcs11";
import { launchGateProblems, productionMode } from "../mode";
import { predictAccount } from "../passkey-auth/identities";
import type { Store } from "../store";
import { checkSlot, controlFor, dataRoot, readControl, regular } from "./control";
import { borgServiceKeys, isBorgServiceKey, serviceKeys, type Material } from "./continuity";
import { activePair, pendingPair } from "./enrollment";
import { descriptor, fingerprint } from "./receiver";
import { requireHistory } from "./history";
import { inspect, readJson, requireEmpty, targetAudit, targetContents, validateStore } from "./inventory";
import {
  check,
  derive,
  issue,
  mac,
  origin,
  paths,
  production,
  project,
  sha,
  type Pair,
  type Paths,
  type Summary,
} from "./model";

// Info: (20261221 - Luphia) 後台指定的 HSM 物件可能與環境變數不同。標籤只存在加密快照，兩端必須取得同一個地址或 MAC。
export async function storedKeyProof(p: Pair, s: Store) {
  const proof: string[] = [];
  if (s.federation || process.env.CAFECA_FEDERATION) {
    try {
      const d = unlock(s, vaultKey(), env.recordSecret());
      check(d.issuer === origin && d.mode === process.env.CAFECA_FEDERATION, "VAULT_UNVERIFIED");
      proof.push("identity-directory", mac(derive(p, "directory"), JSON.stringify(d)));
    } catch {
      check(false, "VAULT_UNVERIFIED");
    }
  }
  // Info: (20261221 - Luphia) 代理、擁有人、通道與操作者參照共同綁定到本次預檢，還原時由接收端重算。
  for (const id of Object.keys(s.agents).sort()) {
    const a = s.agents[id];
    check(p.rehearsalOnly && a.operatorKeyRef && !Object.hasOwn(a, "operatorKey"), "OPERATOR_KEY_IN_STORE");
    proof.push("source-operator", id, a.owner, a.channel ?? "", a.operatorKeyRef);
  }
  const settings = s.borgSettings;
  const refs = settings?.sourceKeyRefs;
  if (refs) {
    // Info: (20261221 - Luphia) 綁定本次核對的公開資料。更換發行者、代送地址或主人合約時必須重新核准預檢。
    check(
      p.rehearsalOnly && !settings.keys && settings.protocol && settings.ownerFactory && s.borgOwners,
      "BORG_REFERENCE_INVALID",
    );
    proof.push("source-borg", refs.secret, refs.issuer, refs.relayer, settings.protocol, settings.ownerFactory);
    for (const id of Object.keys(s.borgOwners).sort()) {
      const o = s.borgOwners[id];
      proof.push(id, o.owner, o.salt, o.factory, o.keyId, o.qx, o.qy, o.rpIdHash);
    }
  }
  for (const role of ["issuer", "relayer", "secret"] as const) {
    const ref = s.borgSettings?.keys?.[role];
    if (!ref) continue;
    check(ref.source === "hsm" && ref.label, "SEALED_BORG_KEY");
    try {
      check(!(await pkcs11Extractable(role === "secret" ? "hmac" : "ec", ref.label)), "KEY_MISMATCH");
      const result =
        role === "secret"
          ? await pkcs11MacByLabel(ref.label).hmacHex("CAFECA migration " + p.id)
          : await pkcs11DigestSignerByLabel(ref.label).address();
      if (role !== "secret" && ref.address) check(ref.address.toLowerCase() === result.toLowerCase(), "KEY_MISMATCH");
      proof.push(role, result);
    } catch {
      check(false, "KEY_MISMATCH");
    }
  }
  return mac(derive(p, "store-check"), JSON.stringify(proof));
}

export async function keyProof(p: Pair, material?: Material) {
  check(!!material === (p.side === "target" && !!p.rehearsalOnly), "KEY_MISSING");
  const values = material ?? process.env;
  const secret = env.sessionSecret();
  const data = material ? material.CAFECA_RECORD_SECRET : env.recordSecret();
  check(data && secret.length >= 24 && data.length >= 24, "KEY_MISSING");
  if (p.side === "target") check(secret !== data, "SESSION_NOT_ROTATED");
  const key = derive(p, "checks");
  try {
    // Info: (20261221 - Luphia) 空白 BORG 金鑰設定不會取代後台封存金鑰，原站保管時不將空值放入送驗封包。
    const wallet = serviceKeys.map((name) => (isBorgServiceKey(name) ? values[name] || null : (values[name] ?? null)));
    const anchor = values.ANCHOR_PRIVATE_KEY ?? values.DEPLOYER_PRIVATE_KEY;
    check(anchor, "KEY_MISSING");
    const msg = "CAFECA migration " + p.id;
    const { signer, disclosure, pairwise } = material
      ? rehearsalSigners(material)
      : { signer: kycSigner(), disclosure: disclosureSigner(), pairwise: pairwiseMac() };
    check(disclosure && pairwise, "KEY_MISSING");
    const pub = await disclosure.publicXY();
    // Info: (20261221 - Luphia) 以受限的離線訊息確認 HSM 私鑰可用。請求端不能指定簽章內容，簽章不寫入報告、不送上鏈。
    const digest = keccak256(toHex(msg));
    check(
      (await recoverAddress({ hash: digest, signature: await signer.signDigest(digest) })) === (await signer.address()),
      "KEY_MISMATCH",
    );
    const signed = await disclosure.signSha256(Buffer.from(msg));
    check(
      p256.verify(signed, Buffer.from(sha(msg), "hex"), new Uint8Array([4, ...pub.x, ...pub.y]), { lowS: false }),
      "KEY_MISMATCH",
    );
    if (backendName() === "pkcs11") {
      for (const [kind, label] of [
        ["ec", process.env.PKCS11_KYC_SIGNER_LABEL],
        ["ec", process.env.PKCS11_DISCLOSURE_LABEL],
        ["hmac", process.env.PKCS11_PAIRWISE_LABEL],
      ] as const)
        check(label && !(await pkcs11Extractable(kind, label)), "KEY_MISMATCH");
    }
    const issuer = process.env.PKCS11_BORG_ISSUER_LABEL;
    const relay = process.env.PKCS11_BORG_RELAYER_LABEL;
    const salt = process.env.PKCS11_BORG_MAC_LABEL;
    const keys = mac(
      key,
      JSON.stringify([
        data,
        values.AGENT_PAIRWISE_KEY || data + ":agent-pairwise",
        wallet,
        anchor,
        await signer.address(),
        Buffer.from(pub.x).toString("hex"),
        Buffer.from(pub.y).toString("hex"),
        await pairwise.hmacHex(msg),
        issuer ? await pkcs11DigestSignerByLabel(issuer).address() : null,
        relay ? await pkcs11DigestSignerByLabel(relay).address() : null,
        salt ? await pkcs11MacByLabel(salt).hmacHex(msg) : null,
      ]),
    );
    return { keys, session: mac(derive(p, "session-check"), secret) };
  } catch {
    check(false, "KEY_MISSING");
  }
}

export function checkReferences(s: Store, d: Deployment, height?: number, material?: Material) {
  if (s.borgSettings?.sourceKeyRefs && material)
    check(
      borgServiceKeys.every((name) => !Object.hasOwn(material, name)),
      "BORG_KEY_CONFLICT",
    );
  check(
    Object.values(s.dropHere ?? {}).every((link) => canOpenLink(link.secret, material?.CAFECA_RECORD_SECRET)),
    "KEY_MISMATCH",
  );
  const tag = deploymentTag(d);
  for (const [account, identity] of Object.entries(s.identities ?? {})) {
    if (!identity.rootKeyId && identity.source === "chain") continue;
    const key = s.identityKeys?.[account]?.[identity.rootKeyId.toLowerCase()];
    const kind = identity.factoryKind;
    const factory = kind === "legacy" ? d.legacyFactory : kind === "v3" ? d.factory3 : d.factory;
    const impl = kind === "legacy" ? d.legacyAccountImpl : d.accountImpl;
    check(
      key && factory && impl && predictAccount(factory, impl, key.qx as Hex, key.qy as Hex).toLowerCase() === account,
      "IDENTITY_MISMATCH",
    );
  }
  const owner = (material ?? process.env).BORG_OWNER_FACTORY || s.borgSettings?.ownerFactory;
  if (s.borgSettings?.ownerFactory)
    check(owner?.toLowerCase() === s.borgSettings.ownerFactory.toLowerCase(), "FACTORY_MISMATCH");
  for (const account of Object.values(s.borgOwners ?? {})) {
    check(
      owner && account.chainId === d.chainId && owner.toLowerCase() === account.factory.toLowerCase(),
      "FACTORY_MISMATCH",
    );
  }
  if (s.identitySync?.deployment) check(s.identitySync.deployment === tag, "DEPLOYMENT_MISMATCH");
  if (s.keyDirectoryDeployment) check(s.keyDirectoryDeployment === tag, "DEPLOYMENT_MISMATCH");
  if (height)
    for (const n of [s.identitySync?.lastBlock, s.keyDirectorySync?.lastBlock]) {
      if (n !== undefined) check(Number.isSafeInteger(n) && n <= height && n >= d.startBlock - 1, "CURSOR_MISMATCH");
    }
}

export function productionGate() {
  check(
    productionMode() &&
      !launchGateProblems().length &&
      backendName() === "pkcs11" &&
      !process.env.CAFECA_ADMIN_SETUP &&
      !process.env.KYC_REVIEW_TOKEN &&
      process.env.CAFECA_ALLOW_NO_BOOTSTRAP === "1" &&
      process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "") === origin,
    "PRODUCTION_GATE",
  );
  check(process.env.CAFECA_RECORD_SECRET && env.sessionSecret() !== env.recordSecret(), "SESSION_NOT_ROTATED");
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "PAYMASTER_SIGNER_KEY",
    "CARD_ISSUER_KEY",
    "VISA_OPERATOR_KEY",
    "MERCHANT_KEY",
    "GUARDIAN_ROOT_KEY",
    "GUARDIAN_SEED",
  ]) {
    const value = process.env[name];
    check(value && /^0x[\da-f]{64}$/i.test(value), "KEY_MISSING");
    if (name !== "GUARDIAN_SEED") {
      try {
        privateKeyToAccount(value as `0x${string}`);
      } catch {
        check(false, "KEY_MISSING");
      }
    }
  }
}

export function cleanTarget(dir: Paths, p: Pair, proposedAudit?: string) {
  const rehearsal = p.rehearsalOnly && p.side === "target";
  check(!proposedAudit || rehearsal, "REHEARSAL_ONLY", 403);
  const retained = rehearsal ? controlFor(p, dir).preservedAudit : undefined;
  check(!retained || !proposedAudit || retained === proposedAudit, "TARGET_AUDIT_CHANGED", 409);
  requireEmpty(dir.original, retained ?? proposedAudit);
  if (!process.env.CAFECA_MIGRATION_MOUNT) check(!deploymentSnapshot().deployed, "TARGET_NOT_EMPTY", 409);
  checkSlot(dir, p);
}

export function diagnoseTarget(dir: Paths, p: Pair) {
  check(p.side === "target" && p.rehearsalOnly, "WRONG_ENVIRONMENT", 403);
  let slot = "EMPTY_OR_OWN";
  try {
    checkSlot(dir, p);
  } catch (e) {
    slot = issue(e);
  }
  const deployment = deploymentSnapshot().deployed;
  try {
    return { slot, deployment, ...targetContents(dir.original), audit: targetAudit(dir.original) };
  } catch (e) {
    return { slot, deployment, error: issue(e) };
  }
}

export async function localReport(dir = paths()) {
  let state = readControl(dir);
  const e = process.env;
  const node = await nodeStatus();
  const errors: string[] = [];
  const site = e.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  const side =
    state?.side ??
    (e.CAFECA_MIGRATION_ROLE === "target" || site === production ? "target" : site === origin ? "source" : "other");
  let p: Pair | undefined;
  let pending: Pair | undefined;
  try {
    const pair = await activePair(dir);
    if (state) state = controlFor(pair, dir);
    p = pair;
  } catch (error) {
    const code = issue(error);
    if (code === "APPROVAL_REQUIRED") {
      pending = await pendingPair(dir);
      state = controlFor(pending, dir);
    }
    errors.push(code);
  }
  if (side === "target") {
    try {
      requireHistory(node, 235);
    } catch (error) {
      errors.push(issue(error));
    }
    if (!state || !["ACTIVE", "COMPLETE", "OPENING"].includes(state.phase)) {
      try {
        requireEmpty(dir.original, p?.rehearsalOnly && p.side === "target" ? state?.preservedAudit : undefined);
      } catch (error) {
        errors.push(issue(error));
      }
    }
  }
  let summary: Summary | undefined;
  let rotation: ReturnType<typeof localRotationReport> | undefined;
  if (side === "source" && (site === origin || p)) {
    try {
      const raw = readJson(join(dir.original, "store.json"));
      validateStore(raw);
      rotation = localRotationReport(raw);
    } catch {
      // Info: (20261222 - Luphia) 獨立盤點失敗時顯示未知，完整預檢仍保留原始錯誤。
    }
    try {
      const inv = inspect(dir.original, Date.now(), deploymentSnapshot(), false, p ?? pending);
      summary = inv.summary;
      checkReferences(inv.store, inv.deployment);
    } catch (error) {
      errors.push(issue(error));
    }
  }
  const readyForProduction = productionMode() && !launchGateProblems().length && backendName() === "pkcs11";
  return {
    project,
    source: origin,
    target: production,
    side,
    environment: e.CALOUD_ENV ?? "host",
    node,
    errors,
    summary,
    readyForProduction,
    rotation,
    paired: !!p,
    rehearsalOnly: !!(p ?? pending)?.rehearsalOnly,
    pendingPin: pending && fingerprint(descriptor(pending)),
    usesLegacySecret: !!(p ?? pending)?.rehearsalOnly && side === "source" && !e.CAFECA_RECORD_SECRET,
    expires: p?.expires ?? pending?.expires,
    id: pending?.id ?? state?.id ?? p?.id,
    phase: state?.phase ?? "PREFLIGHT",
    preflight: !!state?.preflight,
    targetCheck: state?.targetCheck,
    preparedAt: state?.preparedAt,
    started: state?.started,
    retryable: !!state && (!!state.error || Date.now() - state.updated >= 300_000),
    fresh: !!state?.preparedAt && Date.now() - state.preparedAt <= 6 * 3_600_000,
    revision: state?.revision ?? 0,
    updated: state?.updated,
    error: state?.error,
    report: state?.report,
    rehearsal: state?.rehearsal,
    audit: state?.events.slice(-10).map(({ at, phase, action }) => ({ at, phase, action })) ?? [],
    activatedAt: state?.activatedAt,
    hasStore: regular(join(dataRoot(dir), "store.json")),
  };
}
export type Readiness = Awaited<ReturnType<typeof localReport>>;

export const configTag = (deployment: Deployment) => sha(JSON.stringify(deployment));

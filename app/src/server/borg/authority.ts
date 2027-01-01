import "server-only";
import { getAddress, type Hex } from "viem";
import { PILOT_CHAIN } from "@/lib/config";
import type { BorgBinding, BorgPermit } from "@/lib/borg-operations";
import { BORG_NODE } from "../borg-node";
import { websiteBorgSource } from "../activation/directory-material";
import { websiteOnly } from "../activation/website-policy";
import { digestPattern, hashOf, requireCondition as check, station } from "../activation/trust";
import { protocol } from "../activation/program";
import type { Store } from "../store";
import { ownerConfig } from "./config";
import { verifyPermit } from "./permit";

export const grantPin = (s: Store) => s.borgOperations?.certificate ? hashOf(s.borgOperations.certificate.body) : null;
export const revision = (s: Store) => hashOf([grantPin(s), s.borgOperations?.revoked, s.borgOperations?.settings,
  s.borgOperations?.version, s.borgOperations?.autoHold, s.borgSettings]);

// Info: (20270102 - Luphia) 受管網站只能沿用原工廠及同一位管理員的兩把憑證。既有網站政策不構成派送或領獎同意。
export function borgBinding(s: Store): BorgBinding {
  check(websiteOnly(), "BORG_WEBSITE_REQUIRED", 403);
  const source = websiteBorgSource(s);
  const pilot = source.pilot, op = s.activation?.owner, d = op?.decision;
  const cfg = ownerConfig(s.borgSettings ?? {});
  const current = s.activation?.contracts?.current;
  check(pilot?.mining?.claimed && pilot.chainId === PILOT_CHAIN && pilot.genesis === BORG_NODE.genesis &&
    op && d && d.topic === "borg" && d.release === current?.confirmed?.release &&
    d.author === s.activation!.claimed.staff && d.approver === d.author && d.operator === source.operators[0] &&
    d.reviewer === d.operator && d.confirmationKey && d.key !== d.confirmationKey &&
    pilot.credentials.includes(d.key) && pilot.credentials.includes(d.confirmationKey) &&
    d.issued <= d.approved && d.approved < d.expires && digestPattern.test(d.digest) &&
    cfg.chainId.value === PILOT_CHAIN && cfg.protocol.value.toLowerCase() === protocol &&
    cfg.ownerFactory.source === "admin" && cfg.ownerFactory.value === op.factory &&
    /^0x[a-f0-9]{64}$/.test(op.code), "BORG_SITE_CHANGED", 403);
  const site = station();
  return {
    site: hashOf(site), origin: site.origin, chainId: pilot.chainId, genesis: pilot.genesis as Hex,
    factory: getAddress(op.factory), validatorOwner: getAddress(pilot.mining.owner), deployer: getAddress(pilot.wallet.roles.deployer),
    website: hashOf(process.env.CAFECA_WEBSITE_POLICY),
    evidence: hashOf([source.anchor, source.operators, pilot.credentials, current, op, pilot.mining]),
  };
}

export function checkGrantKeys(s: Store, p: BorgPermit) {
  const pilot = websiteBorgSource(s).pilot!;
  const r = pilot.wallet.roles;
  const reserved = [pilot.mining!.sponsor, r.anchor, ...r.members, r.wallet!.kyc, r.wallet!.card, r.wallet!.guardian,
    r.wallet!.relay, r.wallet!.policySigner].map(v => v?.toLowerCase());
  check(!reserved.includes(p.payer.toLowerCase()) && (!p.issuer || !reserved.includes(p.issuer.toLowerCase())) &&
    !["BORG_ISSUER_KEY", "BORG_RELAYER_KEY", "BORG_SECRET", "BORG_ENABLED", "PKCS11_BORG_ISSUER_LABEL",
      "PKCS11_BORG_RELAYER_LABEL", "PKCS11_BORG_MAC_LABEL", "BORG_RELAY_PER_DAY", "BORG_CREDENTIALS_PER_DAY"]
      .some(k => process.env[k]), "BORG_KEY_CONFLICT", 403);
}

export function requirePermit(s: Store, use: "agents" | "income" | "admin") {
  const ops = s.borgOperations;
  check(ops?.certificate && !ops.revoked, "BORG_PERMIT_REQUIRED", 403);
  const p = verifyPermit(ops.certificate, station().custodians, borgBinding(s), ops.certificate.body.previous);
  checkGrantKeys(s, p);
  const refs = s.borgSettings?.keys;
  check(refs?.relayer?.address === p.payer && ops.keyPin === hashOf(refs) &&
    (!p.agents || (refs.issuer?.address === p.issuer && refs.secret)), "BORG_KEYS_CHANGED", 403);
  check(use === "admin" || (use === "agents" ? p.agents : p.seats.length > 0), "BORG_SCOPE_DENIED", 403);
  return p;
}

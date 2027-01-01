import "server-only";
import { dedicated, PILOT_CHAIN } from "@/lib/config";
import { hkdfSync } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { verifyAudit } from "@/server/audit";
import { dataRoot, frozen } from "@/server/data-root";
import { checkFederation } from "@/server/federation/startup";
import { initialize, open, seal } from "@/server/federation/vault";
import { read, type Store } from "@/server/store";
import { operatorFingerprint, signedRelease, trustDigest, type Release } from "./approval";
import { controlRecord } from "./control";
import { confirmDirectory, installDirectory, keyVersion } from "./directory";
import { clearDirectoryMaterial, materialNames, type Materials, publishDirectoryMaterial, withDirectoryMaterial } from "./directory-material";
import { flushEnrollmentAudit } from "./enrollment";
import { pilotOwner, pilotSite, pilotWallet, validatePilot, verifySoloRoster } from "./pilot";
import { type Box, hasSupplyFile, parseSupply, readSupply, saveSupply, type Supply } from "./pilot-file";
import { materials } from "./pilot-transfer";
import { certified, decodeSetting, digestPattern, hashOf, preapprovedKey, requireCondition, station, webDeployment, withinWindow } from "./trust";
import { sharedGenesis } from "./chain-profile";
import { websiteOnly, websitePolicy } from "./website-policy";

// Info: (20261227 - Luphia) 只允許已認領的 Caloud production 試辦站。一般部署、正式 HSM 站及舊容器設定不可混入。
export function supplyEnvironment() {
  const e = process.env;
  requireCondition(e.CALOUD_ENV === "production" && e.CAFECA_PILOT_SUPPLY === "sealed-v1" &&
    pilotSite(station()) && !frozen() && (e.KEY_BACKEND ?? "local") === "local", "PILOT_ENVIRONMENT_REQUIRED", 503);
  const incompatible = [...materialNames, "NEXT_LOGIN_SIGNING_KEY", "DISCLOSURE_SIGNING_KEY", "NEXT_IDENTITY_VAULT_KEY",
    "NEXT_RECORD_SECRET", "KEY_BACKEND_NEXT", "PKCS11_LOGIN_LABEL", "PKCS11_NEXT_LOGIN_LABEL", "PKCS11_DISCLOSURE_LABEL",
    "CAFECA_KEY_VERSION", "CAFECA_FEDERATION", "CAFECA_INSTALL_DIRECTORY", "CAFECA_RELEASE",
    "CAFECA_DEPLOY_WALLET_WRAP", "CAFECA_REWARD_WRAP", "CAFECA_FIRST_GENESIS",
    "CAFECA_PREPARE_STATION", "CAFECA_ADMIN_SETUP", "CAFECA_DEPLOY_WORKER", "CAFECA_WORKER_ANCHOR", "DEPLOYER_PRIVATE_KEY"];
  requireCondition(incompatible.every(k => !e[k]), "PILOT_MIXED_SETTINGS", 503);
}

export function checkSupplyMode() {
  const e = process.env;
  if (!websiteOnly() && !e.CAFECA_PILOT_SUPPLY && !e.CAFECA_PILOT_WRAP_KEY && !hasSupplyFile()) return false;
  supplyEnvironment();
  wrappingSecret();
  return true;
}

export function wrappingSecret() {
  const e = process.env, key = e.CAFECA_PILOT_WRAP_KEY;
  requireCondition(key && /^[a-zA-Z0-9]{32}$/.test(key) && !/^(.)\1+$/.test(key) &&
    !Object.entries(e).some(([name, value]) => name !== "CAFECA_PILOT_WRAP_KEY" && key === value),
  "PILOT_WRAPPING_KEY_REQUIRED", 503);
  return key;
}

export function checkVolumes(s: Store) {
  const c = controlRecord();
  const a = s.activation;
  requireCondition(!lstatSync(join(dataRoot(), "store.json.tmp"), { throwIfNoEntry: false }) &&
    c.claimed && a && c.head === hashOf(s) && a.claimed.serial === c.serial &&
    !!s.federation === !!a.directory?.installed && (!s.federation || a.directory?.supply === "sealed-v1"),
  "PILOT_STATE_MISMATCH", 503);
  return { c, a };
}

export function validateRelease(s: Store, encoded: string) {
  const { c, a } = checkVolumes(s);
  requireCondition(!a.recovery?.active, "PILOT_RECOVERY_PENDING", 503);
  const r = signedRelease(c.anchor, encoded);
  const staff = s.staff?.[a.claimed.staff];
  requireCondition(Buffer.from(JSON.stringify(decodeSetting(encoded))).toString("base64url") === encoded,
    "PILOT_RELEASE_ENCODING", 503);
  requireCondition(r.pilot && r.pilot.scopes.length === 1 && r.pilot.scopes[0] === "openid" &&
    staff && operatorFingerprint(staff) === r.operators[0], "PILOT_ROSTER_CHANGED", 503);
  verifySoloRoster(s, r, staff);
  return r;
}

// Info: (20261227 - Luphia) 沿用既有 AES-GCM 封裝。站台錨包括專案、用途、世代與兩卷標記。變更已簽署的發布或版本時須重新封裝。
function bound<T>(secret: string, anchor: string, grant: string, box: Pick<Box, "keys" | "version">,
  action: (context: string, key: Buffer) => T) {
  const key = Buffer.from(hkdfSync("sha256", secret, Buffer.from(anchor, "hex"), "CAFECA/pilot-supply/v1", 32));
  const context = JSON.stringify(["pilot-supply", 1, anchor, hashOf(grant), box.version, box.keys]);
  try { return action(context, key); } finally { key.fill(0); }
}

export function wrap(secret: string, anchor: string, grant: string, version: string, keys: string, value: Materials): Box {
  const ciphertext = bound(secret, anchor, grant, { keys, version }, (context, key) => seal(materials(value), context, key));
  return { keys, version, ciphertext };
}

export function unwrap(secret: string, anchor: string, packet: Supply) {
  const { box } = packet;
  requireCondition(box, "PILOT_MATERIAL_MISSING", 503);
  return bound(secret, anchor, packet.release, box, (context, key) => materials(open(box.ciphertext, context, key)));
}

// Info: (20261227 - Luphia) 安裝前只在副本試讀。已安裝時僅解開原目錄，不能產生空目錄或替換人員。
export async function verifyMaterial(s: Store, box: Box, value: Materials) {
  const d = s.activation?.directory;
  requireCondition(d && d.keys === box.keys && !!d.installed === !!s.federation, "PILOT_VERSION_CHANGED", 503);
  const source = Object.freeze({ ...value, CAFECA_KEY_VERSION: box.version });
  const old = process.env.CAFECA_FEDERATION;
  try {
    process.env.CAFECA_FEDERATION = "private";
    await withDirectoryMaterial(source, async () => {
      requireCondition(await keyVersion() === box.keys, "PILOT_VERSION_CHANGED", 503);
      const copy = structuredClone(s);
      if (!d.installed) await initialize(copy, "private");
      await checkFederation(copy);
      // Info: (20261227 - Luphia) 已核發的授權與目錄使用同一把保管庫金鑰。復原時逐筆核對來源和期限綁定，不能丟棄失敗項目。
      for (const [id, row] of Object.entries(copy.federationGrants ?? {})) {
        const [exp, encrypted, extra] = row.split(".");
        requireCondition(digestPattern.test(id) && /^[1-9]\d{0,14}$/.test(exp) && encrypted && extra === undefined,
          "PILOT_GRANT_INVALID", 503);
        open(encrypted, id + "." + exp);
      }
    });
    return source;
  } finally {
    if (old === undefined) delete process.env.CAFECA_FEDERATION;
    else process.env.CAFECA_FEDERATION = old;
  }
}

export async function checkSupplyAudit() {
  const a = await verifyAudit();
  requireCondition(a.ok && a.count, "AUDIT_CHANGED", 503);
  return a;
}

// Info: (20261230 - Luphia) 日常網站更新只能讀取已安裝的目錄。未完成的安裝、換鏈、部署和權限變更仍走各自的核准流程。
function checkWebsite(s: Store, packet: Supply, previous: string) {
  const { a, c } = checkVolumes(s);
  const { source, policy } = websitePolicy(packet, previous);
  const member = s.staff?.[a.claimed.staff];
  const current = a.contracts?.current, owner = a.owner;
  const p = source.pilot;
  for (const role of ["CONTRACT", "WORKER", "ACCEPTANCE"] as const) preapprovedKey(role);
  requireCondition(policy.anchor === c.anchor && policy.trust === trustDigest() && p?.mining?.claimed &&
    member && operatorFingerprint(member) === source.operators[0] && a.directory?.installed &&
    a.directory.keys === packet.box?.keys && current?.confirmed && owner && !a.recovery?.active &&
    current.deployment.genesisHash === policy.genesis && current.confirmed.release === current.decision.release &&
    owner.decision.release === current.confirmed.release && !Object.keys(a.pending ?? {}).length &&
    (!a.order || (a.order.request.body.plan.kind === "owner" && owner.decision.release === a.order.decision.release &&
      owner.decision.approved >= a.order.decision.approved)), "WEBSITE_STATE_CHANGED", 503);
  verifySoloRoster(s, source, member);
  validatePilot(p, station(), source);
  pilotWallet(p, current.deployment, current.manifest.body.roles);
  pilotOwner(p, owner.factory);
  return { policy, source };
}

// Info: (20261231 - Luphia) 網站可延續已確認的合約與名冊。只保留核對用的公開資料，原發布和派送委派不會重新生效。
function websiteStateCheck(initial: Store, source: Release, previous: string) {
  const pin = (s: Store) => {
    const a = s.activation;
    return hashOf([a?.claimed, a?.directory, a?.contracts?.current, a?.owner, a?.order, a?.pilotPlans, a?.pilotClients]);
  };
  const expected = pin(initial);
  return (s: Store) => {
    const a = s.activation, member = a && s.staff?.[a.claimed.staff];
    const current = a?.contracts?.current, d = current?.decision, pins = source.pilot?.credentials;
    if (!a || !member || !s.federation || frozen() || a.recovery?.active || Object.keys(a.pending ?? {}).length ||
        !current || current.manifest.body.anchor !== source.anchor || !d || d.author !== member.id || d.approver !== member.id ||
        d.operator !== source.operators[0] || d.reviewer !== d.operator || !d.confirmationKey || d.key === d.confirmationKey ||
        !pins?.includes(d.key) || !pins.includes(d.confirmationKey) ||
        operatorFingerprint(member) !== source.operators[0] || trustDigest() !== source.trust || pin(s) !== expected ||
        readSupply().previous !== previous) return false;
    verifySoloRoster(s, source, member);
    return true;
  };
}

async function activateWebsite(s: Store, packet: Supply, previous: string, secret: string) {
  const { policy, source: approved } = checkWebsite(s, packet, previous);
  requireCondition(packet.box, "PILOT_MATERIAL_MISSING", 503);
  await checkSupplyAudit();
  const source = await verifyMaterial(s, packet.box, unwrap(secret, policy.anchor, packet));
  process.env.CAFECA_FEDERATION = "private";
  await withDirectoryMaterial(source, async () => {
    const latest = await read();
    await confirmDirectory(latest);
    await checkFederation(latest);
    await checkSupplyAudit();
    requireCondition(readSupply().previous === previous && hashOf(checkWebsite(latest, packet, previous).policy) === hashOf(policy),
      "PILOT_FILE_CHANGED", 503);
  });
  const valid = websiteStateCheck(s, approved, previous);
  publishDirectoryMaterial(source, policy.expires ?? Number.POSITIVE_INFINITY,
    policy.scope === "pilot-registration" ? valid : undefined, current => {
      requireCondition(valid(current), "BORG_SITE_CHANGED", 403);
      return approved;
    });
}

// Info: (20261227 - Luphia) 先檢查雙簽與冷啟動的原卷，讀回成功後才提供材料。首次安裝票只在同一操作完成且稽核落盤後移除。
async function activate(s: Store, r: Release, packet: Supply, previous: string, secret: string) {
  const { box, ticket } = packet;
  const installed = !!s.activation?.directory?.installed;
  requireCondition(box || (!installed && !ticket), "PILOT_MATERIAL_MISSING", 503);
  const source = box && await verifyMaterial(s, box, unwrap(secret, r.anchor, packet));
  requireCondition(readSupply().previous === previous && r.expires > Date.now(), "PILOT_FILE_CHANGED", 503);
  process.env.CAFECA_RELEASE = packet.release;
  if (!installed && !ticket) return;
  requireCondition(source, "PILOT_MATERIAL_MISSING", 503);
  process.env.CAFECA_FEDERATION = "private";
  await withDirectoryMaterial(source, async () => {
    if (ticket) await installDirectory(ticket);
    await confirmDirectory(await read());
    await flushEnrollmentAudit();
    const actual = await read();
    validateRelease(actual, packet.release);
    await checkFederation(actual);
    await checkSupplyAudit();
  });
  if (ticket) saveSupply({ ...packet, ticket: null }, previous);
  else requireCondition(readSupply().previous === previous, "PILOT_FILE_CHANGED", 503);
  publishDirectoryMaterial(source, r.expires);
}

// Info: (20261228 - Luphia) 既有領獎站換成網頁部署時固定原創世、兩張計畫和原名冊，只能補入已核對的領獎交易。
export function webUpgrade(prior: Release, next?: Release) {
  const p = prior.pilot;
  if (!webDeployment() || prior.trust !== trustDigest(false) || p?.chainId !== PILOT_CHAIN ||
    !p.mining || p.mining.claimed || prior.commit !== process.env.CAFECA_PREVIOUS_COMMIT ||
    p.genesis !== process.env.CAFECA_PREVIOUS_GENESIS || !/^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.genesis) ||
    p.genesis === sharedGenesis) return false;
  if (!next) return true;
  const candidate = next.pilot;
  if (!candidate?.mining?.claimed) return false;
  const { claimed, ...existing } = candidate.mining;
  return /^0x(?!0{64}$)[0-9a-f]{64}$/.test(claimed) && next.trust === trustDigest() &&
    hashOf(next.operators) === hashOf(prior.operators) && hashOf({ ...candidate, mining: existing }) === hashOf(p);
}

// Info: (20261228 - Luphia) 只在保管人已核對的舊封裝尚未換版時宣告停寫。不能用舊授權解封、啟用登入或核准工單。
export function pendingChainReview(s: Store, packet: Supply, previous: string | null, next?: Release) {
  if (!dedicated || !previous || previous !== process.env.CAFECA_PREVIOUS_SUPPLY) return false;
  const site = station();
  const prior = certified<Release>("pilot-release", decodeSetting(packet.release), site.custodians);
  const { a, c } = checkVolumes(s);
  const member = s.staff?.[a.claimed.staff];
  const p = prior.pilot;
  const shared = p?.chainId === 28222 && p.genesis === sharedGenesis && !p.callbacks.length &&
    !process.env.CAFECA_PREVIOUS_GENESIS && !process.env.CAFECA_PREVIOUS_COMMIT;
  // Info: (20261228 - Luphia) 換創世只限尚未開放的專用試辦站。對照上一份雙簽與卷內原檔，保留原管理員、回呼及核准公鑰。
  const restarting = p?.chainId === PILOT_CHAIN && !p.mining && prior.trust === trustDigest() &&
    prior.commit === process.env.CAFECA_PREVIOUS_COMMIT && p.genesis === process.env.CAFECA_PREVIOUS_GENESIS &&
    /^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.genesis) && p.genesis !== sharedGenesis &&
    (!next || (next.pilot?.mining && next.pilot.genesis !== p.genesis &&
      hashOf(next.pilot.callbacks) === hashOf(p.callbacks) && hashOf(next.pilot.credentials) === hashOf(p.credentials) &&
      next.pilot.wallet.roles.deployer.toLowerCase() !== p.wallet.roles.deployer.toLowerCase()));
  // Info: (20261229 - Luphia) 已開站的同鏈換版只在冷啟動時回報停寫，不核准換鏈、信任變更或舊工單派送。
  const renewal = !next && webDeployment() && prior.trust === trustDigest() &&
    prior.commit === process.env.CAFECA_PREVIOUS_COMMIT && p?.chainId === PILOT_CHAIN &&
    p.genesis === process.env.CAFECA_PREVIOUS_GENESIS && /^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.genesis) &&
    p.genesis !== sharedGenesis && /^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.mining?.claimed ?? "") &&
    (!a.order || (a.order.request.body.plan.kind === "owner" && a.contracts?.current.confirmed && a.owner &&
      a.owner.decision.release === a.order.decision.release && a.owner.decision.approved >= a.order.decision.approved));
  const unopened = !a.order && !a.privacy && !a.pilotCohort && !a.pilotClients &&
    !Object.keys(s.relyingParties ?? {}).length && !Object.keys(s.identityKeys ?? {}).length &&
    !a.contracts && !a.owner && !a.pilotPlans && !Object.keys(s.identities ?? {}).length &&
    !Object.keys(s.keyDirectory ?? {}).length && !Object.keys(s.borgOwners ?? {}).length;
  requireCondition(prior.anchor === c.anchor && prior.commit !== process.env.CALOUD_COMMIT &&
    prior.isolation === "synthetic-only" && withinWindow(prior.issued, prior.expires, 7 * 86400000) &&
    p?.origin === site.origin && p.project === site.project && p.scopes.join(" ") === "openid" &&
    (renewal || (unopened && (webDeployment() ? webUpgrade(prior, next) : shared || restarting))) &&
    prior.operators.length === 1 && member && operatorFingerprint(member) === prior.operators[0] &&
    a.directory?.installed && packet.box?.keys === a.directory.keys && !packet.ticket &&
    !a.audit?.length && !Object.keys(a.pending ?? {}).length, "PILOT_TRANSITION_INVALID", 503);
  verifySoloRoster(s, prior, member);
  return true;
}

export async function startPilotSupply() {
  const e = process.env;
  clearDirectoryMaterial();
  delete e.CAFECA_AWAITING_CHAIN;
  try {
    if (!checkSupplyMode()) return "standard";
    const secret = wrappingSecret();
    const s = await read();
    checkVolumes(s);
    const { data, previous } = readSupply();
    if (websiteOnly()) {
      requireCondition(data && previous, "PILOT_MATERIAL_MISSING", 503);
      await activateWebsite(s, parseSupply(data), previous, secret);
      return "website";
    }
    if (s.activation?.recovery?.active) return "recovery";
    requireCondition(!e.CAFECA_ADMIN_RECOVERY, "PILOT_RECOVERY_PENDING", 503);
    if (!data) {
      requireCondition(!s.activation?.directory && !s.federation, "PILOT_MATERIAL_MISSING", 503);
      return "waiting";
    }
    const packet = parseSupply(data);
    if (pendingChainReview(s, packet, previous)) {
      await checkSupplyAudit();
      e.CAFECA_STORAGE_LOCKED = "1";
      e.CAFECA_AWAITING_CHAIN = "1";
      return "chain-review";
    }
    const r = validateRelease(s, packet.release);
    await checkSupplyAudit();
    await activate(s, r, packet, previous!, secret);
    return s.federation || packet.ticket ? "ready" : "waiting";
  } catch (error) {
    clearDirectoryMaterial();
    delete e.CAFECA_FEDERATION;
    delete e.CAFECA_RELEASE;
    e.CAFECA_STORAGE_LOCKED = "1";
    throw error;
  } finally { delete e.CAFECA_PILOT_WRAP_KEY; }
}

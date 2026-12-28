import "server-only";
import { read, type Store } from "@/server/store";
import { decisionValid, pilotRequestState, type Release } from "./approval";
import { emptyForOpening } from "./control";
import { checkInstallation, keyVersion } from "./directory";
import { withDirectoryMaterial } from "./directory-material";
import { parseSupply, readSupply, saveSupply, type Supply } from "./pilot-file";
import { checkSupplyAudit, checkVolumes, pendingChainReview, supplyEnvironment, unwrap, validateRelease, verifyMaterial, wrap, wrappingSecret } from "./pilot-supply";
import { materials, receiveOnce } from "./pilot-transfer";
import { testerTags } from "./private";
import { certified, decodeSetting, digestPattern, exact, hashOf, requireCondition, station, webDeployment } from "./trust";
import { deviceList } from "./web-mandate";

export type Exchange = (challenge: string, fingerprint: string) => Promise<string>;
type Pin = string | null;
type Action = "grant" | "provision" | "recover" | "arm";

export async function supplyRoster(web = false) {
  supplyEnvironment();
  requireCondition(process.env.CAFECA_MAINTENANCE_REVIEW === "1", "MAINTENANCE_ONLY");
  const s = await read();
  const audit = await checkSupplyAudit();
  const { a, c } = checkVolumes(s);
  const actor = s.staff?.[a.claimed.staff];
  requireCondition(actor && !a.audit?.length, "PILOT_ROSTER_CHANGED");
  const { request } = pilotRequestState(s, actor, station(), c, audit.ok);
  requireCondition(request, "PILOT_ROSTER_CHANGED");
  if (web) {
    requireCondition(webDeployment() && request.operators.length === 1, "WEB_OPERATOR");
    return { operator: request.operators[0], devices: deviceList(actor) };
  }
  return request;
}

// Info: (20261227 - Luphia) 操作人只取得核對用摘要。封裝檔遺失或損壞時仍能查詢原本的已安裝版本，不自動覆寫。
export async function supplyStatus() {
  supplyEnvironment();
  const s = await read();
  const { c, a } = checkVolumes(s);
  const { data, previous } = readSupply();
  const d = a.directory;
  const state = { anchor: c.anchor, previous, installed: !!d?.installed, keys: d?.keys ?? null };
  if (!data) return { ...state, status: "ABSENT" as const };
  try {
    const p = parseSupply(data);
    const r = validateRelease(s, p.release);
    return { ...state, status: "PUBLIC_CHECKED" as const, release: hashOf(r), expires: r.expires,
      version: p.box?.version ?? null, armed: !!p.ticket };
  } catch { return { ...state, status: "REVIEW_REQUIRED" as const }; }
}

export async function offlineDigest(input: unknown) {
  exact(input, "version materials");
  const { version } = input;
  requireCondition(typeof version === "string" && /^[\w.-]{1,80}$/.test(version), "PILOT_VERSION_REQUIRED");
  const source = { ...materials(input.materials), CAFECA_KEY_VERSION: version };
  return { version, keys: await withDirectoryMaterial(source, keyVersion) };
}

// Info: (20261227 - Luphia) 供停寫副本及隔離還原驗證使用。兩卷均可唯讀，不能安裝、消耗票據或啟動背景服務。
async function inspectSupply() {
  supplyEnvironment();
  const { data, previous } = readSupply();
  requireCondition(data && !process.env.CAFECA_ADMIN_RECOVERY, "PILOT_PACKET_REQUIRED");
  const packet = parseSupply(data);
  const s = await read();
  const r = validateRelease(s, packet.release);
  const { box, ticket } = packet;
  requireCondition(box && !s.activation?.audit?.length, "PILOT_MATERIAL_MISSING", 503);
  const original = await checkSupplyAudit();
  const source = await verifyMaterial(s, box, unwrap(wrappingSecret(), r.anchor, packet));
  const d = s.activation!.directory!;
  if (!d.installed) beforeInstall(s, r, d.keys);
  if (ticket) await checkInstallation(s, ticket, r);
  const audit = await checkSupplyAudit();
  const { c } = checkVolumes(s);
  requireCondition(audit.head === original.head && previous === readSupply().previous && r.expires > Date.now(),
    "PILOT_STATE_CHANGED", 409);
  const report = { status: "MATERIAL_CHECKED", previous, anchor: r.anchor, release: hashOf(r), keys: box.keys,
    version: box.version, operation: d.decision.id, installed: !!d.installed, armed: !!ticket, snapshot: c.head,
    audit: audit.head, count: audit.count };
  return { report, s, r, source };
}

export async function checkPilotCopy() {
  return (await inspectSupply()).report;
}

export async function sealedTesters(list: unknown) {
  requireCondition(process.env.CAFECA_MAINTENANCE_REVIEW === "1", "MAINTENANCE_ONLY");
  const { report, s, r, source } = await inspectSupply();
  const current = s.activation?.contracts?.current;
  requireCondition(report.installed && !report.armed && current?.confirmed?.release === hashOf(r), "READBACK_REQUIRED");
  decisionValid(s, current.decision, r);
  return withDirectoryMaterial(source, async () => testerTags(list, current.deployment));
}

function beforeInstall(s: Store, r: Release, keys: string) {
  const d = s.activation?.directory;
  requireCondition(d && !d.installed && !s.federation && d.keys === keys && emptyForOpening(s, true) &&
    d.decision.topic === "directory" && d.decision.candidate === hashOf({ keys }) &&
    d.decision.approved <= Date.now() && d.decision.approved + 86_400_000 > Date.now(),
  "PILOT_APPROVAL_REQUIRED", 409);
  decisionValid(s, d.decision, r);
}

function pin(input: unknown, action: Action) {
  exact(input, action === "arm" ? "previous ticket" : action === "grant" ?
    "previous release" : "previous release version keys");
  const { previous } = input;
  requireCondition(previous === null || (typeof previous === "string" && digestPattern.test(previous)), "PILOT_PIN_REQUIRED");
  const current = readSupply();
  requireCondition(previous === current.previous, "PILOT_FILE_CHANGED", 409);
  return { input, previous, data: current.data };
}

function reissue(s: Store, prior: Supply, previous: Pin, r: Release, damaged = false) {
  let old: Release;
  try { old = certified<Release>("pilot-release", decodeSetting(prior.release), station().custodians); }
  catch (error) {
    if (damaged) return;
    throw error;
  }
  requireCondition(old.anchor === r.anchor && Number.isSafeInteger(old.issued) && r.issued > old.issued,
    "PILOT_REISSUE_REQUIRED", 409);
  if (webDeployment() && old.trust !== r.trust) {
    requireCondition(!damaged && pendingChainReview(s, prior, previous, r), "PILOT_TRANSITION_INVALID", 409);
    return;
  }
  if (old.pilot?.genesis !== r.pilot?.genesis || old.pilot?.chainId !== r.pilot?.chainId) {
    requireCondition(!damaged && pendingChainReview(s, prior, previous, r), "PILOT_TRANSITION_INVALID", 409);
  }
}

// Info: (20261227 - Luphia) 儲存前再次讀兩卷及稽核鏈，避免在離線交接期間把舊核准寫到變動過的站台。
async function commit(s: Store, packet: Supply, previous: Pin, check: (current: Store, r: Release) => Promise<void>) {
  supplyEnvironment();
  const audit = await checkSupplyAudit();
  const current = await read();
  const r = validateRelease(current, packet.release);
  requireCondition(hashOf(current) === hashOf(s) && !current.activation?.audit?.length &&
    !process.env.CAFECA_ADMIN_RECOVERY, "PILOT_STATE_CHANGED", 409);
  await check(current, r);
  requireCondition((await checkSupplyAudit()).head === audit.head, "AUDIT_CHANGED", 503);
  checkVolumes(current);
  requireCondition(r.expires > Date.now(), "RELEASE_UNVERIFIED", 503);
  const digest = saveSupply(packet, previous);
  return { status: packet.ticket ? "TICKET_STAGED" : packet.box ? "SEALED" : "GRANT_STAGED",
    previous: digest, release: hashOf(r), installed: !!current.activation?.directory?.installed };
}

async function checkBox(s: Store, packet: Supply, secret: string) {
  const { c } = checkVolumes(s);
  if (packet.box) await verifyMaterial(s, packet.box, unwrap(secret, c.anchor, packet));
}

export async function provisionPilot(action: Action, raw: unknown, exchange?: Exchange) {
  supplyEnvironment();
  requireCondition(["grant", "provision", "recover", "arm"].includes(action) &&
    !process.env.CAFECA_ADMIN_RECOVERY, "PILOT_COMMAND_INVALID");
  const { input, previous, data } = pin(raw, action);
  const s = await read();
  const d = s.activation?.directory;
  requireCondition(!s.activation?.audit?.length, "PILOT_AUDIT_PENDING", 409);
  await checkSupplyAudit();
  if (action === "arm") {
    requireCondition(data && d && !d.installed && typeof input.ticket === "string", "PILOT_PACKET_REQUIRED");
    const packet = parseSupply(data);
    requireCondition(packet.box?.keys === d.keys && packet.ticket !== input.ticket, "PILOT_VERSION_CHANGED", 409);
    const ticket = input.ticket;
    return commit(s, { ...packet, ticket }, previous, async (current, grant) => {
      beforeInstall(current, grant, d.keys);
      requireCondition(await checkInstallation(current, ticket, grant), "PILOT_ALREADY_INSTALLED", 409);
    });
  }
  const { release, keys, version } = input;
  requireCondition(typeof release === "string", "PILOT_RELEASE_REQUIRED");
  const r = validateRelease(s, release);
  const secret = wrappingSecret();
  const packet: Supply = { v: 1, release, box: null, ticket: null };
  if (action === "grant") {
    const prior = data && parseSupply(data);
    requireCondition(!d?.installed || prior?.box, "PILOT_RECOVERY_REQUIRED", 409);
    if (prior) {
      reissue(s, prior, previous, r);
      if (prior.box) {
        const { version, keys } = prior.box;
        packet.box = wrap(secret, r.anchor, release, version, keys, unwrap(secret, r.anchor, prior));
      }
    }
    return commit(s, packet, previous, current => checkBox(current, packet, secret));
  }
  requireCondition(exchange && typeof version === "string" && typeof keys === "string" && d?.keys === keys,
    "PILOT_DELIVERY_INVALID");
  if (action === "provision") {
    const prior = data && parseSupply(data);
    requireCondition(prior && prior.release === release && !prior.box && !prior.ticket, "PILOT_GRANT_REQUIRED", 409);
    beforeInstall(s, r, keys);
  } else {
    requireCondition(d.installed && d.supply === "sealed-v1" && s.federation, "PILOT_DIRECTORY_REQUIRED", 409);
    if (data) {
      let prior: Supply | undefined;
      try { prior = parseSupply(data); } catch { /* Info: (20261227 - Luphia) 只在已認領的原目錄允許以檔案摘要復原損壞的封裝。 */ }
      if (prior && prior.release !== release) reissue(s, prior, previous, r, true);
    }
  }
  const receive = await receiveOnce({ action, anchor: r.anchor, release: hashOf(r), keys, version });
  const value = await receive.accept(await exchange(receive.challenge, receive.fingerprint));
  packet.box = wrap(secret, r.anchor, release, version, keys, value);
  return commit(s, packet, previous, async (current, grant) => {
    await checkBox(current, packet, secret);
    if (action === "provision") beforeInstall(current, grant, keys);
  });
}

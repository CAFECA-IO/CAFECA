import { lstatSync, readFileSync } from "node:fs";
import type { Hex } from "viem";
import { verifyAudit } from "../src/server/audit";
import { BORG_NODE } from "../src/server/borg-node";
import { read } from "../src/server/store";
import { decisionValid, operatorFingerprint, personalRequestState, release, signedRelease } from "../src/server/activation/approval";
import { controlRecord } from "../src/server/activation/control";
import { inspectAt, projectReader } from "../src/server/activation/contract-chain";
import { address, components, deployment, validateRoles, verifyArtifact } from "../src/server/activation/contract-policy";
import { finalized, hexDigest, verifyOwnerAt } from "../src/server/activation/contracts";
import { preflight, verifiedOrder, type WorkOrder } from "../src/server/activation/deployment";
import { keyVersion } from "../src/server/activation/directory";
import { pilotOrder, pilotOwner, pilotWallet } from "../src/server/activation/pilot";
import { testerTags } from "../src/server/activation/private";
import { program, protocol } from "../src/server/activation/program";
import { reconcile } from "../src/server/activation/reconciliation";
import { unsignedBatch, verifyRaw } from "../src/server/activation/transactions";
import { digestPattern, exact, hashOf, publicWorkerEnvironment, requireCondition, station, webDeployment } from "../src/server/activation/trust";

const [cmd, ...args] = process.argv.slice(2);
function file(path: string, confidential = false) {
  const s = lstatSync(path);
  requireCondition(s.isFile() && s.size <= 2_097_152 && s.nlink === 1 &&
    (!confidential || (!(s.mode & 0o077) && s.uid === process.getuid?.())), "INPUT_FILE_INVALID");
  return JSON.parse(readFileSync(path, "utf8"));
}

// Info: (20261225 - Luphia) 公開鏈上證據必須由同一專案的唯讀端產生。這個程序不需要業務卷或站台簽署金鑰。
function context() {
  const anchor = process.env.CAFECA_WORKER_ANCHOR;
  requireCondition(!webDeployment() && anchor && digestPattern.test(anchor) && process.env.CAFECA_BORG_NODE === "1" &&
    publicWorkerEnvironment(),
  "READ_ONLY_ENV_REQUIRED");
  const r = signedRelease(anchor);
  return { anchor, r, release: hashOf(r) };
}

async function prepare() {
  const { anchor, r, release } = context();
  // Info: (20261228 - Luphia) 首次工單由雙簽授權中的固定計畫生成。已送出交易的續作仍需逐筆對帳。
  const initial = cmd === "planned" && r.pilot && (args[0] === "wallet" || args[0] === "owner");
  if (cmd === "planned") requireCondition(initial, "PILOT_ORIGINAL_PLANS_REQUIRED");
  const input = initial ? { revision: args[0] === "wallet" ? 0 : 1, plan: r.pilot![args[0] as "wallet" | "owner"], completed: [] } :
    file(args[0]);
  const revision = input.revision;
  const issued = Date.now(), expires = Math.min(issued + 3_600_000, r.expires);
  requireCondition(Number.isSafeInteger(revision) && revision >= 0, "REVISION_REQUIRED");
  const head = await finalized();
  const block = head.height, blockHash = head.hash;
  const client = projectReader();
  if (cmd === "contracts") {
    exact(input, r.pilot ? "revision receipts" : "revision deployment roles");
    const receipts = r.pilot && await reconcile(client, r.pilot, "wallet", input.receipts, head);
    const source = r.pilot && receipts ? { ...program(r.pilot.wallet, r.pilot.chainId).wallet,
      chainId: r.pilot.chainId, genesisHash: r.pilot.genesis, startBlock: receipts.first } : input.deployment;
    const d = deployment(source, BORG_NODE.chainId);
    requireCondition(d.genesisHash === BORG_NODE.genesis && d.startBlock <= block, "WRONG_CHAIN");
    const roles = validateRoles(r.pilot?.wallet.roles ?? input.roles, d.deployed, !!(d.cafecaAnchor || d.auditAnchor), components(d).map(k => d[k]!));
    if (r.pilot) pilotWallet(r.pilot, d, roles);
    const { code, events, walletVector } = await inspectAt(client, d, roles, BigInt(block), blockHash);
    return { anchor, release, revision, block, blockHash, issued, expires, deployment: d, roles, code, events, walletVector, ...(receipts && { receipts }) };
  }
  if (cmd === "owner") {
    exact(input, r.pilot ? "revision receipts previous" : "revision factory previous");
    const receipts = r.pilot && await reconcile(client, r.pilot, "owner", input.receipts, head);
    const factory = r.pilot ? program(r.pilot.owner, r.pilot.chainId).ownerFactory : input.factory;
    const { previous } = input;
    requireCondition(address(factory) && (previous === null || address(previous)));
    if (r.pilot) pilotOwner(r.pilot, factory);
    const runtime = await client.getCode({ address: factory, blockNumber: BigInt(block) });
    requireCondition(runtime);
    const code = verifyArtifact("CafecaBorgOwnerFactory", runtime, { protocol });
    await verifyOwnerAt({ factory, code }, head);
    return { anchor, release, revision, block, blockHash, issued, expires, factory, code, protocol, previous, ...(receipts && { receipts }) };
  }
  exact(input, "revision plan completed");
  const { chainId, genesis } = BORG_NODE;
  const built = program(input.plan, chainId);
  if (r.pilot) pilotOrder(r.pilot, built, revision);
  const { completed } = input;
  requireCondition(Array.isArray(completed) && completed.every(hexDigest) && new Set(completed).size === completed.length &&
    completed.length < built.steps.length, "RECONCILE_RECEIPTS");
  await preflight(client, built, completed, block, chainId);
  return { anchor, release, revision, chainId, genesis, issued, expires, plan: built.plan, digest: built.digest, completed };
}

async function signing() {
  const { anchor, r, release } = context();
  const order = file(args[0]) as WorkOrder;
  const { built, b, d } = verifiedOrder(order, r);
  const steps = built.steps.slice(b.completed.length);
  if (cmd === "calls" && args.length === 1) return { order: hashOf(order), digest: built.digest, steps };
  // Info: (20261228 - Luphia) 工單與決議核對後才能請求隔離簽署。取得簽署結果後，另以交易雜湊核准派送。
  if (cmd === "managed-sign") {
    requireCondition(r.pilot?.mining, "MANAGED_SIGNER_REQUIRED");
    const issued = Date.now(), expires = Math.min(r.expires, b.expires, d.expires, issued + 300_000);
    requireCondition(expires > issued, "SIGNATURE_EXPIRED");
    return { order: hashOf(order), anchor, release, issued, expires };
  }
  const signed = file(args[1], true);
  if (cmd === "transactions") return unsignedBatch(built, b.completed.length, b.chainId, signed);
  requireCondition(Array.isArray(signed) && signed.length === steps.length, "SIGNED_ORDER_CHANGED");
  const hashes: Hex[] = [];
  for (const [i, raw] of signed.entries()) hashes.push(await verifyRaw(built, b.completed.length + i, b.chainId, raw));
  const issued = Date.now(), expires = Math.min(r.expires, b.expires, d.expires, issued + 300_000);
  requireCondition(expires > issued);
  return { order: hashOf(order), anchor, release, issued, expires, hashes };
}

// Info: (20261225 - Luphia) 卷與金鑰檢查只可在隔離維護環境跑。只列摘要，不輸出帳戶、存取代碼或任何密鑰。
async function inspect() {
  requireCondition(process.env.CALOUD_ENV !== "verify");
  if (["contracts", "owner", "deployment", "planned"].includes(cmd) && args.length === 1) return prepare();
  if ((["calls", "managed-sign"].includes(cmd) && args.length === 1) || (["transactions", "dispatch"].includes(cmd) && args.length === 2))
    return signing();
  requireCondition(process.env.CAFECA_MAINTENANCE_REVIEW === "1", "MAINTENANCE_ONLY");
  const site = station();
  if (cmd === "web-roster" && args.length <= 1) {
    const s = await read(), record = controlRecord();
    const matches = Object.values(s.staff ?? {}).filter(actor => actor.active && actor.roles.includes("admin") &&
      (!args.length || args[0] === operatorFingerprint(actor)));
    requireCondition(webDeployment() && matches.length === 1 && record.head === hashOf(s) &&
      !s.activation?.audit?.length, "WEB_OPERATOR");
    const request = personalRequestState(s, matches[0], site, record, (await verifyAudit()).ok);
    requireCondition(request, "WEB_OPERATOR");
    return request;
  }
  if (cmd === "web-devices" && args.length === 1) {
    const { deviceList } = await import("../src/server/activation/web-mandate");
    const { personalOperator } = await import("../src/server/activation/operator-policy");
    const operator = args[0], r = release(), record = controlRecord(), s = await read();
    const actor = Object.values(s.staff ?? {}).find(a => operatorFingerprint(a) === operator);
    requireCondition(webDeployment() && site.purpose === "service" && !r.pilot && r.operatorKeys && actor &&
      personalOperator(r, actor, operator) && record.claimed && record.head === hashOf(s) &&
      !s.activation?.recovery?.active && !s.activation?.audit?.length && (await verifyAudit()).ok, "WEB_OPERATOR");
    return { operator, devices: deviceList(actor) };
  }
  if (cmd === "keys" && !args.length) {
    if (process.env.CAFECA_PILOT_SUPPLY) {
      const { checkPilotCopy } = await import("../src/server/activation/pilot-provision");
      return { keys: (await checkPilotCopy()).keys };
    }
    return { keys: await keyVersion() };
  }
  if (cmd === "testers" && args.length === 1) {
    const list = file(args[0], true);
    if (process.env.CAFECA_PILOT_SUPPLY) {
      const { sealedTesters } = await import("../src/server/activation/pilot-provision");
      return sealedTesters(list);
    }
    if (Array.isArray(list) && list.every(address) && !release().pilot) return testerTags(list);
    const state = await read();
    const current = state.activation?.contracts?.current;
    const r = release();
    requireCondition(current?.confirmed?.release === hashOf(r) && controlRecord().head === hashOf(state), "READBACK_REQUIRED");
    decisionValid(state, current.decision, r);
    return testerTags(list, current.deployment);
  }
  requireCondition(cmd === "snapshot" && !args.length, "UNKNOWN_OPERATION");
  const record = controlRecord();
  const state = await read();
  const audit = await verifyAudit();
  requireCondition(audit.ok && record.head === hashOf(state) && !state.activation?.audit?.length, "OFFLINE_CHECK_REQUIRED");
  return { anchor: record.anchor, snapshot: record.head, audit: audit.head, count: audit.count,
    operation: state.activation?.directory?.decision.id, keys: state.activation?.directory?.keys };
}

inspect().then(output => console.log(JSON.stringify(output, (_, value) => typeof value === "bigint" ? String(value) : value, 2))).catch(e => {
  const code = /^[A-Z_]{3,64}$/.test(e?.message) ? e.message : "REVIEW_INPUT";
  console.error("EVIDENCE_UNAVAILABLE", code);
  process.exitCode = 1;
});

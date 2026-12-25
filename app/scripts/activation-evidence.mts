import { lstatSync, readFileSync } from "node:fs";
import { encodeFunctionData, type Hex } from "viem";
import { verifyAudit } from "../src/server/audit";
import { BORG_NODE } from "../src/server/borg-node";
import { read } from "../src/server/store";
import { decisionValid, release, signedRelease } from "../src/server/activation/approval";
import { controlRecord } from "../src/server/activation/control";
import { inspectAt, projectReader } from "../src/server/activation/contract-chain";
import { address, components, deployment, validateRoles, verifyArtifact } from "../src/server/activation/contract-policy";
import { finalized, hexDigest, verifyOwnerAt } from "../src/server/activation/contracts";
import { preflight, verifyPlan, type WorkOrder } from "../src/server/activation/deployment";
import { keyVersion } from "../src/server/activation/directory";
import { testerTags } from "../src/server/activation/private";
import { executeAbi, program, protocol } from "../src/server/activation/program";
import { verifyRaw } from "../src/server/activation/transactions";
import { digestPattern, exact, hashOf, requireCondition, station } from "../src/server/activation/trust";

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
  requireCondition(anchor && digestPattern.test(anchor) && process.env.CAFECA_BORG_NODE === "1" &&
    !Object.entries(process.env).some(([k, v]) => v && /PRIVATE_KEY|SIGNING_KEY|SESSION_SECRET|VAULT_KEY|PKCS11|SIGNER_KEY|CRON_SECRET/.test(k)),
  "READ_ONLY_ENV_REQUIRED");
  const r = signedRelease(anchor);
  return { anchor, r, release: hashOf(r) };
}

async function prepare() {
  const { anchor, r, release } = context();
  const input = file(args[0]);
  const revision = input.revision;
  const issued = Date.now(), expires = Math.min(issued + 3_600_000, r.expires);
  requireCondition(Number.isSafeInteger(revision) && revision >= 0, "REVISION_REQUIRED");
  const head = await finalized();
  const block = head.height, blockHash = head.hash;
  const client = projectReader();
  if (cmd === "contracts") {
    exact(input, "revision deployment roles");
    const d = deployment(input.deployment, BORG_NODE.chainId);
    requireCondition(d.genesisHash === BORG_NODE.genesis && d.startBlock <= block, "WRONG_CHAIN");
    const roles = validateRoles(input.roles, d.deployed, !!(d.cafecaAnchor || d.auditAnchor), components(d).map(k => d[k]!));
    const { code, events, walletVector } = await inspectAt(client, d, roles, BigInt(block), blockHash);
    return { anchor, release, revision, block, blockHash, issued, expires, deployment: d, roles, code, events, walletVector };
  }
  if (cmd === "owner") {
    exact(input, "revision factory previous");
    const { factory, previous } = input;
    requireCondition(address(factory) && (previous === null || address(previous)));
    const runtime = await client.getCode({ address: factory, blockNumber: BigInt(block) });
    requireCondition(runtime);
    const code = verifyArtifact("CafecaBorgOwnerFactory", runtime, { protocol });
    await verifyOwnerAt({ factory, code }, head);
    return { anchor, release, revision, block, blockHash, issued, expires, factory, code, protocol, previous };
  }
  exact(input, "revision plan completed");
  const { chainId, genesis } = BORG_NODE;
  const built = program(input.plan, chainId);
  const { completed } = input;
  requireCondition(Array.isArray(completed) && completed.every(hexDigest) && new Set(completed).size === completed.length &&
    completed.length < built.steps.length, "RECONCILE_RECEIPTS");
  await preflight(client, built, completed, block, chainId);
  return { anchor, release, revision, chainId, genesis, issued, expires, plan: built.plan, digest: built.digest, completed };
}

async function signing() {
  const { anchor, r, release } = context();
  const order = file(args[0]) as WorkOrder;
  const { built, b } = verifyPlan(order.request, r);
  const d = order.decision;
  requireCondition(d.topic === "deploy" && d.candidate === hashOf(order.request) && d.release === release &&
    d.author !== d.approver && d.operator !== d.reviewer && r.operators.includes(d.operator) && r.operators.includes(d.reviewer) &&
    d.approved <= Date.now() && d.expires > Date.now(), "ORDER_NOT_CURRENT");
  const steps = built.steps.slice(b.completed.length);
  if (cmd === "calls" && args.length === 1) return { order: hashOf(order), digest: built.digest, steps };
  const signed = file(args[1], true);
  if (cmd === "transactions") {
    requireCondition(signed && typeof signed === "object" && !Array.isArray(signed) &&
      Object.keys(signed).length === steps.filter(s => s.council).length, "COUNCIL_SIGNATURES_REQUIRED");
    return steps.map(s => {
      const c = s.council;
      const data = c ? encodeFunctionData({ abi: executeAbi, functionName: "execute",
        args: [c.target, c.value, c.call, signed[c.digest]] }) : s.data;
      return { type: "eip1559", chainId: b.chainId, nonce: s.nonce, to: s.to, value: s.value, gas: s.gas, data,
        maxFeePerGas: b.plan.maxFee, maxPriorityFeePerGas: b.plan.priority };
    });
  }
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
  if (["contracts", "owner", "deployment"].includes(cmd) && args.length === 1) return prepare();
  if ((cmd === "calls" && args.length === 1) || (["transactions", "dispatch"].includes(cmd) && args.length === 2))
    return signing();
  requireCondition(process.env.CAFECA_MAINTENANCE_REVIEW === "1", "MAINTENANCE_ONLY");
  station();
  if (cmd === "keys" && !args.length) return { keys: await keyVersion() };
  if (cmd === "testers" && args.length === 1) {
    const list = file(args[0], true);
    if (Array.isArray(list) && list.every(address)) return testerTags(list);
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

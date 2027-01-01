import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compactDecrypt } from "jose";
import { concatHex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, getAddress, keccak256, numberToHex,
  stringToHex, zeroAddress, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { permitPurpose, type BorgBinding, type BorgPermit, type IncomeSettings, type SeatStatus } from "@/lib/borg-operations";
import { rewardAbi, rewards, staking } from "../activation/funding";
import { protocol } from "../activation/program";
import { hashOf, signedBytes } from "../activation/trust";
import { emptyStore, type Store } from "../store";
import { expireCredentials, validateStore } from "../rotation/snapshot";
import { kycOf } from "./owner";
import { qualifiedAt } from "./qualification";
import { claimsRootOf } from "../identity";
import { adminSetEnabled, adminUpdateSettings } from "./setup";
import { revision } from "./authority";
import { authorizedSeat, checkRecipientSignature } from "./dispatch";
import { droneMessage, shaParts, verifyDrone } from "./drone-auth";
import { checkMessageQuota, QUOTA } from "./drones";
import { agentStats, nextAutomatic, observeIncome } from "./income";
import { HttpError } from "../http-error";
import { markDroneNonce, memberEndpoint, requestBudget } from "./gateway";
import { packBorgKeys } from "./provision";
import { credentialDigest } from "./issuer";
import { availableNonce, checkBudget, interruptPayment, recipientAbi, settlement, signed1559, spent } from "./ledger";
import { recordProposal, takeProposal } from "./management";
import type { LedgerEntry } from "./operations-state";
import { day, validateIncome, validatePermit, verifyPermit } from "./permit";
import { approvedDrone, registrationAbi, registrationEnvelope, registrationRead, registrationViewAbi } from "./registration";
import { advanceIncome, incomeWindows, seatSnapshot } from "./revenue";
import { PilotAgent, agentSite } from "../../../scripts/borg-agent-client";
import { agentKey } from "../../../scripts/borg-agent-vault";

const addr = (n: number) => getAddress(numberToHex(n + 70000, { size: 20 }));
const hash = (s: string): Hex => keccak256(stringToHex(s));
const site: BorgBinding = {
  origin: "https://example.caloud.tw", genesis: hash("genesis"), chainId: 0xcafeca, factory: addr(1),
  validatorOwner: addr(2), deployer: addr(3), site: hashOf("site"), website: hashOf("policy"), evidence: hashOf("evidence"),
};
const now = Date.now();
const permit: BorgPermit = { v: 1, binding: site, previous: null, issued: now - 1000, expires: now + day,
  agents: true, issuer: addr(4), payer: addr(5), seats: [1, 2], recipients: [addr(3), addr(6)],
  maxFeePerGasWei: "30000000", maxDailyWei: "12000000000000", maxTotalWei: "48000000000000" };
const rules: IncomeSettings = {
  maxFeePerGasWei: "25000000", priorityWei: "10000000", dailyWei: "6000000000000", intervalMinutes: 20,
  rules: [{ seat: 1, recipient: addr(3), automatic: true, minimumWei: "3000000000001" },
    { seat: 2, recipient: addr(6), automatic: true, minimumWei: "5000000000000" }],
};
const chainId = site.chainId;
const reader = (stubs: Record<string, unknown>) => stubs as PublicClient;

test("復原時撤銷營運和未完成的核准，保留既有收據與通訊防重放摘要", () => {
  const s = { ...emptyStore(), borgSettings: { enabled: true }, borgOperations: {
    entries: [{ tx: hash("no-resend"), status: "review" }], pending: { key: hashOf("key") }, seen: { token: 42 },
    settings: { rules: [{ seat: 1, automatic: true }] },
  } } as unknown as Store;
  validateStore(s);
  const state = s.borgOperations!;
  assert(expireCredentials(s, 20) >= 1);
  assert(state.revoked && state.autoHold && !state.pending && !state.settings!.rules[0].automatic);
  assert.equal(s.borgSettings!.enabled, false);
  assert.equal(state.seen!.token, 42);
  assert.equal(state.entries[0].tx, hash("no-resend"));
});

test("代理摘要只含總數與實際手續費，配對不計隱藏或過期請求，代付不混入領獎費", () => {
  const now = Date.now();
  const s = { ...emptyStore(), borgOwners: { a: { deployedAt: now }, b: {} },
    borgDrones: { a: { status: "active", messagingPaused: true }, b: { status: "issued" }, c: { status: "unlinked" } },
    borgPairs: { a: { status: "pending", expiresAt: now + 10 }, b: { status: "pending", expiresAt: now },
      c: { status: "pending", expiresAt: now + 10, silent: true } },
    borgOperations: { entries: [
      { kind: "execute", status: "confirmed", at: now, feeWei: "100" },
      { kind: "deploy", status: "reverted", at: now, feeWei: "20" },
      { kind: "execute", status: "review", at: now }, { kind: "claim", status: "confirmed", at: now, feeWei: "9" },
      { kind: "execute", status: "confirmed", at: now - 86_400_000, feeWei: "30" },
    ] },
  } as unknown as Store;
  assert.deepEqual(agentStats(s, now), {
    owners: 1, pendingPairs: 1, active: 1, issued: 1, unlinked: 1, paused: 1, relays24h: 2, fees24hWei: "120",
  });
});

test("節點原始錯誤不回傳會員，已知費用限制提供說明", async () => {
  const hidden = "test-private-rpc-payload";
  for (const failure of [new Error(hidden), new HttpError(503, hidden)]) {
    const result = await memberEndpoint(async () => { throw failure; })();
    assert.equal(result.status, 503);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert(!(await result.text()).includes(hidden));
  }
  const result = await memberEndpoint(async () => { throw new HttpError(409, "BORG_BUDGET_EXHAUSTED"); })();
  assert.equal(result.status, 409);
  assert.match((await result.json()).error, /代付額度/);
});

test("受管網站拒絕以舊管理入口開啟代理或提高代送額度", async () => {
  const before = process.env.CAFECA_WEBSITE_POLICY;
  process.env.CAFECA_WEBSITE_POLICY = "fixture";
  try {
    const auth = async () => assert.fail("不應進入舊開關");
    await assert.rejects(adminSetEnabled("op", true, auth), /兩把 Passkey/);
    await assert.rejects(adminUpdateSettings("op", { relayPerDay: 100 }, auth), /兩把 Passkey/);
  } finally {
    if (before === undefined) delete process.env.CAFECA_WEBSITE_POLICY;
    else process.env.CAFECA_WEBSITE_POLICY = before;
  }
});

test("網站限既有 L2，拒絕試辦訪客、已關閉、遺失名冊或沒有證號摘要的帳戶", () => {
  const before = process.env.CAFECA_WEBSITE_POLICY;
  try {
    process.env.CAFECA_WEBSITE_POLICY = "synthetic";
    const id = addr(888).toLowerCase();
    const s = { ...emptyStore(), identities: { [id]: { id } }, kyc: { [id]: { level: 2, idHash: hashOf("fixture") } } } as unknown as Store;
    assert(kycOf(s, id).l2);
    const rec = s.identities![id];
    for (const patch of [{ registration: "public-pilot" }, { closedAt: Date.now() }]) {
      const modified = structuredClone(s);
      Object.assign(modified.identities![id], patch);
      assert.deepEqual(kycOf(modified, id), { l2: false, idHash: null });
    }
    delete s.identities![id];
    assert(!kycOf(s, id).l2);
    s.identities![id] = rec;
    delete s.kyc[id].idHash;
    assert(!kycOf(s, id).l2);
  } finally {
    if (before === undefined) delete process.env.CAFECA_WEBSITE_POLICY;
    else process.env.CAFECA_WEBSITE_POLICY = before;
  }
});

test("代理資格在同一區塊核對站內核准案與鏈上 L2，拒絕暫停、撤銷、到期、復原中或證據不符", async () => {
  const account = addr(400), registry = addr(401), recoveries = [addr(402), addr(403)];
  const index = hashOf("person");
  const item = { status: "approved", purpose: "onboard", account, decidedBy: "reviewer", createdAt: now,
    fields: { idNumberHash: index }, hashes: { front: hashOf("F"), back: hashOf("B"), face: hashOf("P") } };
  const id = account.toLowerCase();
  const s = { ...emptyStore(), identities: { [id]: { id } },
    kyc: { [id]: { level: 2, cases: [item], idHash: index } } } as unknown as Store;
  const head = { height: 73, hash: hash("block") };
  const at = Math.floor(now / 1000);
  const proof = [0, 2, 2, 1, at + 86400, at - 20, "0x5457", 1n, addr(99), 2, claimsRootOf(s.kyc[id].cases![0])];
  const check = (state: unknown[], locked = "", block = head.hash, timestamp = at) => qualifiedAt(s, account, registry,
    recoveries, reader({
      readContract: async (r: { functionName: string; address: string; blockNumber: bigint; args: string[] }) => {
        assert.equal(r.blockNumber, 73n);
        assert.deepEqual(r.args, [account]);
        if (r.address === registry) { assert.equal(r.functionName, "statusOf"); return state; }
        assert.equal(r.functionName, "isPending");
        return r.address === locked;
      },
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
        assert.equal(blockNumber, 73n);
        return { hash: block, timestamp: BigInt(timestamp) };
      },
    }), head);
  assert.equal(await check(proof), true);
  for (const change of [{ 0: 1 }, { 2: 0 }, { 3: 2 }, { 3: 3 }, { 4: at }, { 9: 1 }, { 10: hash("mismatch") }])
    assert.equal(await check(Object.assign([...proof], change)), false);
  for (const lock of recoveries) assert.equal(await check(proof, lock), false);
  await assert.rejects(check(proof, "", hash("changed")), /BORG_CHAIN_CHANGED/);
  await assert.rejects(check(proof, "", head.hash, at - 120), /BORG_CHAIN_CHANGED/);
  item.fields.idNumberHash = hashOf("different");
  assert.equal(await check(proof), false);
  s.kyc[id].cases = [];
  assert.equal(await check(proof), false);
});

test("代理登記查詢只接受本站協定讀取、已發憑證的序號及已記錄的收據", () => {
  const key = addr(100), tx = hash("registration");
  const s = { ...emptyStore(), borgDrones: { [key.toLowerCase()]: { status: "issued", registrationTx: tx } } } as unknown as Store;
  const call = { to: protocol, data: encodeFunctionData({ abi: registrationViewAbi, functionName: "accountOf", args: [key] }) };
  assert(registrationRead("eth_chainId", [], s));
  assert(registrationRead("eth_call", [call, "latest"], s));
  assert(registrationRead("eth_getBlockByNumber", ["0x0", false], s));
  assert(registrationRead("eth_getTransactionReceipt", [tx], s));
  assert(registrationRead("eth_getTransactionCount", [key, "pending"], s));
  assert(!registrationRead("eth_getBlockByNumber", ["0x1", true], s));
  assert(!registrationRead("eth_getTransactionReceipt", [hash("other")], s));
  assert(!registrationRead("eth_getTransactionCount", [addr(101), "pending"], s));
  assert(!registrationRead("eth_getTransactionCount", [key, "latest"], s));
  assert(!registrationRead("eth_getBalance", [key, "latest"], s));
  for (const args of [[call, "latest", {}], [{ ...call, to: addr(1) }, "latest"], [call, "pending"],
    [{ ...call, from: key }, "latest"], [{ ...call, data: call.data + "00" }, "latest"],
    [{ ...call, data: "0x" + "ff".repeat(36) }, "latest"]]) assert(!registrationRead("eth_call", args, s));
});

test("代理請求跨程序重放仍拒絕，失效後清理，來源限流各自獨立", () => {
  const allow = requestBudget(2, 2);
  assert(allow("one", 0) && allow("one", 1));
  assert(!allow("one", 2));
  assert(allow("two", 2));
  assert(!allow("other", 3));
  assert(allow("other", 60_000));
  const seen: Record<string, number> = {};
  const a = addr(2), auth = { ts: 400, nonce: "9a".repeat(16), addr: a, sig: "" };
  markDroneNonce(seen, a, auth, 100);
  const after = JSON.parse(JSON.stringify(seen));
  assert.equal(Object.keys(after).length, 1);
  assert(!JSON.stringify(after).includes(auth.nonce));
  assert.throws(() => markDroneNonce(after, a, auth, 700), /重新簽署/);
  assert.throws(() => markDroneNonce(after, a, auth, 701), /重新簽署/);
  markDroneNonce(after, a, { ...auth, ts: 701 }, 701);
  assert.equal(Object.keys(after).length, 1);
});

test("站外授權按用途、有效期、原鏈及前一版核對，拒絕重用同一把鑰匙", () => {
  const keys = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const pubs = keys.map(k => k.publicKey.export({ format: "jwk" }).x!);
  const packet = { body: permit, proofs: keys.map(k => sign(null, signedBytes(permitPurpose, permit), k.privateKey).toString("base64url")) };
  assert.equal(verifyPermit(packet, pubs, site, null), permit);
  assert.throws(() => verifyPermit(packet, [pubs[0], pubs[0]], site, null));
  assert.throws(() => verifyPermit({ ...packet, proofs: [packet.proofs[0], packet.proofs[0]] }, pubs, site, null));
  assert.throws(() => verifyPermit(packet, pubs, { ...site, genesis: hash("elsewhere") }, null));
  assert.throws(() => verifyPermit(packet, pubs, site, hashOf("stale")));
  assert.throws(() => validatePermit(permit, site, null, permit.expires));
  for (const invalid of [{ payer: addr(1) }, { issuer: site.deployer }, { agents: false }, { seats: [1, 1] },
    { recipients: [zeroAddress] }, { recipients: [getAddress(rewards)] }, { seats: [5] }, { maxTotalWei: "1000000000000000001" }, { expires: now + 31 * day },
    { maxFeePerGasWei: "1000000001" }, { maxDailyWei: "1" }, { recipients: [permit.payer] }, { extra: true }])
    assert.throws(() => validatePermit({ ...permit, ...invalid } as BorgPermit, site, null));
});

test("只開代理時不能配置領獎，單獨管理收益時不接受簽發代理憑證的權限", () => {
  const agents = { ...permit, seats: [], recipients: [] };
  const income = { ...permit, agents: false, issuer: null };
  assert.equal(validatePermit(agents, site, null), agents);
  assert.equal(validatePermit(income, site, null), income);
  assert.throws(() => validatePermit({ ...agents, recipients: permit.recipients }, site, null), /BORG_SEATS_INVALID/);
  assert.throws(() => validatePermit({ ...income, issuer: permit.issuer }, site, null), /BORG_SIGNER_INVALID/);
  assert.throws(() => validatePermit({ ...income, seats: [], recipients: [] }, site, null), /BORG_SEATS_INVALID/);
  assert.throws(() => validateIncome(rules, agents), /BORG_INTERVAL_INVALID/);
  assert.equal(validateIncome({ ...rules, rules: [] }, agents).rules.length, 0);
  assert.equal(validateIncome(rules, income), rules);
});

test("營運封套只交給原收件端，核對指紋、站台和簽章，續約不重送金鑰", async () => {
  const receiver = generateKeyPairSync("x25519");
  const custodians = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const request = { v: 1 as const, binding: site, previous: null, nonce: hashOf("nonce"), expires: now + 600_000,
    payer: null, issuer: null, key: receiver.publicKey.export({ format: "jwk" }).x!,
    custodians: custodians.map(k => k.publicKey.export({ format: "jwk" }).x!) };
  const signed = (body: BorgPermit) => ({ body, proofs: custodians.map(k =>
    sign(null, signedBytes(permitPurpose, body), k.privateKey).toString("base64url")) });
  const material = { issuer: generatePrivateKey(), relayer: generatePrivateKey() };
  const body = { ...permit, payer: privateKeyToAccount(material.relayer).address, issuer: privateKeyToAccount(material.issuer).address };
  const initial = signed(body);
  const pkg = await packBorgKeys(request, hashOf(request), initial, material);
  assert(!JSON.stringify(pkg).includes(material.relayer) && !JSON.stringify(pkg).includes(material.issuer));
  const { plaintext, protectedHeader } = await compactDecrypt(pkg.encrypted!, receiver.privateKey);
  assert.equal(protectedHeader.kid, hashOf([request, initial]));
  assert.equal(protectedHeader.alg, "ECDH-ES");
  assert.equal(protectedHeader.enc, "A256GCM");
  assert.equal(protectedHeader.typ, permitPurpose);
  assert.deepEqual(JSON.parse(Buffer.from(plaintext).toString()), material);
  await assert.rejects(compactDecrypt(pkg.encrypted!, generateKeyPairSync("x25519").privateKey));
  await assert.rejects(packBorgKeys(request, hashOf("different"), initial, material));
  const changed = { ...request, binding: { ...site, website: hashOf("different") } };
  await assert.rejects(packBorgKeys(changed, hashOf(changed), initial, material));
  const renewal = { ...request, previous: hashOf(body), issuer: body.issuer, payer: body.payer };
  const next = signed({ ...body, previous: renewal.previous });
  await assert.rejects(packBorgKeys(renewal, hashOf(renewal), next, material));
  const updated = await packBorgKeys(renewal, hashOf(renewal), next, { issuer: null, relayer: null });
  assert.equal(updated.encrypted, null);

  const incomeOnly = { ...body, agents: false, issuer: null };
  await assert.rejects(packBorgKeys(request, hashOf(request), signed(incomeOnly), material));
  const first = await packBorgKeys(request, hashOf(request), signed(incomeOnly), { relayer: material.relayer, issuer: null });
  const decode = async (jwe: string) => {
    const { plaintext } = await compactDecrypt(jwe, receiver.privateKey);
    return JSON.parse(Buffer.from(plaintext).toString());
  };
  assert.deepEqual(await decode(first.encrypted!), { relayer: material.relayer, issuer: null });
  const extend = { ...request, previous: hashOf(incomeOnly), payer: body.payer };
  const allowAgents = signed({ ...body, previous: extend.previous });
  await assert.rejects(packBorgKeys(extend, hashOf(extend), allowAgents, material));
  const agentOnly = { relayer: null, issuer: material.issuer };
  const second = await packBorgKeys(extend, hashOf(extend), allowAgents, agentOnly);
  assert.deepEqual(await decode(second.encrypted!), agentOnly);
  const replaced = { ...extend, payer: addr(9) };
  await assert.rejects(packBorgKeys(replaced, hashOf(replaced), allowAgents, agentOnly), /BORG_KEY_CONFLICT/);
});

test("提案不得由同一把 Passkey 重複核准、換人、換工作階段、改價或重放", () => {
  const s = emptyStore(), base = revision(s);
  const job = { type: "settings" as const, settings: structuredClone(rules) };
  const { proposal } = recordProposal(s, base, job, "admin", "session", "first");
  const accept = (key = "second", by = "admin", session = "session") => takeProposal(s, base, job, proposal, by, session, key);
  assert.throws(() => accept("first"));
  assert.throws(() => accept("second", "other"));
  assert.throws(() => accept("second", "admin", "new"));
  job.settings.priorityWei = "1";
  assert.throws(() => accept());
  job.settings.priorityWei = rules.priorityWei;
  accept();
  assert.throws(() => accept());
  const next = recordProposal(s, base, job, "admin", "session", "first");
  s.borgOperations!.pending!.expires = Date.now();
  assert.throws(() => takeProposal(s, base, job, next.proposal, "admin", "session", "second"));
});

test("收益規則拒絕負數、非整數、超出授權、重複席位及領獎額低於費用上限", () => {
  assert.equal(validateIncome(rules, permit), rules);
  for (const invalid of [{ priorityWei: "-1" }, { priorityWei: "2e2" }, { maxFeePerGasWei: "30000001" },
    { priorityWei: "25000001" }, { dailyWei: "12000000000001" }, { dailyWei: "2999999999999" },
    { intervalMinutes: 0 }, { intervalMinutes: 0.5 }, { intervalMinutes: 1441 }, { rules: rules.rules.concat(rules.rules) }])
    assert.throws(() => validateIncome({ ...rules, ...invalid }, permit));
  for (const invalid of [{ seat: 4 as const }, { recipient: addr(7) }, { minimumWei: "2.5" }, { minimumWei: "3000000000000" }])
    assert.throws(() => validateIncome({ ...rules, rules: [{ ...rules.rules[0], ...invalid }] }, permit));
});

test("自動領獎按已授權且達標的席位輪流領取，優先核對實際收款人", () => {
  const seats: SeatStatus[] = rules.rules.map(r => ({ seat: r.seat, active: true, stakeWei: "1",
    pendingWei: r.minimumWei, recipient: r.recipient }));
  assert.equal(nextAutomatic(rules, seats)?.seat, 1);
  assert.equal(nextAutomatic(rules, seats, 1)?.seat, 2);
  assert.equal(nextAutomatic(rules, seats, 2)?.seat, 1);
  seats[0].recipient = addr(98);
  assert.throws(() => authorizedSeat(rules, seats, 1, true), /RECIPIENT_NOT_READY/);
  assert.equal(authorizedSeat(rules, seats, 1, false).rule.recipient, addr(3));
  seats[1].pendingWei = "4999999999999";
  assert.throws(() => authorizedSeat(rules, seats, 2, true), /BELOW_MINIMUM/);
  assert.equal(nextAutomatic(rules, seats), undefined);
  seats[0].active = false;
  seats[0].recipient = addr(3);
  const off = structuredClone(rules);
  off.rules[1].automatic = false;
  seats[1].pendingWei = "10000000000000";
  assert.equal(nextAutomatic(off, seats), undefined);
});

test("費用按滾動一天與本期分開計，未確定交易保留最高額度，失敗亦計實付", async () => {
  const pin = hashOf(permit);
  const entries = [
    { at: now - day, status: "confirmed", feeWei: "5", permit: pin },
    { at: now, status: "reverted", feeWei: "3", permit: "old" },
    { at: now - 2 * day, status: "review", limitWei: "11", permit: pin },
  ] as LedgerEntry[];
  assert.deepEqual(spent(entries, pin, now), { daily: 14n, total: 16n });
  const sample = { ...emptyStore(), borgOperations: { entries, certificate: { body: permit, proofs: [] } } };
  assert.throws(() => checkBudget(sample, rules, "100", 1n), /PENDING/);
  entries.pop();
  checkBudget(sample, rules, "6", 1n);
  assert.throws(() => checkBudget(sample, rules, "5", 1n));
  assert.throws(() => checkBudget(sample, rules, "100000000000000", BigInt(rules.dailyWei)));
  const rpc = reader({ getTransactionCount: async ({ blockTag }: { blockTag: string }) => blockTag === "pending" ? 2 : 1 });
  await assert.rejects(availableNonce(rpc, addr(8), 7n), /NONCE_CHANGED/);
});

test("未授權時仍可分段唯讀追完長鏈，每段符合專用節點查詢上限並拒絕歷史變更", async () => {
  const chunks: number[] = [];
  const tip = { height: 90_003, hash: hash("90003") };
  const rpc = reader({ getChainId: async () => chainId,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ hash: blockNumber ? hash(String(blockNumber)) : site.genesis,
      number: blockNumber, timestamp: 100n }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      assert(toBlock >= fromBlock && toBlock - fromBlock < 10_000n);
      chunks.push(Number(fromBlock));
      return [];
    } });
  const a = await observeIncome(rpc, site, tip);
  const b = await observeIncome(rpc, site, tip);
  const c = await observeIncome(rpc, site, tip);
  assert.deepEqual([a.height, b.height, c.height], [40000, 80000, 90003]);
  assert.deepEqual(chunks, Array.from({ length: 10 }, (_, i) => 10000 * i + 1));
  await assert.rejects(observeIncome(rpc, site, { ...tip, height: tip.height - 1 }), /HISTORY_CHANGED/);
  await assert.rejects(observeIncome(rpc, site, { ...tip, hash: hash("fork") }), /CHAIN_CHANGED/);
});

test("付款只在確定尚未派送時釋放序號、代理名額及預算，節點逾時保留原雜湊", () => {
  const s = emptyStore();
  const tx = hash("outbound");
  const row = { kind: "deploy", tx, at: now, status: "pending", limitWei: "120", permit: "pin" } as LedgerEntry;
  s.borgRelays = [{ kind: "deploy", tx, at: now, account: addr(8) }];
  s.borgOperations = { entries: [row] };
  interruptPayment(s, { ...row, at: now - 1 }, false);
  assert.equal(s.borgRelays.length, 1);
  interruptPayment(s, row, false);
  assert.equal(s.borgOperations.entries.length, 0);
  assert.equal(s.borgRelays.length, 0);
  s.borgOperations.entries.push(row);
  interruptPayment(s, row, true);
  interruptPayment(s, row, false);
  assert(s.borgOperations.autoHold);
  assert.equal(row.status, "review");
  assert.deepEqual(spent(s.borgOperations.entries, "pin"), { daily: 120n, total: 120n });
});

test("領獎收據同時核對目標、簽署人、實付和入帳事件，失敗不列收入", async () => {
  const blockHash = hash("block"), tx = hash("claim");
  const payer = addr(9), recipient = addr(6), head = { hash: blockHash, height: 8 };
  const data = encodeFunctionData({ abi: rewardAbi, functionName: "claim", args: [2] });
  const row: LedgerEntry = { tx, kind: "claim", payer, recipient, seat: 2, to: rewards, permit: "pin", status: "pending",
    nonce: 2, at: now, gas: "120000", dataHash: keccak256(data), maxFeePerGasWei: "30", priorityWei: "10", limitWei: "3600000" };
  const blockRef = { blockNumber: 8n, blockHash, to: rewards, from: payer };
  const entry = { address: rewards, topics: encodeEventTopics({ abi: rewardAbi, eventName: "Claimed", args: { id: 2 } }),
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [recipient, 120n]) };
  const run = (receipt = {}, transaction = {}) => settlement(reader({
    getTransactionReceipt: async () => ({ ...blockRef, transactionHash: tx, status: "success",
      gasUsed: 70_000n, effectiveGasPrice: 20n, logs: [entry], ...receipt }),
    getBlock: async () => ({ hash: blockHash }),
    getTransaction: async () => ({ ...blockRef, chainId, hash: tx, type: "eip1559", nonce: 2, value: 0n,
      input: data, gas: 120000n, maxFeePerGas: 30n, maxPriorityFeePerGas: 10n, ...transaction }),
  }), row, head, chainId);
  const good = await run();
  assert.equal(good?.feeWei, "1400000");
  assert.equal(good?.amountWei, "120");
  const failed = await run({ status: "reverted", logs: [] });
  assert.equal(failed?.status, "reverted");
  assert.equal(failed?.amountWei, undefined);
  assert.equal(failed?.feeWei, good?.feeWei);
  for (const invalid of [{ logs: [] }, { logs: [entry,entry] }, { from: recipient }, { effectiveGasPrice: 31n },
    { blockHash: hash("fork") }, { transactionHash: hash("another") }]) await assert.rejects(run(invalid));
  for (const invalid of [{ to: recipient }, { chainId: 28222 }, { value: 1n }, { nonce: 3 }, { input: "0x" }])
    await assert.rejects(run({}, invalid));
});

test("訊息回覆只允許同一主人的同一代理，警戒與並行名額使用相同儲存快照", () => {
  const s = emptyStore(), drone = addr(25), account = addr(1);
  const sent = { from: "owner" as const, text: "ping", account, drone };
  s.borgMessages = { msg: { ...sent, at: now, seq: 1, id: "msg" } };
  const reply = { ...sent, from: "drone" as const, text: "pong", replyTo: "msg" };
  checkMessageQuota(s, reply, now);
  assert.throws(() => checkMessageQuota(s, { ...reply, drone: addr(26) }, now));
  assert.throws(() => checkMessageQuota(s, { ...reply, account: addr(2) }, now));
  for (let i = 1; i < QUOTA.perMinute; i++) s.borgMessages[i] = { ...sent, seq: i + 1, id: String(i), at: now };
  assert.throws(() => checkMessageQuota(s, sent, now));
  checkMessageQuota(s, sent, now + 60_000);
  for (let i = 0; i < 2; i++) s.borgMessages["a" + i] = { ...reply, seq: i + 12, alert: true, id: "a" + i, at: now };
  assert.throws(() => checkMessageQuota(s, { ...reply, alert: true }, now));
  checkMessageQuota(s, reply, now);
});

test("收款變更交易僅接受指定席位擁有人、目標、費率、nonce 與零轉帳", async () => {
  const user = privateKeyToAccount(generatePrivateKey());
  const data = encodeFunctionData({ abi: recipientAbi, functionName: "setFeeRecipient", args: [2, addr(6)] });
  const draft = { chainId, genesis: site.genesis, from: user.address, seat: 2 as const, data, to: staking,
    previous: addr(3), recipient: addr(6), nonce: 1, value: "0" as const, gas: "120000", maxFeePerGasWei: "30000000", priorityWei: "0" };
  const tx = { type: "eip1559" as const, to: staking, value: 0n, data, chainId, nonce: 1, gas: 120000n,
    maxFeePerGas: 30000000n, maxPriorityFeePerGas: 0n };
  const good = await user.signTransaction(tx);
  await checkRecipientSignature(draft, good);
  for (const invalid of [{ to: addr(6) }, { chainId: 28222 }, { value: 1n }, { nonce: 0 },
    { data: concatHex([data, "0x00"]) }, { maxPriorityFeePerGas: 1n }, { gas: 120001n }])
    await assert.rejects(checkRecipientSignature(draft, await user.signTransaction({ ...tx, ...invalid })));
  await assert.rejects(checkRecipientSignature(draft, await privateKeyToAccount(generatePrivateKey()).signTransaction(tx)));
  await assert.rejects(signed1559("0x00", chainId));
});

test("零費登記驗證代理簽章與本站實際簽發紀錄，支援 register 及 claimOwner", async () => {
  const issuer = privateKeyToAccount(generatePrivateKey());
  const drone = privateKeyToAccount(generatePrivateKey());
  const owner = addr(30), person = addr(31).toLowerCase();
  const nullifier = hash("nullifier"), expires = 1401n;
  const signature = await issuer.sign({ hash: credentialDigest(chainId, drone.address, owner, nullifier, expires) });
  const credential = concatHex([signature, numberToHex(expires, { size: 8 })]);
  const nodeId = stringToHex(drone.address.toLowerCase());
  const data = encodeFunctionData({ abi: registrationAbi, functionName: "register", args: [owner, nullifier, credential, nodeId] });
  const claim = encodeFunctionData({ abi: registrationAbi, functionName: "claimOwner", args: [owner, nullifier, expires, signature] });
  const tx = { type: "eip1559" as const, to: protocol, nonce: 0, value: 0n, chainId, gas: 800000n, data,
    maxFeePerGas: 0n, maxPriorityFeePerGas: 0n };
  const verify = async (fields: Partial<typeof tx>, who = drone) =>
    registrationEnvelope(await who.signTransaction({ ...tx, ...fields }), chainId, issuer.address, 1400);
  const job = await verify({});
  assert.equal(job.from, drone.address);
  assert.equal((await verify({ data: claim })).credential, credential);
  const trailer = shaParts([Buffer.from("register"), Buffer.from(drone.address.toLowerCase()), Buffer.from(credential)]);
  const qualified = concatHex([data, stringToHex("BORGIDEM"), `0x${trailer.toString("hex")}`]);
  assert.equal((await verify({ data: qualified })).nullifier, nullifier);
  for (const fields of [{ to: issuer.address }, { chainId: 28222 }, { data: concatHex([data, "0x00"]) },
    { data: concatHex([qualified, "0x00"]) }, { data: "0x12345678" }, { maxFeePerGas: 1n }, { gas: 1000001n }, { value: 1n }])
    await assert.rejects(verify(fields as Partial<typeof tx>));
  await assert.rejects(verify({}, issuer), /NODE_ID_INVALID/);
  await assert.rejects(verify({ data: claim }, issuer), /CREDENTIAL_INVALID/);
  await assert.rejects(registrationEnvelope(await drone.signTransaction(tx), chainId, issuer.address, 1401), /CREDENTIAL_INVALID/);
  const key = drone.address.toLowerCase();
  const row = { drone: key, owner, account: person, status: "issued", nullifier, expiresBlock: Number(expires),
    credentialHash: keccak256(credential) };
  const s = { ...emptyStore(), borgSettings: { enabled: true }, kyc: { [person]: { level: 2, idHash: "ok" } },
    borgOwners: { [person]: { factory: site.factory, chainId, owner, account: person, deployedAt: 1 } },
    borgDrones: { [key]: row } } as unknown as Store;
  assert.equal(approvedDrone(s, job, site.factory, chainId), row);
  for (const mutation of [{ status: "unlinked" }, { credentialHash: hash("different") }, { registrationTx: hash("other") }]) {
    const altered = structuredClone(s);
    Object.assign(altered.borgDrones![key], mutation);
    assert.throws(() => approvedDrone(altered, job, site.factory, chainId));
  }
  s.kyc[person].level = 1;
  assert.throws(() => approvedDrone(s, job, site.factory, chainId));
});

test("收益只計入已交叉核對的事件，同一筆多席只計一次費用，拒絕重複或換鏈", async () => {
  const tx = hash("one"), block = hash("block");
  const head = { height: 10, hash: block };
  const logs = [1, 2].map((id, logIndex) => ({
    address: rewards, blockNumber: 10n, blockHash: block, logIndex, transactionHash: tx, removed: false,
    args: { id, to: addr(id), amount: 10n },
    topics: encodeEventTopics({ abi: rewardAbi, eventName: "Claimed", args: { id } }),
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [addr(id), 10n]),
  }));
  const receipt = { transactionHash: tx, blockNumber: 10n, blockHash: block, from: addr(8), status: "success",
    logs, gasUsed: 3n, effectiveGasPrice: 7n };
  const fake = { getChainId: async () => chainId, getLogs: async () => logs, getTransactionReceipt: async () => receipt,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ hash: blockNumber ? block : site.genesis,
      number: blockNumber, timestamp: 100n }) };
  const index = await advanceIncome(reader(fake), site, head);
  assert.deepEqual(index.totals[1], { count: 1, receivedWei: "10", feeWei: "21" });
  assert.equal(index.totals[2].feeWei, "0");
  assert.deepEqual(incomeWindows(index, 100000)[0], { days: 1, count: 2, feeWei: "21", receivedWei: "20" });
  assert.deepEqual(incomeWindows(index, day * 7 - 8 * 3600_000).map(t => t.count), [0, 0, 2]);
  assert.deepEqual(incomeWindows(index, day * 6).map(t => t.count), [0, 2, 2]);
  assert.deepEqual(await advanceIncome(reader(fake), site, head, index), index);
  await assert.rejects(advanceIncome(reader({ ...fake, getLogs: async () => [...logs, logs[0]] }), site, head));
  await assert.rejects(advanceIncome(reader(fake), site, head, { ...index, hash: hash("fork") }));
  await assert.rejects(advanceIncome(reader({ ...fake, getTransactionReceipt: async () => ({ ...receipt, status: "reverted" }) }), site, head));
  await assert.rejects(seatSnapshot(reader({ ...fake, readContract: async () => [addr(9), addr(3), 10n, 1] }), site, head),
    /VALIDATOR_CHANGED/);
});

test("代理密語解鎖只限原站台及創世，密碼錯誤、檔案更動或權限過寬時不得覆寫", async () => {
  const dir = mkdtempSync(join(tmpdir(), "test-borg-key-"));
  try {
    const passphrase = async () => "synthetic passphrase";
    const siteInfo = agentSite(site.origin, site.genesis);
    const account = await agentKey(siteInfo, passphrase, true, dir);
    const files = join(dir, ".cafeca-borg"), file = join(files, readdirSync(files)[0]);
    const bytes = readFileSync(file);
    assert.equal((await agentKey(siteInfo, passphrase, false, dir)).address, account.address);
    await assert.rejects(agentKey(siteInfo, async () => "different phrase", true, dir));
    assert.deepEqual(readFileSync(file), bytes);
    await assert.rejects(agentKey({ ...siteInfo, genesis: hash("other") }, passphrase, false, dir));
    bytes[88] ^= 1;
    writeFileSync(file, bytes);
    await assert.rejects(agentKey(siteInfo, passphrase, true, dir));
    chmodSync(file, 0o644);
    await assert.rejects(agentKey(siteInfo, passphrase, true, dir), /FILE_INVALID/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("代理通訊簽名綁定方法、參數、時戳和 nonce，換鏈時不送訊息", async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  const method = "cafeca_inbox", params = { since: 0, wait: 0 }, ts = Math.floor(Date.now() / 1000);
  const nonce = "81".repeat(16);
  const sig = await signer.sign({ hash: droneMessage(method, params, ts, nonce) });
  const auth = { nonce, ts, sig, addr: signer.address };
  for (const field of ["sig", "nonce", "addr"] as const)
    await assert.rejects(verifyDrone(method, params, { ...auth, [field]: [auth[field]] }), /格式/);
  await assert.rejects(verifyDrone("cafeca_reply", params, auth));
  await assert.rejects(verifyDrone(method, { since: 1 }, auth));
  assert.equal(await verifyDrone(method, params, auth), signer.address);
  await assert.rejects(verifyDrone(method, params, auth));
  assert.throws(() => agentSite("http://example.caloud.tw", site.genesis));
  const sent: string[] = [];
  const agent = new PilotAgent(site, signer, async (_url, body) => {
    const call = JSON.parse(body);
    sent.push(call.method);
    return { id: call.id, jsonrpc: call.jsonrpc, result: call.method === "eth_chainId" ? numberToHex(chainId) : { hash: hash("wrong") } };
  });
  await assert.rejects(agent.inbox(), /CHAIN_CHANGED/);
  assert.deepEqual(sent, ["eth_chainId", "eth_getBlockByNumber"]);
});

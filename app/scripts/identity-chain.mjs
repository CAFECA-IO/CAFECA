import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeAbiParameters, encodeFunctionData, hashTypedData, keccak256, parseAbiParameters, parseEther, stringToHex, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sandbox } from "../src/test/sandbox.ts";
import { chain, artifact } from "./identity-anvil.mjs";

const ownerArtifact = artifact("CafecaBorgOwner.sol/CafecaBorgOwner");
const shipped = name => JSON.parse(readFileSync(new URL("./artifacts/" + name + ".json", import.meta.url), "utf8"));
const factoryArtifact = shipped("CafecaBorgOwnerFactory");
const protocolArtifact = artifact("CafecaBorgOwner.t.sol/MockBorgProtocol");
const budgetArtifact = artifact("AgentBudgetRoles.sol/ManagedAgentBudget");
const rolesArtifact = shipped("AgentBudgetRoles");
const roleArtifact = artifact("AgentBudgetRoles.sol/BudgetRoleAccount");
const councilArtifact = shipped("CafecaMultisig");
const amount = parseEther("1");
const account = () => privateKeyToAccount(generatePrivateKey());

test("僅在臨時 Anvil 上核對主人合約代送與獨立服務預算", { timeout: 90000 }, async t => {
  for (const name of Object.keys(process.env)) if (/^(CAFECA_|BORG_|PKCS11_|CALOUD_|RPC_|KEY_BACKEND)/.test(name)) delete process.env[name];
  const key = generatePrivateKey();
  sandbox({ CAFECA_MODE: "development", CAFECA_NETWORK: "local", BORG_ENABLED: "1", BORG_CHAIN_ID: "31337",
    BORG_RELAYER_KEY: key, PUBLIC_ORIGIN: "https://id.cafeca.test", CAFECA_FEDERATION: "private",
    CAFECA_IDENTITY_VAULT_KEY: randomBytes(32).toString("hex"), CAFECA_RECORD_SECRET: generatePrivateKey(), BORG_ISSUER_KEY: generatePrivateKey(),
    BORG_SECRET: generatePrivateKey(), SESSION_SECRET: generatePrivateKey() });
  const ctx = await chain(t);
  const { client, fund, deploy, write, read } = ctx;
  const relay = privateKeyToAccount(key), drone = account().address;
  await fund(relay);
  const protocol = await deploy(relay, protocolArtifact, []);
  const factory = await deploy(relay, factoryArtifact, [protocol.address]);
  const registry = await deploy(relay, artifact("IdentityRegistry.sol/IdentityRegistry"), [relay.address]);
  const roles = await deploy(relay, artifact("MemberValidator.sol/MemberValidator"), [registry.address, relay.address]);
  process.env.CAFECA_DEPLOYMENT = JSON.stringify({ deployed: true, chainId: 31337, identityRegistry: registry.address, memberValidator: roles.address });
  process.env.BORG_OWNER_FACTORY = factory.address;
  process.env.BORG_PROTOCOL = protocol.address;
  const { update, read: state } = await import("../src/server/store.ts");
  const { participant, origin } = await import("../src/test/identity-fixtures.ts");
  const { approveOwner, ownerTerms, prepareExecute, submitExecute, reconcileExecution } = await import("../src/server/borg/relay.ts");
  const { issueOwnerCredential, credentialVersion } = await import("../src/server/borg/issuer.ts");
  const { approvePair, openPair } = await import("../src/server/borg/pairing.ts");
  const { issueAction } = await import("../src/server/authorization.ts");
  const { approveDigest, checkPrepared, credentialFields, ownerFields } = await import("../src/lib/borg-execution.ts");
  const { secureAccount } = await import("../src/server/protection.ts");
  const { initialize } = await import("../src/server/federation/vault.ts");
  const { kycIdHash } = await import("../src/server/kyc.ts");
  await update(s => initialize(s, "private"));
  const user = await update(s => participant(s, 101));
  const backup = await update(s => participant(s, 101));
  await update(s => {
    for (const member of [user, backup]) s.kyc[member.id].idHash = kycIdHash("synthetic-101");
  });
  const approve = async (purpose, fields) => user.sign(await update(s => issueAction(s, user.actor, origin, purpose, fields)));
  const terms = await ownerTerms(user.actor);
  const root = await approve("borg.owner", ownerFields(terms));
  const record = await approveOwner(user.actor, origin, root);
  assert.ok(record.deployedAt);
  assert.equal(record.owner, await read(factory, "predict", [record.salt, user.qx, user.qy, user.rpIdHash]));
  const owner = { address: record.owner, abi: ownerArtifact.abi };
  await write(relay, protocol, "setOwner", [drone, owner.address]);
  await client.setBalance({ address: owner.address, value: 5n * amount });
  const scope = { chainId: 31337, owner: owner.address, protocol: protocol.address };
  await t.test("建立主人合約與手動簽發都須逐次核准，僅簽發限時憑證", async () => {
    await assert.rejects(approveOwner(user.actor, origin, root), /已使用/);
    const proof = await approve("borg.credential", credentialFields(scope, drone));
    const options = { kind: "manual", proof, origin };
    await assert.rejects(issueOwnerCredential(user.actor, account().address, options), /已變更/);
    const issued = await issueOwnerCredential(user.actor, drone, options);
    assert.equal(issued.version, 2);
    assert(issued.expiresBlock > 0);
    await assert.rejects(issueOwnerCredential(user.actor, drone, options), /已使用/);
    process.env.BORG_PROTOCOL = owner.address;
    try { await assert.rejects(credentialVersion(), /限時/); }
    finally { process.env.BORG_PROTOCOL = protocol.address; }
  });
  await t.test("QR 配對依原規格重算並驗證，簽章來源或登入不同時不核發", async () => {
    const peer = account().address, pair = "synthetic";
    await update(s => {
      s.borgPairs = { [pair]: { id: pair, mode: "B", account: user.id, drone: peer.toLowerCase(), label: "測試",
        status: "pending", createdAt: Date.now(), chainId: scope.chainId, expiresAt: Date.now() + 90000 } };
    });
    const v = await openPair(user.address, pair);
    const digest = approveDigest(scope.chainId, pair, peer, owner.address);
    assert.equal(v.digest, digest);
    const proof = { passkey: { qx: user.qx, qy: user.qy, keyId: user.keyId }, sig: user.assertion(digest).sig };
    await assert.rejects(approvePair(user.actor, "https://other.example", pair, proof), /Passkey/);
    await assert.rejects(approvePair(backup.actor, origin, pair, proof), /Passkey/);
    await approvePair(user.actor, origin, pair, proof);
    const confirmed = await state();
    assert.equal(confirmed.borgPairs[pair].status, "approved");
    assert.equal(confirmed.borgDrones[peer.toLowerCase()].account, user.id);
    await assert.rejects(approvePair(user.actor, origin, pair, proof));
  });
  const prepare = async (who, action) => {
    const prepared = await prepareExecute(who.actor, origin, action);
    const { digest } = checkPrepared(scope, action, prepared);
    const { sig } = who.assertion(digest);
    return () => submitExecute(who.actor, origin, prepared.id, who.keyId, sig);
  };
  const send = async (who, action) => {
    const submit = await prepare(who, action);
    const result = await submit();
    assert.equal(result.status, "confirmed");
    assert.ok(BigInt(result.fee) > 0n);
    await assert.rejects(submit(), /過期/);
    assert.deepEqual(await reconcileExecution(who.actor, result.tx), result);
  };
  await t.test("合成 Passkey 逐筆撥款、收回，核對合約餘額與收據", async () => {
    await send(user, { kind: "fund", drone, amount: "1.5" });
    assert.equal(await read(protocol, "balance", [drone]), parseEther("1.5"));
    await send(user, { kind: "reclaim", drone, amount: "0.5" });
    assert.equal(await read(protocol, "balance", [drone]), amount);
    assert.equal(await client.getBalance({ address: owner.address }), 4n * amount);
  });
  await t.test("等待回執逾時後先阻止重送，出塊後只能以原交易確認", async () => {
    const action = { kind: "fund", drone, amount: "0.1" };
    const submit = await prepare(user, action);
    await client.setAutomine(false);
    try {
      const sent = await submit();
      assert.equal(sent.status, "pending");
      assert.equal((await reconcileExecution(user.actor, sent.tx)).status, "pending");
      await assert.rejects(prepare(user, action), /原交易/);
      await client.mine({ blocks: 1 });
      assert.equal((await reconcileExecution(user.actor, sent.tx)).status, "confirmed");
      assert.equal(await read(protocol, "balance", [drone]), parseEther("1.1"));
    } finally {
      await client.setAutomine(true);
    }
    await send(user, { kind: "reclaim", drone, amount: "0.1" });
  });
  await t.test("掛失後擋下舊裝置已簽但未送的操作，備援憑證另行撤回鏈上金鑰", async () => {
    await send(user, { kind: "add-passkey", qx: backup.qx, qy: backup.qy, rpIdHash: backup.rpIdHash });
    const pending = await prepare(user, { kind: "fund", drone, amount: "1" });
    await update(s => {
      const proof = backup.sign(issueAction(s, backup.actor, origin, "security.loss", { ref: user.keyId }));
      secureAccount(s, backup.actor, origin, "loss", user.keyId, proof);
    });
    await assert.rejects(pending(), /核准|裝置|登入/);
    assert.equal(await read(protocol, "balance", [drone]), amount);
    await send(backup, { kind: "remove-passkey", keyId: user.keyId });
    assert.equal((await read(owner, "passkeys", [user.keyId]))[0], "0x" + "0".repeat(64));
    assert.equal((await state()).borgRelays.filter(x => x.operation?.status === "confirmed").length, 6);
  });
  await t.test("企業委任逐簽查實名與角色，最後確認前離職則停止，封存後撤權仍可驗章", st => corporate(ctx, registry, roles, relay, st));
  await t.test("以 viem 和五組多簽核對代理預算啟用、換鑰、保留、計量、付款和退款", () => budget(ctx));
});

async function budget({ client, fund, deploy, write, read }) {
  const [payer, policy, sponsor, meter, arbitrator, guardian, agent, provider, payee] = Array.from({ length: 9 }, account);
  for (const role of [payer, policy, sponsor, meter]) await fund(role);
  const genesis = (await client.getBlock({ blockNumber: 0n })).hash;
  const controllers = [];
  for (let i = 0; i < 5; i++) {
    const owners = Array.from({ length: 3 }, account).sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
    const multisig = await deploy(payer, councilArtifact, [owners.map(o => o.address), 2n]);
    controllers.push({ owners, multisig });
  }
  const roles = await deploy(payer, rolesArtifact, [genesis, controllers.map(c => c.multisig.address),
    [policy, sponsor, meter, arbitrator, guardian].map(op => op.address)]);
  const b = { address: await read(roles, "budget", []), abi: budgetArtifact.abi };
  const [desk, relay, unitsDesk] = await Promise.all([0, 1, 2].map(async i =>
    ({ address: await read(roles, "account", [i]), abi: roleArtifact.abi })));
  assert.equal(await read(b, "policy", []), desk.address);
  const domain = { name: "CAFECA Agent Service Budget", version: "1", chainId: 31337, verifyingContract: b.address };
  const field = (name, type = "bytes32") => ({ name, type });
  const digest = (primaryType, fields, message) => ({ domain, types: { [primaryType]: fields }, primaryType, message });
  const id = name => keccak256(stringToHex("synthetic." + name));
  await write(payer, b, "configure", [{ total: 8n * amount, daily: 5n * amount, uses: 12, perAgent: 8, perSource: 4 }]);
  const now = Number((await client.getBlock()).timestamp);
  const t = { agent: agent.address, provider: provider.address, payee: payee.address, finance: zeroAddress, approver: zeroAddress,
    service: id("summary"), scope: id("scope"), tariff: id("tariff"), policyVersion: id("policy"), approval: id("approval"),
    total: amount * 4n, daily: amount * 3n, single: amount * 2n, unitPrice: amount / 2n, gasPriceLimit: 100000000000n,
    uses: 4, begins: now, ends: now + 3 * 86400, allowPartial: true };
  const grant = await read(b, "grantId", [payer.address, t]);
  const until = now + 180;
  const activate = digest("Activate", [field("grant"), field("until", "uint48")], { grant, until });
  assert.equal(hashTypedData(activate), await read(b, "activationDigest", [grant, until]));
  await write(payer, b, "fund", [t, until, await policy.signTypedData(activate), "0x", "0x"], t.total);
  // Info: (20261224 - Luphia) 預算已入款。由政策多簽提名，舊金鑰在新操作人受領後不得再核准訂單。
  const replacement = account();
  await fund(replacement);
  const { owners, multisig } = controllers[0];
  const change = encodeFunctionData({ abi: roles.abi, functionName: "nominate", args: [0, policy.address, replacement.address] });
  const proposal = await read(multisig, "txHash", [roles.address, 0n, change, await read(multisig, "nonce", [])]);
  const ballots = await Promise.all(owners.slice(0, 2).map(o => o.signMessage({ message: { raw: proposal } })));
  await write(payer, multisig, "execute", [roles.address, 0n, change, ballots]);
  const [candidate, readyAt, , serial] = await read(roles, "pending", [0]);
  assert.equal(candidate, replacement.address);
  await client.increaseTime({ seconds: 86401 });
  await client.mine({ blocks: 1 });
  assert(Number((await client.getBlock()).timestamp) >= readyAt);
  await write(replacement, roles, "accept", [0, serial]);
  assert.equal(await read(roles, "operator", [0]), replacement.address);
  assert.equal(await read(b, "available", [grant]), t.total);
  const issuedAt = Number((await client.getBlock()).timestamp);
  const q = { work: id("work"), quote: id("quote"), sourceItem: id("item"), consent: id("consent"), service: t.service,
    scope: t.scope, units: 4n, issuedAt, expiresAt: issuedAt + 90 };
  const order = digest("Order", [...["grant", "work", "quote", "sourceItem", "consent", "service", "scope"].map(k => field(k)),
    field("units", "uint64"), field("issuedAt", "uint48"), field("expiresAt", "uint48")], { grant, ...q });
  assert.equal(hashTypedData(order), await read(b, "orderDigest", [grant, q]));
  const approvals = await Promise.all([agent, provider, policy].map(x => x.signTypedData(order)));
  await assert.rejects(client.simulateContract({ account: sponsor, ...relay, abi: [...relay.abi, ...b.abi.filter(e => e.type === "error")],
    functionName: "reserve", args: [grant, q, ...approvals] }), /InvalidEvidence/);
  approvals[2] = await replacement.signTypedData(order);
  await write(sponsor, relay, "reserve", [grant, q, ...approvals]);
  assert.equal(await read(b, "available", [grant]), 2n * amount);
  const permit = id("permit"), receipt = id("receipt"), output = id("output"), units = 3n;
  await assert.rejects(client.simulateContract({ account: policy, ...desk, functionName: "start", args: [q.work, permit] }), /WrongOperator/);
  await write(replacement, desk, "start", [q.work, permit]);
  const delivery = digest("Delivery", [field("order"), field("permit"), field("receipt"), field("output"), field("units", "uint64")],
    { order: hashTypedData(order), permit, receipt, output, units });
  assert.equal(hashTypedData(delivery), await read(b, "deliveryDigest", [q.work, receipt, output, units]));
  await write(meter, unitsDesk, "attest", [q.work, receipt, output, units, await provider.signTypedData(delivery)]);
  await client.increaseTime({ seconds: 601 });
  await client.mine({ blocks: 1 });
  await write(sponsor, b, "settle", [q.work]);
  const cost = t.unitPrice * units;
  assert.equal(await client.getBalance({ address: payee.address }), cost);
  assert.equal(await read(b, "available", [grant]), t.total - cost);
  await write(payer, b, "stop", [grant]);
  const before = await client.getBalance({ address: payer.address });
  const r = await write(payer, b, "refund", [grant]);
  const after = await client.getBalance({ address: payer.address });
  assert.equal(after + r.gasUsed * r.effectiveGasPrice - before, t.total - cost);
  assert.equal(await read(b, "totalEscrow", []), 0n);
  assert.equal(await client.getBalance({ address: b.address }), 0n);
}

// Info: (20261224 - Luphia) 本機儲存只放合成身分。鏈上治理、公司、實名簽發者皆為另行產生的測試帳戶。
async function corporate({ client, write, read, fund }, registry, roles, governance, t) {
  const { company, memoryStore, origin, org, participant } = await import("../src/test/identity-fixtures.ts");
  const { authorityBasis, loadAuthority, loadLeader, grantMandate, revokeMandate } = await import("../src/server/mandate.ts");
  const { authorityToday, documentCase, draftDocument, signDocument } = await import("../src/server/documents.ts");
  const { documentFields } = await import("../src/lib/document.ts");
  const { verifyPacket } = await import("../src/server/document-evidence.ts");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  process.env.CAFECA_DOCUMENT_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
  process.env.CAFECA_DOCUMENT_STORAGE_KEY = randomBytes(32).toString("base64url");
  const s = memoryStore(), { rep, member, fields, rec } = company(s);
  const peer = participant(s, 3), entity = account(), signer = account();
  await fund(entity);
  delete s.entities[org.toLowerCase()];
  fields.company = rec.entity = entity.address;
  s.entities[entity.address.toLowerCase()] = rec;
  s.chatContacts = { [[member.id, peer.id].sort().join("|")]: { a: member.id, b: peer.id, createdAt: Date.now(), source: "invite" } };
  await write(governance, registry, "setSigner", [signer.address, 1]);
  const expiry = Number((await client.getBlock()).timestamp) + 86400 * 3;
  for (const item of [entity, rep, member, peer]) {
    const args = [item.address, item === entity ? 1 : 0, 2, expiry, keccak256(stringToHex(item.address)), stringToHex("TW"), 1n];
    const hash = await read(registry, "attestDigest", args);
    const r = await write(governance, registry, "attest", [...args, await signer.sign({ hash })]);
    if (item === entity) rec.verified.txHash = rec.application.result.txHash = r.transactionHash;
  }
  const initial = encodeAbiParameters(parseAbiParameters("address, (address, uint128, uint128)[]"), [rep.address, []]);
  await write(entity, roles, "onInstall", [initial]);
  await write(entity, roles, "setMember", [member.address, 1]);
  const facts = async (includePeer = false) => loadAuthority(s, entity.address, member.address, includePeer ? peer.address : undefined);
  await assert.rejects(facts(), /實名資格/);
  await write(governance, registry, "setSigner", [signer.address, 2]);
  rec.application.authority.leader = await loadLeader(entity.address, rep.address, true);
  let revoked;
  await t.test("代表人逐次核准代理與 PKCE，換密鑰使全體舊權杖失效，改用途時撤銷用戶同意", async () => {
    revoked = await companyAgent(rec, entity.address, origin, participant);
  });
  const grant = async () => {
    const f = await facts();
    fields.basis = authorityBasis(f);
    return grantMandate(s, rep.actor, origin, fields, rep.approve("company.delegate", fields), f);
  };
  const id = await grant();
  const draft = { category: "purchase", text: "合成文件", title: "採購", deadline: Date.now() + 3600000, amount: "125",
    counterparty: peer.address, grant: id, attachments: [] };
  const sign = async (who, v) => {
    const step = v.next.step;
    const proof = who.approve(step, documentFields(v.manifest, step, who.address, v.prior));
    return signDocument(s, who.actor, origin, v.manifest.id, step, proof, await facts(who === peer));
  };
  const pending = async () => sign(rep, await sign(member, draftDocument(s, member.actor, draft)));
  const ready = await pending();
  await write(entity, roles, "setMember", [member.address, 0]);
  await assert.rejects(sign(peer, ready), /代表權/);
  assert.equal(documentCase(s, member.actor, ready.manifest.id).packet, undefined);
  await write(entity, roles, "setMember", [member.address, 1]);
  await assert.rejects(sign(peer, ready), /代表權/);
  const cancel = { company: fields.company, id };
  revokeMandate(s, rep.actor, origin, fields.company, id, rep.approve("company.revoke", cancel));
  draft.grant = await grant();
  const done = await sign(peer, await pending());
  const doc = documentCase(s, peer.actor, done.manifest.id);
  assert.equal(authorityToday(s, doc, await facts()), "current");
  await write(entity, roles, "setMember", [member.address, 0]);
  assert.equal(authorityToday(s, doc, await facts()), "changed");
  assert(verifyPacket(doc.packet, publicKey, origin));
  await write(entity, roles, "setMember", [member.address, 2]);
  await write(entity, roles, "setMember", [rep.address, 0]);
  await write(entity, roles, "setMember", [rep.address, 2]);
  await assert.rejects(grant(), /代表權/);
  if (revoked) await revoked();
  await write(governance, registry, "revoke", [rep.address, 4, 2n, "0x"]);
  await assert.rejects(facts(), /實名資格/);
}

async function companyAgent(rec, entity, origin, participant) {
  const { read, update } = await import("../src/server/store.ts");
  const { issueAction } = await import("../src/server/authorization.ts");
  const { managementFields, oauthFields, connectionFields } = await import("../src/lib/agent-consent.ts");
  const ag = await import("../src/server/agents.ts");
  const [rep, user] = await update(s => {
    rec.application.authority.manageAgents = true;
    (s.entities ??= {})[entity.toLowerCase()] = rec;
    return [participant(s, 1), participant(s, 4)];
  });
  const auth = async (a, purpose, fields) => ({
    actor: a.actor, origin, proof: a.sign(await update(s => issueAction(s, a.actor, origin, purpose, fields))),
  });
  const resource = origin + "/mcp";
  const settings = { name: "合成服務", purpose: "發送測試行程和排程更新資訊", scopes: ["notify"], redirectUris: ["https://example.test/return"] };
  const check = () => ag.companyAgents(rep.address, entity);
  const initial = await check();
  assert(initial.usable);
  const create = await auth(rep, "agent.manage", managementFields(entity, "", "register", initial.version, settings));
  await assert.rejects(ag.registerAgent(create, entity, { ...settings, scopes: ["chat"] }), /已變更/);
  const { agent, clientSecret } = await ag.registerAgent(create, entity, settings);
  const { id } = agent;
  const client = await ag.authenticateClient(id, clientSecret);
  const verifier = randomBytes(32).toString("base64url");
  const p = { client_id: id, redirect_uri: settings.redirectUris[0], response_type: "code", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), state: "demo", resource, scope: "agent" };
  const approval = await auth(rep, "agent.oauth", oauthFields(agent.version, resource, p));
  await assert.rejects(ag.approveAuthorize(approval, { ...p, state: "other" }, resource, true), /已變更/);
  const { redirect } = await ag.approveAuthorize(approval, p, resource, true);
  const code = new URL(redirect).searchParams.get("code");
  assert(code);
  const pair = await ag.exchangeCode(client, code, p.redirect_uri, verifier);
  assert(pair.refresh_token);
  assert.equal((await ag.verifyAccessToken(pair.access_token, resource)).id, id);
  await assert.rejects(ag.exchangeCode(client, code, p.redirect_uri, verifier), /授權碼/);
  const rotate = await auth(rep, "agent.manage", managementFields(entity, id, "rotate-secret", agent.version));
  const rotated = await ag.rotateAgentSecret(rotate, id);
  await assert.rejects(ag.rotateAgentSecret(rotate, id), /已變更/);
  await assert.rejects(ag.verifyAccessToken(pair.access_token, resource), /無效/);
  await assert.rejects(ag.authenticateClient(id, clientSecret), /驗證失敗/);
  await assert.rejects(ag.issueTokens(client, resource), /變動/);
  const next = await ag.authenticateClient(id, rotated.clientSecret);
  await assert.rejects(ag.refreshTokens(next, pair.refresh_token), /無效/);
  const options = { agentId: id, scopes: ["notify"], days: 30 };
  const link = await auth(user, "agent.connect", connectionFields(ag.consentTarget(await read(), next, user.address), options));
  await ag.connectAgent(user.actor, options, origin, link.proof);
  const change = async param => {
    const target = (await check()).agents[0];
    const grant = await auth(rep, "agent.manage", managementFields(entity, id, "update", target.version, param));
    await ag.updateAgent(grant, id, param);
  };
  await change({ purpose: "發送測試訂單與配送進度資訊" });
  assert.equal((await ag.connectInfo(id, user.address)).connection.status, "revoked");
  const token = async () => (await ag.issueTokens(await ag.authenticateClient(id, rotated.clientSecret), resource)).access_token;
  const previous = await token();
  await change({ status: "disabled" });
  await change({ status: "active" });
  await assert.rejects(ag.verifyAccessToken(previous, resource), /無效/);
  const current = await token();
  assert.equal((await ag.verifyAccessToken(current, resource)).id, id);
  return async () => {
    await assert.rejects(ag.verifyAccessToken(current, resource), /代表權/);
    await assert.rejects(ag.authenticateClient(id, rotated.clientSecret), /代表權/);
    assert(!(await check()).usable);
  };
}

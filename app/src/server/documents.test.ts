import assert from "node:assert/strict";
import { before, test } from "node:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { company, memoryStore, org, origin, participant } from "../test/identity-fixtures";
import { documentFields, type Draft, type DocumentView, type Step } from "@/lib/document";
import { authorityToday, documentCase, documentIndex, draftDocument, signDocument, parseDraft } from "./documents";
import { verifyPacket } from "./document-evidence";
import { grantMandate, revokeMandate } from "./mandate";
import { openDocument, storageKey } from "./document-storage";
import { emptyStore } from "./store";
import { initialize } from "./federation/vault";
import { rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } from "./rotation/identity-rotation";
import { invalidateKey } from "./access";

const signing = generateKeyPairSync("ed25519");
before(() => {
  process.env.CAFECA_DOCUMENT_STORAGE_KEY = randomBytes(32).toString("base64url");
  process.env.CAFECA_DOCUMENT_SIGNING_KEY = signing.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
});

function setup(corporate = false) {
  const s = memoryStore();
  const { rep, member, fields, facts } = company(s);
  const peer = participant(s, 3), other = participant(s, 4);
  s.chatContacts = { [[member.id, peer.id].sort().join("|")]: { a: member.id, b: peer.id, createdAt: Date.now(), source: "invite" } };
  const grant = corporate ? grantMandate(s, rep.actor, origin, fields, rep.approve("company.delegate", fields), facts) : "";
  const draft: Draft = { title: "測試採購", text: "合約原件\n第一條", attachments: [{ name: "樣本.txt", text: "附件內容" }],
    category: "purchase", deadline: Date.now() + 600000, amount: "123", counterparty: peer.address, grant };
  const view = draftDocument(s, member.actor, draft);
  const id = view.manifest.id;
  function approve(a: typeof member, v: DocumentView, op = v.next!.step as Step) {
    return a.approve(op, documentFields(v.manifest, op, a.address, v.prior));
  }
  function sign(a: typeof member, v: DocumentView) {
    const checked = a.id === peer.id ? { ...facts, counterparty: { ...facts.credentials[2], account: peer.address } } : facts;
    return signDocument(s, a.actor, origin, v.manifest.id, v.next!.step, approve(a, v), corporate ? checked : undefined);
  }
  return { s, member, rep, peer, other, facts, grant, draft, view, id, approve, sign };
}

test("個人定稿加密保管，未簽名不外送。相對人確認後可獨立查驗原件與附件", () => {
  const { s, member, peer, other, view, id, sign } = setup();
  assert.equal(JSON.stringify(s.documents).includes("附件內容"), false);
  assert.equal(documentIndex(s, peer.actor).rows.length, 0);
  assert.throws(() => documentCase(s, peer.actor, id));
  const v = sign(member, view);
  assert.throws(() => sign(member, v));
  assert.equal(documentIndex(s, peer.actor).rows[0].next?.actor, peer.address);
  assert.equal(sign(peer, v).status, "completed");
  assert.throws(() => documentCase(s, other.actor, id));
  assert.throws(() => sign(peer, v), /結束/);
  const packet = documentCase(s, peer.actor, id).packet!;
  assert.ok(verifyPacket(packet, signing.publicKey, origin));
  assert.equal(verifyPacket(packet, signing.publicKey, "https://unknown.test"), false);
  assert.equal(verifyPacket(packet, generateKeyPairSync("ed25519").publicKey, origin), false);
  for (const change of ["附件", "原文", "金額", "簽章"]) {
    const bad = structuredClone(packet);
    if (change === "附件") bad.receipt.manifest.attachments[0].text += "別的內容";
    if (change === "原文") bad.receipt.manifest.text += "新增";
    if (change === "金額") bad.receipt.manifest.amount = "1234";
    if (change === "簽章") bad.receipt.signatures.pop();
    assert.equal(verifyPacket(bad, signing.publicKey, origin), false);
  }
  s.documents![id].audience.push(other.address);
  assert.throws(() => documentCase(s, other.actor, id), /解封/);
});

test("換版使舊核准無效，拒簽或取消不產生完成包", () => {
  const { s, member, peer, view, id, draft, approve, sign } = setup();
  const first = sign(member, view);
  const proof = approve(peer, first);
  const next = draftDocument(s, member.actor, { ...draft, amount: "199" }, id);
  assert.equal(next.manifest.parent, first.digest);
  assert.equal(next.manifest.version, 2);
  assert.throws(() => signDocument(s, peer.actor, origin, id, "document.accept", proof));
  const pending = sign(member, next);
  assert.throws(() => signDocument(s, peer.actor, origin, next.manifest.id, "document.accept", proof));
  assert.equal(signDocument(s, peer.actor, origin, next.manifest.id, "document.cancel", approve(peer, pending, "document.cancel")).status, "cancelled");
  assert.throws(() => sign(peer, pending));
  assert.equal(documentCase(s, member.actor, next.manifest.id).packet, undefined);
});

test("拒收隱藏指令字元、動態檔案、不正確的金額與期限，不能轉送給不認識的人", () => {
  const { s, draft, other, member } = setup();
  for (const p of [{ text: "abc\u202edef" }, { amount: "1e2" }, { deadline: Date.now() },
    { attachments: [{ name: "y.html", text: "X" }] }, { attachments: [...draft.attachments, ...draft.attachments] }]) {
    assert.throws(() => parseDraft({ ...draft, ...p }));
  }
  assert.throws(() => draftDocument(s, member.actor, { ...draft, counterparty: other.address }), /聯絡/);
});

test("企業須委任人及受任人各自確認，覆核前不交付，簽完保留歷史權限", () => {
  const { s, rep, member, peer, view, grant, id, sign } = setup(true);
  assert.throws(() => sign(rep, view));
  const first = sign(member, view);
  assert.equal(documentIndex(s, peer.actor).rows.length, 0);
  const second = sign(rep, first);
  assert.equal(second.next?.actor, peer.address);
  assert.equal(sign(peer, second).status, "completed");
  revokeMandate(s, rep.actor, origin, org, grant, rep.approve("company.revoke", { company: org, id: grant }));
  assert.equal(documentIndex(s, peer.actor).rows[0].status, "completed");
  const packet = documentCase(s, peer.actor, id).packet!;
  assert.ok(verifyPacket(packet, signing.publicKey, origin));
  assert.equal(packet.receipt.signatures.length, 3);
});

test("企業覆核後仍要查驗委任、角色、實名、額度與簽署裝置", () => {
  for (const action of ["revoke", "leave", "nonce", "lost", "self"]) {
    const { s, rep, member, facts, peer, view, grant, draft, sign } = setup(true);
    assert.throws(() => draftDocument(s, member.actor, { ...draft, amount: "501" }));
    const v = sign(rep, sign(member, view));
    if (action === "revoke") revokeMandate(s, rep.actor, origin, org, grant, rep.approve("company.revoke", { company: org, id: grant }));
    if (action === "leave") facts.memberRole = 0;
    if (action === "nonce") facts.credentials[0].nonce = "2";
    if (action === "lost") invalidateKey(s, member.id, member.keyId);
    if (action === "self") s.kyc[peer.id] = s.kyc[rep.id];
    assert.throws(() => sign(peer, v));
  }
});

test("關帳前檢查未結文件、企業委任及尚未部署的主人地址，無法解密時不推定已結案", async () => {
  const { blockersOf } = await import("./accounts");
  const { s, member, peer, other, view, id, sign } = setup();
  assert.deepEqual(blockersOf(s, peer.address), []);
  assert.deepEqual(blockersOf(s, member.id), ["有尚未結束的簽署文件"]);
  const waiting = sign(member, view);
  assert.deepEqual(blockersOf(s, peer.id), ["有尚未結束的簽署文件"]);
  sign(peer, waiting);
  assert.deepEqual(blockersOf(s, member.id), []);
  s.documents![id].body = "corrupt";
  assert.deepEqual(blockersOf(s, member.id), ["無法確認文件結案狀態"]);
  assert.deepEqual(blockersOf(s, other.id), []);
  s.borgOwners = { [other.id]: { owner: org } as never };
  assert.match(blockersOf(s, other.id)[0], /BORG/);
  const companyCase = setup(true);
  assert.ok(blockersOf(companyCase.s, companyCase.member.id).some(row => row.includes("企業委任")));
  companyCase.s.accountDeletions = { [companyCase.peer.id]: { status: "scheduled", closingAt: Date.now() } as never };
  assert.throws(() => documentIndex(companyCase.s, companyCase.peer.actor), /登入/);
});
test("完成證據與目前代表權分開查，離職、逾期、撤回及鏈查詢失敗不能顯示仍有效", () => {
  const { s, rep, member, facts, peer, view, grant, sign, id } = setup(true);
  sign(peer, sign(rep, sign(member, view)));
  const doc = documentCase(s, peer.actor, id);
  assert.equal(authorityToday(s, doc, facts), "current");
  assert.equal(authorityToday(s, doc, null), "unknown");
  assert.equal(authorityToday(s, doc, { ...facts, memberRole: 0 }), "changed");
  assert.equal(authorityToday(s, doc, facts, Number(doc.manifest.company!.expiresAt)), "expired");
  revokeMandate(s, rep.actor, origin, org, grant, rep.approve("company.revoke", { company: org, id: grant }));
  assert.equal(authorityToday(s, doc, null), "revoked");
  assert.ok(verifyPacket(doc.packet!, signing.publicKey, origin));
});

test("文件密鑰輪替保留完成證據、讀者與原件，舊鑰及錯配目標不得重新開啟", async () => {
  const { s, member, peer, view, id, sign } = setup();
  sign(peer, sign(member, view));
  const store = { ...emptyStore(), documents: s.documents };
  const source = { ...temporaryKeys(), document: storageKey() };
  const target = { ...temporaryKeys(), document: randomBytes(32) };
  const env = { PUBLIC_ORIGIN: origin, CAFECA_FEDERATION: "private", CAFECA_IDENTITY_VAULT_KEY: source.vault.toString("hex"),
    CAFECA_RECORD_SECRET: source.record, SESSION_SECRET: source.session };
  const prior = { ...process.env };
  try {
    Object.assign(process.env, env);
    await initialize(store, "private");
    const input = { source, target, documents: [], origins: [] };
    const initial = structuredClone(store);
    const { projection, verified } = await rotateIdentityData(store, input);
    assert.equal(verified.files, 1);
    const packet = rotationPacket(store, projection, target);
    const next = verifyRotationPacket(store, packet, target);
    const file = next.documents![id];
    assert.deepEqual(initial, store);
    assert.deepEqual(file.audience, store.documents![id].audience);
    assert.notEqual(file.body, store.documents![id].body);
    assert.ok(!JSON.stringify(next).includes("附件內容") && !packet.includes("附件內容"));
    assert.throws(() => openDocument(id, file, source.document), /解封/);
    assert.deepEqual(openDocument(id, file, target.document), openDocument(id, store.documents![id]));
    process.env.CAFECA_DOCUMENT_STORAGE_KEY = target.document.toString("base64url");
    assert.ok(verifyPacket(documentCase({ ...s, documents: next.documents }, peer.actor, id).packet!, signing.publicKey, origin));
    assert.throws(() => verifyRotationPacket(store, packet, { ...target, document: randomBytes(32) }), /SNAPSHOT_CHANGED/);
    await assert.rejects(rotateIdentityData(store, { ...input, target: temporaryKeys() }), /DOCUMENT_KEYS_REQUIRED/);
    store.documents![id].audience.reverse();
    await assert.rejects(rotateIdentityData(store, input), /解封/);
  } finally {
    for (const k of Object.keys(env)) if (!(k in prior)) delete process.env[k];
    Object.assign(process.env, prior);
  }
});

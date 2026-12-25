import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { constants, cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { companyFixture } from "../../app/scripts/identity-anvil.mjs";
import { credential, install, localPort, runServer } from "./browser-fixtures.mjs";

const click = (p, name) => p.getByRole("button", { name, exact: true }).click();
const confirm = (p, label) => click(p.getByTestId("confirm-dialog"), label);
const hex = () => randomBytes(32).toString("hex");
const name = "合成企業", ubn = "00000005";
const next = days => {
  const d = new Date(Date.now() + days * 86400_000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

async function registryStub(t) {
  const api = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify([{ Business_Accounting_NO: ubn, Company_Name: name, Company_Status_Desc: "核准設立",
      Responsible_Name: "合成代表", Change_Of_Approval_Data: "1140101" }]));
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => new Promise(done => api.close(done)));
  return "http://127.0.0.1:" + api.address().port;
}

async function authorize(p, label) {
  await p.getByLabel(/我已閱讀本版/).check();
  await click(p, label + " · 第 1 版");
  await confirm(p, "以 Passkey 確認");
  await p.getByText("確認本次簽署").waitFor({ state: "hidden" });
}

test("企業從申請、複核、委任到三方簽署及撤權，舊案獨立驗章", { timeout: 120000 }, async t => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "cafeca-company-"));
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const opts = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: p => !/^(\.env.*|data|data-next|migration-control|document\.env)$/.test(basename(p)) };
  cpSync(".next/standalone", root, opts);
  for (const dir of [".next/static", "content", "public"]) cpSync(dir, join(root, dir), opts);
  process.chdir(root);
  for (const key of Object.keys(process.env)) if (/^(CAFECA_|BORG_|CALOUD_|PKCS11_|KEY_BACKEND|GCIS_|RPC_)/.test(key)) delete process.env[key];
  const chain = await companyFixture(t);
  const port = await localPort(), issuer = "http://localhost:" + port;
  const { privateKey } = generateKeyPairSync("ed25519"), key = createPublicKey(privateKey);
  const env = { ...chain.env, CALOUD_ENV: "", CAFECA_BACKGROUND_JOBS: "off", CAFECA_MODE: "development", KEY_BACKEND: "local", PUBLIC_ORIGIN: issuer,
    HOSTNAME: "127.0.0.1", PORT: port, SESSION_SECRET: hex(), NEXT_TELEMETRY_DISABLED: "1",
    GCIS_COMPANY_URL: await registryStub(t), CAFECA_DOCUMENT_STORAGE_KEY: randomBytes(32).toString("base64url"),
    CAFECA_DOCUMENT_SIGNING_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    CAFECA_DEPLOYMENT: JSON.stringify({ chainId: 31337, deployed: true, ...chain.deployment,
      factory: "0x" + "1".repeat(40), accountImpl: "0x" + "2".repeat(40), keyring: "0x" + "3".repeat(40) }) };
  Object.assign(process.env, env);
  const { rootKeyIdOf, predictAccount } = await import("../../app/src/server/passkey-auth/identities.ts");
  const { update } = await import("../../app/src/server/store.ts");
  const { verifyPacket } = await import("../../app/src/server/document-evidence.ts");
  const staff = credential(), people = [credential(), credential(), credential()];
  const accounts = people.map(({ pub }) => predictAccount("0x" + "1".repeat(40), "0x" + "2".repeat(40), pub.qx, pub.qy));
  await chain.setup(accounts);
  await update(s => {
    s.identities = {};
    s.identityKeys = {};
    for (const [i, address] of accounts.entries()) {
      const pub = people[i].pub, id = address.toLowerCase();
      const keyId = rootKeyIdOf(pub.qx, pub.qy), rpIdHash = "0x" + createHash("sha256").update("localhost").digest("hex");
      s.identities[id] = { id, rootKeyId: keyId, factoryKind: "v2", createdAt: Date.now(), source: "register" };
      s.identityKeys[id] = { [keyId]: { ...pub, rpIdHash, keyClass: 1, addedAt: 1, source: "register" } };
      s.kyc[id] = { level: 2, idHash: "0x" + hex(), cases: [{ status: "approved", fields: { name: ["合成代表", "合成成員", "合成客戶"][i] } }] };
    }
    const [a, b] = accounts.slice(1).map(v => v.toLowerCase()).sort();
    s.chatContacts = { [[a, b].join("|")]: { a, b, createdAt: Date.now(), source: "invite" } };
    s.entities = { [chain.entity.toLowerCase()]: { entity: chain.entity, creator: accounts[0], createdAt: Date.now() } };
    // Info: (20261225 - Luphia) 另設管理員，複核人員本身只持有 KYC 角色。
    s.staff = { moderator: { id: "moderator", name: "合成管理員", passkeys: [{ ...credential().pub, label: "管理", addedAt: 1 }],
      active: true, roles: ["admin"], createdAt: 1, createdBy: "test" }, review: { id: "review", name: "合成審核員", passkeys: [{ ...staff.pub, label: "複核", addedAt: 1 }],
      active: true, roles: ["kyc"], createdAt: 1, createdBy: "test" } };
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const pages = await Promise.all([...people, staff].map((passkey, i) => install(browser, passkey, issuer, assert.fail,
    i === 1 ? { width: 390, height: 844 } : { width: 1320, height: 915 })));
  const [rep, member, peer, admin] = pages;
  const errors = [];
  for (const p of pages) {
    p.on("pageerror", e => errors.push(e.name));
    p.on("response", r => {
      if (r.status() >= 400 && !r.url().endsWith("/api/rpc")) t.diagnostic(r.status() + " " + new URL(r.url()).pathname);
    });
  }

await runServer(root, env, async () => {
    for (const p of [rep, member, peer]) {
      await p.goto(issuer + "/start?next=%2Fdocuments");
      await click(p, "以此裝置的 Passkey 登入");
      await p.waitForURL(issuer + "/documents");
      await p.getByTestId("terms-read").check();
      await p.getByTestId("terms-accept").click();
      await p.getByTestId("terms-accept").waitFor({ state: "hidden" });
    }
    await rep.goto(issuer + "/company");
    await rep.getByTestId("entity-ubn").fill(ubn);
    await rep.getByTestId("entity-letter").setInputFiles({ name: "synthetic.pdf", mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\nsynthetic") });
    await rep.getByTestId("entity-apply-btn").click();
    await rep.getByText("人工複核中", { exact: true }).waitFor();
    t.diagnostic("同名仍待複核");
    await admin.goto(issuer + "/admin/entity");
    await admin.getByTestId("staff-login").click();
    await admin.getByTestId("entity-review-list").getByRole("button").click();
    const letter = await admin.getByText("開啟授權書（PDF）").getAttribute("href");
    const response = await admin.request.get(issuer + letter);
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), "%PDF-1.7\nsynthetic");
    await admin.getByLabel("外部回查紀錄編號").fill("test-reference");
    await admin.getByLabel(/授權到期/).fill(next(9));
    await admin.getByLabel(/每份文件委任與覆核上限/).fill("5000");
    await admin.getByLabel("已確認可管理企業 AI").check();
    await admin.getByTestId("entity-review-approve").click();
    await confirm(admin, "核准並簽發");
    await admin.getByText("沒有申請").waitFor();
    t.diagnostic("複核及簽發完成");
    await rep.reload();
    await rep.getByLabel("受任成員").selectOption(accounts[1]);
    await rep.getByLabel(/每份上限/).fill("3000");
    await rep.getByLabel(/委任到期/).fill(next(8));
    await click(rep, "檢查委任內容");
    await confirm(rep, "確認委任");
    await rep.getByText(/待簽時重查/).waitFor();
    await rep.getByTestId("entity-agents").click();
    await rep.getByTestId("agent-new").click();
    await rep.getByTestId("agent-name").fill("合成申請追蹤");
    await rep.getByTestId("agent-purpose").fill("將申請進度與系統通知送至會員信箱");
    await rep.getByTestId("agent-save").click();
    await rep.getByTestId("client-secret").waitFor();
    await click(rep, "我已保存");
    const agents = async () => (await (await rep.request.get(issuer + "/api/company/agents?entity=" + chain.entity)).json()).agents;
    assert.equal((await agents())[0].status, "active");
    t.diagnostic("委任與登記代理完成");
    await member.reload();
    await click(member, "新增文件");
    await member.getByLabel("我代表").selectOption({ index: 1 });
    await member.getByLabel("相對人").selectOption(accounts[2]);
    await member.getByLabel("文件名稱").fill("企業合成件");
    await member.getByLabel("總額").fill("2500");
    await member.getByLabel("合約全文").fill("本次為合成本機測試");
    await click(member, "建立定稿並閱讀");
    await authorize(member, "簽署文件");
    await peer.reload();
    await peer.getByRole("button", { name: "新增文件" }).waitFor();
    assert.equal(await peer.getByText("企業合成件").count(), 0);
    await rep.goto(issuer + "/documents");
    await rep.getByText("企業合成件").click();
    await authorize(rep, "代表公司覆核");
    await peer.reload();
    await peer.getByText("企業合成件").click();
    await authorize(peer, "相對人同意簽約");
    const link = await peer.getByText("下載簽署證據包").getAttribute("href");
    const evidence = async () => (await peer.request.get(issuer + link)).json();
    const original = await evidence();
    assert(verifyPacket(original, key, issuer));
    await click(peer, "查詢目前代表權與委任");
    await peer.getByText(/原委任及企業資格仍相符/).waitFor();
    t.diagnostic("三方簽署與查驗完成");
    await admin.locator("select").filter({ has: admin.locator("option[value=approved]") }).selectOption("approved");
    await admin.getByTestId("entity-review-list").getByRole("button").click();
    await admin.getByLabel("撤回原因").fill("結束合成測試");
    await click(admin, "以 Passkey 撤回本站代表權");
    await confirm(admin, "撤回代表權");
    await admin.getByText("沒有申請").waitFor();
    assert.equal((await agents())[0].status, "disabled");
    await click(peer, "查詢目前代表權與委任");
    await peer.getByText(/原委任或代表權已撤回/).waitFor();
    assert.deepEqual(await evidence(), original);
    assert(verifyPacket(original, key, issuer));
    assert.deepEqual(errors, []);
  });
});

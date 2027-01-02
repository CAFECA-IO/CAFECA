// Info: (20270102 - Luphia) 每個映像有獨立目錄，僅交接模型卷中的單一公開資源快取。所有材料均為測試資料。
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogChunks, handoffAssets } from "../../scripts/asset-handoff.mjs";
import { sandbox } from "../test/sandbox";

const storage = ".cafeca-public-assets-v1";
function image(dir: string, revision: string) {
  const root = join(dir, revision);
  const chunks = join(root, ".next/static/chunks");
  const models = join(root, "models");
  const names = [revision.repeat(12) + ".js", revision.repeat(12) + ".css", "shared1234.js"];
  mkdirSync(chunks, { recursive: true });
  mkdirSync(models);
  writeFileSync(join(root, ".cafeca-build-commit"), revision.repeat(40));
  for (const name of names) writeFileSync(join(chunks, name), "public " + name);
  writeFileSync(join(chunks, "private.js.map"), "source");
  writeFileSync(join(models, "model.bin"), "model");
  catalogChunks(root);
  function run(options: Record<string, string | undefined> = {}) {
    const env = {
      CALOUD_ENV: "production", CALOUD_ORIGIN: "https://testsite.caloud.tw", CALOUD_BRANCH: "main",
      CALOUD_COMMIT: revision.repeat(40), CAFECA_DEPLOYMENT_MODE: "web-v1", CAFECA_WEBSITE_POLICY: "fixture",
      CAFECA_BORG_PROFILE: "dedicated-v1", BORG_CHAIN_ID: "13303498",
      CAFECA_ASSET_KEY: "K".repeat(32), CALOUD_GEN_CAFECA_ASSET_KEY: "K".repeat(32), ...options,
    };
    try {
      return handoffAssets(root, env);
    } finally {
      assert.ok(!("CAFECA_ASSET_KEY" in env) && !("CALOUD_GEN_CAFECA_ASSET_KEY" in env));
    }
  }
  const cache = join(models, storage);
  return { root, chunks, names, cache, run, move: (other: { cache: string }) => renameSync(cache, other.cache) };
}

test("換版保留上一版公開的 JS 與 CSS，同一容器重啟不把補檔納入本版", () => {
  const dir = sandbox();
  const a = image(dir, "a"), b = image(dir, "b"), c = image(dir, "c");
  assert.deepEqual(a.run(), { current: 3, added: 0 });
  assert.equal(statSync(a.cache).mode & 0o777, 0o600);
  assert.equal(readFileSync(a.cache).includes("private.js.map"), false);
  a.move(b);
  assert.deepEqual(b.run(), { current: 3, added: 2 });
  for (const name of a.names) assert.equal(readFileSync(join(b.chunks, name), "utf8"), "public " + name);
  assert.equal(b.run()?.added, 0);
  b.move(c);
  assert.equal(c.run()?.added, 2);
  assert.ok(!existsSync(join(c.chunks, a.names[0])));
  assert.ok(existsSync(join(c.chunks, b.names[0])));
  assert.equal(readFileSync(join(c.root, "models/model.bin"), "utf8"), "model");
});

test("候選被拒絕，原容器恢復自己的兩版，後續不傳遞被拒絕的程式", () => {
  const dir = sandbox();
  const a = image(dir, "a"), b = image(dir, "b"), rejected = image(dir, "c"), d = image(dir, "d");
  a.run();
  a.move(b);
  b.run();
  const healthy = readFileSync(b.cache);
  b.move(rejected);
  rejected.run();
  rejected.move(b);
  b.run();
  assert.deepEqual(readFileSync(b.cache), healthy);
  b.move(d);
  d.run();
  assert.ok(existsSync(join(d.chunks, b.names[0])));
  assert.ok(!existsSync(join(d.chunks, rejected.names[0])));
});

test("不接受非原站、錯誤金鑰、被改寫的封包、檔名衝突及符號連結", () => {
  const dir = sandbox();
  const a = image(dir, "a"), b = image(dir, "b");
  a.run();
  a.move(b);
  for (const opt of [{ CALOUD_ORIGIN: "https://othertst.caloud.tw" }, { CALOUD_BRANCH: "develop" },
    { CALOUD_COMMIT: "a".repeat(40) }, { CAFECA_ASSET_KEY: "j".repeat(32) }, { CAFECA_ASSET_KEY: "" }])
    assert.throws(() => b.run(opt));
  const valid = readFileSync(b.cache);
  writeFileSync(b.cache, Buffer.concat([valid, Buffer.from(" ")]));
  assert.throws(() => b.run());
  assert.ok(!existsSync(join(b.chunks, a.names[0])));
  writeFileSync(b.cache, valid);
  writeFileSync(join(b.chunks, "shared1234.js"), "changed");
  assert.throws(() => b.run());
  assert.equal(readFileSync(join(b.chunks, "shared1234.js"), "utf8"), "changed");
  writeFileSync(join(b.chunks, "shared1234.js"), "public shared1234.js");
  renameSync(b.cache, b.cache + ".actual");
  symlinkSync(b.cache + ".actual", b.cache);
  assert.throws(() => b.run());
  assert.deepEqual(readFileSync(b.cache), valid);
});

test("未啟用或非 production 不操作檔案，清單拒絕越界檔名及超額內容", () => {
  assert.equal(handoffAssets("/no-access", { CALOUD_ENV: "production" }), undefined);
  const a = image(sandbox(), "a");
  assert.throws(() => catalogChunks(a.root));
  assert.equal(a.run({ CALOUD_ENV: "staging" }), undefined);
  assert.equal(a.run({ CALOUD_ENV: "verify" }), undefined);
  chmodSync(join(a.root, ".cafeca-chunks"), 0o600);
  for (const name of ["../../../.env", "private.js.map", "abcdefghijkl.json", "/abc/file.png"]) {
    writeFileSync(join(a.root, ".cafeca-chunks"), JSON.stringify([name]));
    assert.throws(() => a.run());
  }
  writeFileSync(join(a.root, ".cafeca-chunks"), JSON.stringify(a.names));
  writeFileSync(join(a.chunks, a.names[0]), Buffer.alloc(8 * 1024 * 1024));
  assert.throws(() => a.run());
  assert.ok(!existsSync(a.cache));
});

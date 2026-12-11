import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveFile } from "./http-range";

const dir = mkdtempSync(path.join(tmpdir(), "range-"));
const file = path.join(dir, "v.mp4");
writeFileSync(file, Buffer.from("0123456789"));
const get = (range?: string) => serveFile(new Request("http://x/", { headers: range ? { range } : {} }), file, "video/mp4");

test("沒有 Range：200 回整個檔案，並宣告支援 Range", async () => {
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("accept-ranges"), "bytes");
  assert.equal(await r.text(), "0123456789");
});

test("Range：206 與正確的 content-range（Safari 的 bytes=0-1、開放結尾、結尾位元組）", async () => {
  let r = await get("bytes=0-1");
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 0-1/10");
  assert.equal(await r.text(), "01");
  r = await get("bytes=4-");
  assert.equal(await r.text(), "456789");
  r = await get("bytes=-3");
  assert.equal(r.headers.get("content-range"), "bytes 7-9/10");
  assert.equal(await r.text(), "789");
  r = await get("bytes=8-100");
  assert.equal(await r.text(), "89");
});

test("超出範圍：416", async () => {
  assert.equal((await get("bytes=20-")).status, 416);
});

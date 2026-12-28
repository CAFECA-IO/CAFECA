"use strict";
// Info: (20261228 - Luphia) 只收固定順序的三個公開檔案。容器無網路，五個新卷必須全空。
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { strict: assert } = require("node:assert");
const sha = data => createHash("sha256").update(data).digest("hex");
const roots = ["/engine", "/boot", "/seats", "/producer", "/reader"];
const files = ["allocation.json", "start.cjs", "borg-chain"];
const sync = path => {
  const fd = fs.openSync(path, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};
async function stage() {
  process.umask(0o077);
  assert.equal(process.getuid(), 0);
  const buffers = [];
  let len = 0;
  for await (const chunk of process.stdin) {
    len += chunk.length;
    assert(len <= 80 * 1024 * 1024);
    buffers.push(chunk);
  }
  const bytes = Buffer.concat(buffers);
  assert.equal(sha(bytes), process.env.PACKAGE_SHA256);
  const lengths = bytes.indexOf(10);
  assert(lengths > 0 && lengths < 64);
  const sizes = JSON.parse(bytes.subarray(0, lengths));
  assert.equal(sizes.length, 3);
  let start = lengths + 1;
  const data = sizes.map(size => {
    assert(Number.isSafeInteger(size) && size > 0);
    start += size;
    return bytes.subarray(start - size, start);
  });
  assert.equal(start, len);
  const plan = JSON.parse(data[0]);
  assert.equal(plan.chain, 0xcafeca);
  assert.equal(plan.sha256, sha(data[2]));
  for (const root of roots) {
    assert(fs.lstatSync(root).isDirectory());
    assert.deepEqual(fs.readdirSync(root), []);
  }
  for (const [i, file] of files.entries()) {
    const path = "/engine/" + file;
    fs.writeFileSync(path, data[i], { flag: "wx", mode: 0o600, flush: true });
    fs.chmodSync(path, i === 2 ? 0o555 : 0o444);
    assert.equal(sha(fs.readFileSync(path)), sha(data[i]));
  }
  require("/engine/start.cjs").checkPlan(plan);
  for (const root of roots) {
    if (root !== "/engine") {
      const permit = root + "/initialize";
      fs.writeFileSync(permit, sha(data[0]) + "\n", { mode: 0o600, flag: "wx", flush: true });
      fs.chownSync(permit, 1000, 1000);
    }
    fs.chmodSync(root, root === "/engine" ? 0o555 : 0o700);
    sync(root);
    if (root !== "/engine") fs.chownSync(root, 1000, 1000);
  }
  console.log(JSON.stringify({ allocation: sha(data[0]), controller: sha(data[1]), binary: sha(data[2]), initialized: false }));
}
stage().catch(() => { console.error("STAGING_REFUSED"); process.exitCode = 1; });

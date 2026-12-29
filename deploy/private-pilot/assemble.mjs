import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

// Info: (20261229 - Luphia) 建置時僅納入已核對的後端 SDK 和本服務，不把錢包、交易工具、站台設定或測試身分送入映像。
const here = import.meta.dirname;
const root = resolve(here, "../..");
const app = createRequire(join(root, "app/package.json"));
const esbuild = app("esbuild");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const sdk = {
  "app/sdk/acceptance.ts": "e1f0d5ab052210c415408dcb2f65970173d0499b3e79f9e673f5fcd062a37471",
  "app/sdk/cafeca-private.ts": "3b8c55cdf2357c27e1a4e97989ff28677c06a7cc11803a26c0e04bbc00ee1940",
  "app/src/lib/acceptance.ts": "5fc4f59ff780cb65d5f958141696c9344c8a7edacc56c4078a74765858903b1d",
};
const inputs = ["runtime", "vault", "session", "view"].map(name => "deploy/private-pilot/" + name + ".mjs");
const out = process.argv[2];
assert.ok(out && isAbsolute(out) && out === resolve(out) && !realpathSync(dirname(out)).startsWith(root + sep) &&
  realpathSync(dirname(out)) !== root && basename(out) !== ".", "Provide a new output path outside the repository");
assert.equal(esbuild.version, "0.28.2");
assert.equal(app("jose/package.json").version, "6.3.0");
for (const [name, pin] of Object.entries(sdk)) assert.equal(digest(readFileSync(join(root, name))), pin);
const { outputFiles, metafile } = await esbuild.build({
  absWorkingDir: root, entryPoints: [inputs[0]], platform: "node", format: "esm", target: "node24",
  bundle: true, write: false, metafile: true, legalComments: "inline", logLevel: "silent", charset: "utf8",
});
const modules = Object.keys(metafile.inputs).sort();
assert.ok([...Object.keys(sdk), ...inputs].every(name => modules.includes(name)));
assert.ok(modules.every(name => Object.hasOwn(sdk, name) || inputs.includes(name) ||
  /^app\/node_modules\/jose\/dist\/webapi\/[a-z0-9_./-]+\.js$/i.test(name)));
assert.equal(outputFiles.length, 1);
const bundle = outputFiles[0].contents;
mkdirSync(out, { mode: 0o700 });
mkdirSync(join(out, ".caloud"), { mode: 0o700 });
const files = {};
function put(name, bytes) {
  writeFileSync(join(out, name), bytes, { flag: "wx", mode: 0o600 });
  files[name] = digest(bytes);
}
put("runtime.mjs", bundle);
put("LICENSE-jose.md", readFileSync(join(root, "app/node_modules/jose/LICENSE.md")));
put("portal.test.mjs", readFileSync(join(here, "portal.test.mjs")));
for (const name of ["Dockerfile", ".dockerignore", ".caloud/compose.yml", ".caloud/verify.yml"]) {
  put(name, readFileSync(join(here, "template", name)));
}
put("manifest.json", JSON.stringify({
  sdkRevision: "bae80faf5a9ee4cb4a0630a0bea931903eaabc90", sdk, esbuild: esbuild.version, jose: "6.3.0",
  modules: modules.length, files,
}, null, 2) + "\n");
console.log(JSON.stringify({ files: Object.keys(files).length, modules: modules.length, runtime: files["runtime.mjs"] }));

import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { keccak256 } from "viem";

// Info: (20261225 - Luphia) 先在 contracts 執行 forge build --offline --ast。以編譯器的 immutableReferences 定位，保留已發布部署產物的完整 metadata。
const out = new URL("../../contracts/out/", import.meta.url);
const read = path => JSON.parse(readFileSync(path, "utf8"));
const declarations = new Map();
function visit(node) {
  if (!node || typeof node !== "object") return;
  if (node.nodeType === "VariableDeclaration" && node.mutability === "immutable") declarations.set(String(node.id), node.name);
  Object.values(node).forEach(visit);
}
const files = new Map();
for (const name of readdirSync(out).filter(s => s.endsWith(".sol")).sort()) {
  for (const file of readdirSync(new URL(name + "/", out)).filter(s => s.endsWith(".json"))) {
    const path = new URL(name + "/" + file, out);
    files.set(file, path);
    visit(read(path).ast);
  }
}
const results = {};
for (const file of readdirSync(new URL("./artifacts/", import.meta.url)).sort()) {
  const name = file.split(".")[0];
  if (!file.endsWith(".json") || ["AttestationRegistry", "TestStable", "AgentBudgetRoles", "AgentServiceBudget", "CafecaCreate3Factory"].includes(name)) continue;
  const { bytecode } = read(new URL("./artifacts/" + file, import.meta.url));
  const build = read(files.get(file));
  const creation = build.bytecode.object;
  const deployed = build.deployedBytecode;
  const index = creation.indexOf(deployed.object.slice(2));
  assert(index > 2 && index % 2 === 0 && creation.length === bytecode.length, name);
  // Info: (20261225 - Luphia) 舊版註解會改變 IPFS 的 metadata 雜湊。只在比對原始碼重編結果時略過該 32 bytes，鏈上核驗仍需完全相同。
  const strip = s => s.replace(/a2646970667358221220[0-9a-f]{64}64736f6c634300081e0033/g, "a2646970667358221220_METADATA_64736f6c634300081e0033");
  assert(strip(creation) === strip(bytecode), name + " creation bytecode mismatch");
  const code = "0x" + bytecode.slice(index, index + deployed.object.length - 2);
  const slots = {};
  for (const [id, entries] of Object.entries(deployed.immutableReferences ?? {})) {
    const label = declarations.get(id);
    assert(label && !slots[label], name + " requires --ast");
    slots[label] = entries.map(({ start, length }) => {
      assert(length === 32 && code.slice(2 + 2 * start, 66 + 2 * start) === "0".repeat(64));
      return start;
    });
  }
  results[name] = { size: (code.length - 2) / 2, runtime: keccak256(code), creation: keccak256(bytecode), slots };
}
const target = new URL("../src/server/activation/fingerprints.json", import.meta.url);
const data = JSON.stringify(results, null, 2) + "\n";
if (process.argv.includes("--check")) assert.equal(readFileSync(target, "utf8"), data);
else writeFileSync(target, data);
console.log("已核對部署產物", Object.keys(results).length);

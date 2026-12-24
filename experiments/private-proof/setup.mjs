import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { Barretenberg, BackendType } from "@aztec/bb.js";

// Info: (20261222 - Luphia) 這一步須明確執行，只下載公開依賴。測試使用本地快取並再核對完整性。
const commit = "9442e5b6856f98b2ec029882d7e90199ecff91ba";
const manifest = (await readFile("dependencies.sha256", "utf8")).trim().split("\n").map((row) => row.split("  "));
if (!existsSync("sha256")) {
  const repo = "target/sha256-" + commit;
  if (!existsSync(repo)) {
    execFileSync("git", ["clone", "--depth", "1", "--branch", "v0.3.0", "--no-checkout",
      "https://github.com/noir-lang/sha256.git", repo]);
  }
  if (execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== commit) throw new Error("SOURCE_CHANGED");
  for (const [expected, file] of manifest) {
    if (!file.startsWith("sha256/")) continue;
    const data = execFileSync("git", ["-C", repo, "show", commit + ":" + file.slice(7)]);
    if (createHash("sha256").update(data).digest("hex") !== expected) throw new Error("SOURCE_CHANGED");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { flag: "wx" });
  }
}
if (!existsSync("crs")) {
  const api = await Barretenberg.new({ backend: BackendType.Wasm, threads: 2, crsPath: process.cwd() + "/crs" });
  await api.destroy();
}
for (const [expected, file] of manifest) {
  if (createHash("sha256").update(await readFile(file)).digest("hex") !== expected) throw new Error("DEPENDENCY_CHANGED");
}
console.log("DEPENDENCIES_OK");

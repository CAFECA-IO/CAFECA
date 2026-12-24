import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { addr, sandbox } from "../test/sandbox";
import type { EntityRecord } from "./store";

sandbox();

test("代表權複核只讀取指定案件原件，拒絕錯誤檔名、目錄、格式、替換內容及連結", async () => {
  const { entityDir, entityEvidence } = await import("./entity");
  const entity = addr(34), id = "a".repeat(16);
  const dir = entityDir(entity, id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "letter.pdf");
  const bytes = Buffer.from("%PDF-1.7\nsynthetic");
  const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const a = { path: "agent", id, letter: "letter.pdf", evidenceHash: digest(bytes) } as NonNullable<EntityRecord["application"]>;
  await writeFile(file, bytes, { mode: 0o600 });
  assert.deepEqual(await entityEvidence(entity, a), bytes);
  await assert.rejects(entityEvidence(entity, { ...a, id: "../" + id }), /案件格式/);
  await assert.rejects(entityEvidence(entity, { ...a, letter: "../letter.pdf" }), /不完整/);
  await assert.rejects(entityEvidence(entity, { ...a, path: "moeaca" }), /不完整/);
  await symlink(file, join(dir, "letter.png"));
  await assert.rejects(entityEvidence(entity, { ...a, letter: "letter.png" }), /無法查驗/);
  await writeFile(file, "%PDF-1.7\nmodified");
  await assert.rejects(entityEvidence(entity, a), /已改變/);
  const text = Buffer.from("plain text");
  await writeFile(file, text);
  await assert.rejects(entityEvidence(entity, { ...a, evidenceHash: digest(text) }), /無效/);
});

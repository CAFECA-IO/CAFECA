import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

// Info: (20261230 - Luphia) 載入專案實際設定，檢查 Next.js 整合的三個外掛能在 ESLint 10 執行。
const lint = new ESLint({ cwd: fileURLToPath(new URL("../../", import.meta.url)) });

test("Next.js 的匯入、無障礙與 React 規則會檢查 TSX", async () => {
  const filePath = "src/components/Example.tsx";
  const [invalid] = await lint.lintText(
    'export default { image: <img src="/icon.svg" title="One" title="Two" /> };',
    { filePath },
  );
  const rules = new Set(invalid.messages.map(message => message.ruleId));
  for (const rule of ["import/no-anonymous-default-export", "jsx-a11y/alt-text", "react/jsx-no-duplicate-props"]) {
    assert.ok(rules.has(rule), rule);
  }
  const [valid] = await lint.lintText("const card = { label: <span>CAFECA</span> }; export default card;", { filePath });
  assert.deepEqual(valid.messages, []);
});

test("身分模組仍禁止直接匯入鏈上服務", async () => {
  const [result] = await lint.lintText('import { read } from "@/server/chain"; export { read };', {
    filePath: "src/server/passkey-auth/example.ts",
  });
  assert.ok(result.messages.some(message => message.ruleId === "no-restricted-imports" && message.severity === 2));
});

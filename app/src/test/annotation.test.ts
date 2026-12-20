import assert from "node:assert/strict";
import { test } from "node:test";
import { Linter } from "eslint";
import annotation from "../../eslint/annotation.mjs";

function check(source: string) {
  return new Linter().verify(source, {
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { cafeca: { rules: { annotation } } },
    rules: { "cafeca/annotation": "error", "no-console": "error" },
  }).map((issue) => issue.messageId);
}

test("註解接受閏日、多行、JSX 和打包指令，略過字串中的註解範例", () => {
  assert.deepEqual(check(`
    // Info: (20240229 - Alex Lee) 支援閏日
    /**
     * ToDo: (20261220 - Luphia)
     * 補充說明
     */
    const url = "https://example.com";
    const item = <p>{/* Info: (20261220 - Luphia) 文字 */}</p>;
    import(/* webpackIgnore: true */ url);
    // Deprecated: (20261220 - Luphia) [start] 舊版
    // Deprecated: [end]
  `), []);
});

test("註解拒絕錯誤日期、空白作者、缺失說明、未配對區段及非標準標籤", () => {
  for (const comment of [
    "Info: (20230229 - Luphia) 日期", "Info: (20261220 -  ) 作者", "Info: (20261220 - Luphia)",
    "Deprecated: [end]", "TODO: (20261220 - Luphia) 修正", "沒有標籤",
  ]) assert.deepEqual(check("// " + comment), ["format"]);
  assert.deepEqual(check("// Deprecated: (20261220 - Luphia) [start] 舊版"), ["unclosed"]);
});

test("暫時停用 ESLint 需緊接清理註記且僅限指定規則的下一行", () => {
  const note = "// Deprecated: (20261220 - Luphia) remove eslint-disable\n";
  const directive = "// eslint-disable-next-line no-console\nconsole.log(1);";
  assert.deepEqual(check(note + directive), []);
  assert.deepEqual(check(directive), ["disable"]);
  assert.deepEqual(check(note + "\n" + directive), ["disable"]);
  assert.deepEqual(check(note + "// eslint-disable-next-line\nconsole.log(1);"), ["disable"]);
  assert.deepEqual(check(note + "console.log(1); // eslint-disable-line no-console"), ["disable"]);
});

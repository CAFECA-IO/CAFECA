const header = /^(Info|ToDo|Deprecated): \((\d{4})(\d{2})(\d{2}) - ([^()\r\n]+)\)\s+(\S[\s\S]*)$/;

function parse(value) {
  const match = header.exec(value);
  if (!match) return;
  const [, kind, year, month, day, author, message] = match;
  const date = `${year}-${month}-${day}`;
  if (!author.trim() || new Date(date).toJSON()?.slice(0, 10) !== date) return;
  return { kind, message };
}

/**
 * Info: (20261220 - Luphia)
 * 從語法分析器取得註解，避免把字串裡的 URL 或 SDK 範例當成獨立註解。
 * @type {import("eslint").Rule.RuleModule}
 */
const annotationRule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      format: "請使用 Info、ToDo 或 Deprecated，並填入 (YYYYMMDD - 作者) 和說明。",
      disable: "請在 eslint-disable-next-line 指定規則，並於上一行標記 Deprecated: (YYYYMMDD - 作者) remove eslint-disable。",
      unclosed: "請以 Deprecated: [end] 結束停用區段。",
    },
  },
  create(context) {
    return {
      Program() {
        const blocks = [];
        let disableLine = 0;
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === "Shebang") continue;
          const value = comment.value.replace(/^\s*[*!]\s?/gm, "").trim();
          if (/^(?:turbopackIgnore|webpackIgnore): true$/.test(value)) continue;
          if (/^eslint-disable\b/.test(value)) {
            if (comment.loc.start.line !== disableLine || !/^eslint-disable-next-line\s+[\w@/-]+/.test(value)) {
              context.report({ loc: comment.loc, messageId: "disable" });
            }
            continue;
          }
          if (value === "Deprecated: [end]" && blocks.pop()) continue;
          const annotation = parse(value);
          if (!annotation) {
            context.report({ loc: comment.loc, messageId: "format" });
          } else if (annotation.kind === "Deprecated") {
            if (annotation.message === "remove eslint-disable") disableLine = comment.loc.end.line + 1;
            if (annotation.message.startsWith("[start] ")) blocks.push(comment);
          }
        }
        for (const block of blocks) context.report({ loc: block.loc, messageId: "unclosed" });
      },
    };
  },
};

export default annotationRule;

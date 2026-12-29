import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

const target = "public/present";
const hash = (bytes, format = "hex") => createHash("sha256").update(bytes).digest(format);
const artifacts = {};
async function save(name, content) {
  await writeFile(join(target, name), content);
  artifacts[name] = hash(content);
}
await mkdir(target, { recursive: true });
const icon = await readFile("src/app/icon.svg");
for (const size of [192, 512]) {
  const border = Math.round(size / 6);
  const png = await sharp(icon, { density: 1800 }).resize(size - border * 2)
    .extend({ top: border, left: border, bottom: border, right: border, background: "#fff" })
    .flatten({ background: "#fff" }).png().toBuffer();
  await save("mark-" + size + ".png", png);
}
await save("manifest.webmanifest", JSON.stringify({
  name: "CAFECA 當面證明", short_name: "當面證明", lang: "zh-Hant", id: "./index.html",
  start_url: "./index.html", scope: "./", display: "standalone",
  background_color: "#f8f6fa", theme_color: "#77338a",
  icons: [192, 512].map(n => ({ src: "./mark-" + n + ".png", sizes: n + "x" + n, type: "image/png" })),
}));

// Info: (20261229 - Luphia) 獨立文件不經 Next.js 版面與帳戶服務。所有程式和樣式隨包交付，無須連到指定伺服器。
const result = await build({
  entryPoints: ["src/presentation/main.tsx"], write: false, outdir: target,
  platform: "browser", format: "iife", target: ["chrome110", "safari17", "firefox119"],
  jsx: "automatic", bundle: true, minify: true, legalComments: "eof", charset: "utf8",
  define: { "process.env.NODE_ENV": '"production"' },
});
const pick = ext => result.outputFiles.find(f => f.path.endsWith(ext)).text.replace(/\r\n?/g, "\n");
const js = pick(".js"), css = pick(".css");
if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw new Error("Unsafe inline block");
const rules = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'", "connect-src 'none'",
  "img-src 'self' blob: data:", "worker-src 'self'", "media-src blob:", "manifest-src 'self'",
  "script-src 'sha256-" + hash(js, "base64") + "'", "style-src 'sha256-" + hash(css, "base64") + "'",
];
const links = '<link rel="manifest" href="./manifest.webmanifest"><link rel="apple-touch-icon" href="./mark-192.png"><link rel="icon" href="./mark-192.png">';
const document = [
  '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">',
  '<meta http-equiv="Content-Security-Policy" content="' + rules.join("; ") + '">',
  '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>CAFECA｜當面出示與查驗</title><meta name="theme-color" content="#77338a">',
  links,
  '<style>' + css + '</style></head><body><div id="root"><p>請開啟 JavaScript 以執行本機查驗。</p></div>',
  '<script>' + js + '</script></body></html>',
].join("");
const template = await readFile("src/presentation/worker.js", "utf8");
// Info: (20261229 - Luphia) 頁面、入口及快取共用同一版號。先算未嵌入版號的內容，避免摘要互相依賴。
const portable = document.replace(links, '<link rel="icon" href="data:image/svg+xml;base64,' + icon.toString("base64") + '">');
const version = hash(JSON.stringify([template, artifacts, document, portable])).slice(0, 20);
const stamp = html => html.replace("<head>", '<head><meta name="cafeca-build" content="' + version + '">');
await save("index.html", stamp(document));
await save("portable.html", stamp(portable));
const worker = template.replace("__ASSETS__", JSON.stringify(artifacts))
  .replace("__VERSION__", version);
await save("sw.js", worker);
console.log("CAFECA face-to-face", version, "· SHA-256", artifacts["index.html"]);

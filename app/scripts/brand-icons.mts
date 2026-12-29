import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { CafecaMark, CafecaWordmark, cafecaPurple } from "../src/components/cafeca-logo";

// Info: (20261229 - Luphia) 由同一份向量產生 Next.js 的三種靜態圖示，ICO 內嵌 64 像素 PNG。
const svg = renderToStaticMarkup(createElement(CafecaMark, { fill: cafecaPurple }))
  .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
const png = (size: number) => sharp(Buffer.from(svg), { density: 768 }).resize(size).png();
const image = await png(64).toBuffer();
const header = Buffer.from([0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
header.writeUInt32LE(image.length, 14);
await writeFile("src/app/favicon.ico", Buffer.concat([header, image]));
await writeFile("src/app/icon.svg", svg + "\n");
await mkdir("public/brand", { recursive: true });
const wordmark = renderToStaticMarkup(createElement(CafecaWordmark))
  .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" width="208" height="56" ')
  .replace(">", "><style>@media(prefers-color-scheme:dark){.cafeca-symbol{fill:#da97ec}.cafeca-letters{fill:#f9f4fd}}</style>");
await writeFile("public/brand/cafeca.svg", wordmark + "\n");
await png(132).extend({ top: 24, left: 24, bottom: 24, right: 24, background: "white" })
  .flatten({ background: "white" }).toFile("src/app/apple-icon.png");

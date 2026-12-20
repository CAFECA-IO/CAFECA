import { promises as fs } from "fs";
import path from "path";
import { isAddress } from "viem";
import { caseDir, readOcr } from "@/server/kyc-pipeline";
import { findCase } from "@/server/kyc-queue";
import { audit, requireReviewer } from "@/server/kyc-review";
import { serveFile } from "@/server/http-range";
import { REVIEW_VIDEO } from "@/server/retention";
import { handle, HttpError } from "@/server/session";

/** Info: (20261211 - Luphia) 同一支影片同時被要求轉檔時只轉一次 */
const converting = new Map<string, Promise<string | null>>();

/**
 * Info: (20261211 - Luphia)
 * 後台播放用的臉部影像：第一次播放時轉成 MP4（H.264，所有瀏覽器都能播、能拖曳），之後沿用。
 * 轉檔失敗（例如伺服器沒有 ffmpeg）時退回原檔。
 */
async function playable(dir: string, original: string): Promise<{ file: string; type: string }> {
  const fallback = { file: path.join(dir, original), type: original.endsWith("mp4") ? "video/mp4" : "video/webm" };
  const out = path.join(dir, REVIEW_VIDEO);
  if (await fs.stat(out).then((s) => s.size > 0, () => false)) return { file: out, type: "video/mp4" };
  let p = converting.get(out);
  if (!p) {
    p = import("@/server/kyc-ml/media")
      .then(({ reviewMp4 }) => reviewMp4(path.join(dir, original), out))
      .then(() => out)
      .catch((e) => {
        console.warn("[kyc] 臉部影像轉檔失敗，改送原檔：", e instanceof Error ? e.message : e);
        return null;
      })
      .finally(() => converting.delete(out));
    converting.set(out, p);
  }
  const done = await p;
  return done ? { file: done, type: "video/mp4" } : fallback;
}

/** Info: (20261020 - Luphia) 複核人員檢視案件檔案（只有浮水印版證件、臉部影像與遮罩後的 OCR 文字）；每次檢視都寫入稽核紀錄 */
export const GET = handle(async (req: Request) => {
  const who = await requireReviewer("kyc");
  const q = new URL(req.url).searchParams;
  const account = q.get("account") ?? "";
  const id = q.get("case") ?? "";
  const kind = q.get("kind") as "front" | "back" | "face" | "ocr";
  if (!isAddress(account) || !["front", "back", "face", "ocr"].includes(kind)) throw new HttpError(400, "參數錯誤");
  const c = await findCase(account, id);
  if (!c) throw new HttpError(404, "找不到案件");
  if (c.purgedAt) throw new HttpError(410, "這個案件的檔案已依保存期限刪除");
  if (kind === "ocr") {
    // Info: (20261020 - Luphia) OCR 診斷文字（統一編號與長數字已遮罩）
    const ocr = await readOcr(account, id).catch(() => null);
    await audit({ who, action: "view", account, caseId: id, kind });
    return Response.json({ ocr }, { headers: { "cache-control": "no-store" } });
  }
  const dir = caseDir(account, id);
  if (!(await fs.stat(path.join(dir, c.files[kind])).then(() => true, () => false))) throw new HttpError(404, "找不到檔案");
  // Info: (20261211 - Luphia) 影片播放會分段要求（Range），只在第一段記一次稽核
  const range = req.headers.get("range");
  if (!range || /^bytes=0-/.test(range)) await audit({ who, action: "view", account, caseId: id, kind });
  if (kind !== "face") return serveFile(req, path.join(dir, c.files[kind]), "image/jpeg");
  const v = await playable(dir, c.files.face);
  return serveFile(req, v.file, v.type);
});

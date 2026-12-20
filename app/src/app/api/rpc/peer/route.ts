import { readFile } from "node:fs/promises";

const headers = { "cache-control": "no-store" };

/** Info: (20261220 - Luphia) 測試網從固定的站點驗證連線來源。外部請求不能指定檔案、修改挑戰或取得原碼。 */
export async function GET() {
  const file = process.env.CAFECA_PEER_PROOF;
  if (file && process.env.CAFECA_BORG_NODE === "1" && process.env.CALOUD_ENV !== "verify") {
    try {
      const { proof, expires } = JSON.parse(await readFile(file, "utf8"));
      const remaining = expires - Date.now();
      if (remaining > 0 && remaining <= 10_000 && typeof proof === "string" && /^[0-9a-f]{64}$/.test(proof))
        return Response.json({ proof }, { headers });
    } catch {
      // Info: (20261220 - Luphia) 沒有待驗證的連線時，不存在摘要檔。
    }
  }
  return new Response(null, { status: 404, headers });
}

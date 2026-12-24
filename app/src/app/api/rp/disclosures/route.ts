import { createDisclosure, fetchPackage, requireRp, rpDisclosures } from "@/server/disclosure";
import { response } from "@/server/federation/http";
import { ensure } from "@/server/federation/vault";
import { bounded } from "@/server/migration/transport";

// Info: (20261222 - Luphia) 伺服器對伺服器。隱私模式只接受本機構收據。回應與錯誤都不快取。
export function POST(req: Request) {
  return response(async () => {
    const rp = await requireRp(req);
    const data = await bounded(req.body, 256 * 1024);
    const b = await Promise.resolve().then(() => JSON.parse(data)).catch(() => null);
    ensure(b && typeof b === "object" && !Array.isArray(b));
    return createDisclosure(rp, b);
  }, 201);
}

export function GET(req: Request) {
  return response(async () => {
    const rp = await requireRp(req);
    const params = new URL(req.url).searchParams;
    const id = params.get("id");
    ensure(!params.size || (params.size === 1 && id && /^dr[a-f0-9]{16}$/.test(id)));
    if (id) return fetchPackage(rp, id);
    return { disclosures: await rpDisclosures(rp) };
  });
}

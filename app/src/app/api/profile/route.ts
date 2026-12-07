import { getAddress, isAddress } from "viem";
import { handle, HttpError, requireSession } from "@/server/session";
import { read, update, type Store } from "@/server/store";

/**
 * 使用者代稱（聊天、第三方登入用），僅存在伺服器，不上鏈。
 *
 * - 設定與變更都免費；變更後 30 天內不能再變更（避免頻繁換名造成冒用）
 * - 變更後舊代稱保留給原擁有者，其他人不能註冊
 */

const norm = (h: unknown) => (typeof h === "string" ? h.trim().replace(/^@+/, "").toLowerCase() : "");
const valid = (h: string) => /^[a-z0-9_]{3,20}$/.test(h);
export const HANDLE_CHANGE_COOLDOWN_MS = 30 * 86_400_000;

function takenBy(s: Store, h: string): string | undefined {
  return s.handles[h] ?? s.retiredHandles?.[h];
}

/** 下一次可以變更代稱的時間（毫秒；0＝現在就可以） */
function nextChangeAt(s: Store, me: string): number {
  const p = s.profiles[me];
  if (!p?.handle) return 0;
  const last = p.changedAt ?? p.createdAt ?? 0;
  const at = last + HANDLE_CHANGE_COOLDOWN_MS;
  return at > Date.now() ? at : 0;
}

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const body = (await req.json().catch(() => ({}))) as { handle?: unknown };
  const h = norm(body.handle);
  if (!valid(h)) throw new HttpError(400, "代稱需為 3–20 個英文小寫、數字或底線（不含 @）");

  const result = await update((s) => {
    const cur = s.profiles[me]?.handle;
    if (cur === h) return { handle: h, changed: false };
    const owner = takenBy(s, h);
    if (owner && owner !== me) throw new HttpError(409, "此代稱已被使用");
    if (cur) {
      const at = nextChangeAt(s, me);
      if (at) throw new HttpError(429, `代稱每 30 天只能變更一次，${new Date(at).toLocaleDateString("zh-TW")} 之後可以再變更`);
      delete s.handles[cur];
      s.retiredHandles ??= {};
      s.retiredHandles[cur] = me;
    }
    if (s.retiredHandles?.[h] === me) delete s.retiredHandles[h];
    s.handles[h] = me;
    s.profiles[me] = { handle: h, iss: s.profiles[me]?.iss ?? "", createdAt: s.profiles[me]?.createdAt ?? Date.now(), changedAt: cur ? Date.now() : undefined };
    return { handle: h, changed: !!cur };
  });
  return Response.json(result);
});

/**
 * GET ?q=<@代稱|地址>：查詢
 * GET ?check=<代稱>：是否可用、下一次可以變更的時間（需登入）
 */
export const GET = handle(async (req: Request) => {
  const url = new URL(req.url);
  const s = await read();
  if (url.searchParams.has("check")) {
    const me = await requireSession();
    const h = norm(url.searchParams.get("check"));
    const owner = valid(h) ? takenBy(s, h) : undefined;
    return Response.json({
      handle: h,
      valid: valid(h),
      available: valid(h) && (!owner || owner === me),
      current: s.profiles[me]?.handle ?? null,
      nextChangeAt: nextChangeAt(s, me),
    });
  }
  const q = (url.searchParams.get("q") ?? "").trim();
  if (isAddress(q)) {
    const a = getAddress(q);
    return Response.json({ address: a, handle: s.profiles[a]?.handle ?? null });
  }
  const a = s.handles[norm(q)];
  if (!a) throw new HttpError(404, "找不到此代稱");
  return Response.json({ address: a, handle: s.profiles[a]?.handle ?? null });
});

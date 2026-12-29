// Info: (20261229 - Luphia) 網站入口指定整包版本，舊離線快取不會攔截新版。出示或查驗用途留在片段內。
export function presentationHref(page?: "show" | "verify" | "help") {
  const build = process.env.NEXT_PUBLIC_PRESENTATION_BUILD;
  const version = build && /^[0-9a-f]{20}$/.test(build) ? "?v=" + build : "";
  return "/present/index.html" + version + (page ? "#" + page : "");
}

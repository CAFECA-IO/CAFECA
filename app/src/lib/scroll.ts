"use client";

/**
 * Info: (20261210 - Luphia)
 * 捲到頁面最底部（聊天畫面）。輸入列固定在畫面底部、上方保留同高的空白，
 * 所以要捲到文件底端，而不是把最後一則訊息對齊視窗底部（會被輸入列擋住）。
 * 等這一輪畫面更新完成後再捲，新訊息與輸入列高度才已經算進去。
 */
export function scrollToEnd(smooth = true) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: smooth ? "smooth" : "auto" })),
  );
}

/** Info: (20261210 - Luphia) 距離底部多少以內視為「在底部」（新訊息進來時跟著捲動） */
export function nearEnd(px = 160) {
  return document.documentElement.scrollHeight - (window.scrollY + window.innerHeight) < px;
}

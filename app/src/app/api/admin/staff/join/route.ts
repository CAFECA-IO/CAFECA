// Info: (20261225 - Luphia) 舊入口不再讀取邀請碼，加入與備援裝置一律走完整註冊和登入驗證。
export const GET = () => Response.json({ error: "請從人員加入頁輸入邀請碼" }, { status: 410 });
export const POST = GET;

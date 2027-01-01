/** Info: (20261208 - Luphia) 管理後台的功能分組（側邊選單與總覽共用）；roles 為可以使用的角色之一 */
export type AdminPage = { href: string; title: string; desc: string; roles: string[]; icon: string };
export type AdminGroup = { label: string; pages: AdminPage[] };

export const ADMIN_GROUPS: AdminGroup[] = [
  {
    label: "",
    pages: [{ href: "/admin", title: "總覽", desc: "待辦事項與帳號概況", roles: ["admin", "kyc", "disclosure", "limits", "audit"], icon: "M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 7h6V4h-6z" }],
  },
  {
    label: "審核",
    pages: [
      { href: "/admin/kyc", title: "KYC 人工複核", desc: "證件、臉部影像、各項檢查，核准或退件", roles: ["kyc"], icon: "M4 5h16v14H4zM8 11a2 2 0 104 0 2 2 0 10-4 0M6.5 16c.5-1.3 1.6-2 3-2s2.5.7 3 2M14 10h4M14 13h4" },
      { href: "/admin/entity", title: "法人驗證複核", desc: "商工登記、代表人比對、授權書", roles: ["kyc"], icon: "M4 20V8l8-4 8 4v12M9 20v-6h6v6M4 20h16" },
      { href: "/admin/disclosures", title: "資料調閱覆核", desc: "雙人覆核：第一位核准、第二位放行", roles: ["disclosure"], icon: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5" },
    ],
  },
  {
    label: "使用者",
    pages: [
      { href: "/admin/accounts", title: "帳號管理", desc: "查詢帳號、久未使用帳號的預定刪除與刪除", roles: ["admin"], icon: "M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5M17 11h5M19.5 8.5v5" },
      { href: "/admin/handles", title: "代稱管理", desc: "變更或移除違規代稱、平臺保留與釋出", roles: ["admin"], icon: "M16 12a4 4 0 10-1.2 2.9c.7.7 1.7 1.1 2.7 1.1 1.4 0 2.5-1.3 2.5-3V12a8 8 0 10-3.1 6.3M12 16a4 4 0 110-8" },
      { href: "/admin/agents", title: "智能代理", desc: "公司登記的智能代理、檢舉複核、暫停與恢復", roles: ["admin"], icon: "M12 3l1.6 4.7a3 3 0 001.9 1.9L20 11l-4.5 1.4a3 3 0 00-1.9 1.9L12 19l-1.6-4.7a3 3 0 00-1.9-1.9L4 11l4.5-1.4a3 3 0 001.9-1.9z" },
    ],
  },
  {
    label: "設定",
    pages: [
      { href: "/admin/site", title: "網站設定", desc: "測試網緞帶等全站顯示設定", roles: ["admin"], icon: "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" },
      { href: "/admin/borg", title: "區塊鏈智能代理", desc: "BORG 節點收益、自動領獎、收款與費用、代理通訊與主人合約", roles: ["admin"], icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5" },
      { href: "/admin/activation", title: "開站檢查", desc: "核對站台、合約部署與機構私密登入", roles: ["admin"], icon: "M9 12l2 2 4-4M12 3l8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6l8-3z" },
      { href: "/admin/contracts", title: "合約地址", desc: "匯入、驗證與切換 BorgChain 錢包及存證合約", roles: ["admin"], icon: "M8 3h8l4 4v14H4V3h4m6 0v6h6M9 12l-2 2 2 2m6-4 2 2-2 2m-2-5-2 6" },
      { href: "/admin/chain", title: "鏈重置復原", desc: "重新部署後接續存證歷史、重新簽發實名證明", roles: ["admin"], icon: "M4 12a8 8 0 0113.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 01-13.7 5.7L4 16M4 20v-4h4" },
      { href: "/admin/rp", title: "依賴方登記", desc: "資料調閱 API 的使用者與 API 金鑰", roles: ["admin"], icon: "M15 7a4 4 0 11-3.9 5H8v3H5v-3H3V9h8.1A4 4 0 0115 7z" },
      { href: "/admin/staff", title: "人員管理", desc: "邀請人員、角色、Passkey、停用", roles: ["admin"], icon: "M16 11a3 3 0 100-6 3 3 0 000 6zM8 12a3 3 0 100-6 3 3 0 000 6zM2 20c.6-2.8 2.9-4.5 6-4.5 1.3 0 2.4.3 3.3.8M11 20c.6-2.8 2.4-4.5 5-4.5s4.4 1.7 5 4.5" },
      { href: "/admin/policy", title: "時限與保存期限", desc: "調閱時限、保存期限、久未使用帳號", roles: ["admin", "audit"], icon: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2" },
    ],
  },
  {
    label: "稽核",
    pages: [{ href: "/admin/audit", title: "稽核紀錄", desc: "hash-chained 紀錄與整條鏈驗證", roles: ["audit", "admin"], icon: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5" }],
  },
];

export const pagesFor = (roles: string[]) =>
  ADMIN_GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => p.roles.some((r) => roles.includes(r))) })).filter((g) => g.pages.length);

/** Info: (20261208 - Luphia) 登入或登出後通知管理後台外框重新讀取人員 */
export const ADMIN_SESSION_EVENT = "cafeca-admin-session";

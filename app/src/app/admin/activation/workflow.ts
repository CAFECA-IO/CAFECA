import type { Topic } from "@/server/activation/approval";
import type { activationStatus, previewOperation } from "@/server/activation/console";
import { requiredChecks } from "@/lib/acceptance";

export type Status = Awaited<ReturnType<typeof activationStatus>>;
export type Preview = Awaited<ReturnType<typeof previewOperation>>;
export type Phase = "access" | "directory" | "wallet" | "owner" | "acceptance";
export const stages = {
  access: "站台授權", directory: "私密目錄", wallet: "錢包與存證", owner: "主人合約", acceptance: "登入驗收",
};
export const topics: Record<Topic, string> = {
  directory: "初始化私密目錄", deploy: "建立部署工單", import: "匯入錢包與錨定合約", borg: "匯入主人合約工廠",
  pilot: "啟動雙站測試", private: "核准單一機構與範圍",
};
type Action = "wait" | "staff" | "grant" | "sync" | "reload" | "scan" | "readback" | "clients" | "trial" | "done";
export type Task = { phase: Phase; action: Action; title: string; hint: string } | { phase: Phase; action: "approve"; topic: Topic };

export const date = (at?: number) => at ? new Date(at).toLocaleString("zh-TW", { hour12: false }) : "—";
export function bolt(wei: string) {
  const digits = wei.padStart(19, "0");
  const fraction = digits.slice(-18).replace(/0+$/, "");
  return digits.slice(0, -18) + (fraction ? "." + fraction : "");
}

export const single = (d: Status) => d.pilot.active || (d.pilot.eligible && !d.release && d.roster.length === 1);
const readyStaff = (d: Status) => d.roster.filter(p => p.devices >= 2 && p.approved);
export const canReview = (d: Status) => !!d.release && d.claimed && d.audit.ok && d.setupRemoved && !d.locked &&
  (d.pilot.active ? d.pilot.ready : readyStaff(d).length >= 2) && readyStaff(d).some(p => p.id === d.me);

function access(d: Status): Task | null {
  const stop = (title: string, hint: string, action: Action = "wait"): Task => ({ phase: "access", action, title, hint });
  if (!d.claimed) return stop("等待站台認領", "請先完成首位管理員認領，再重新檢查。");
  if (d.locked) return stop("站台已暫停寫入", "維護期間無法核准變更。請等維運人員確認服務已恢復。");
  if (!d.audit.ok) return stop("稽核紀錄無法驗證", "請先由維運人員核對稽核紀錄及備份。");
  if (single(d) ? d.pilot.credentials.length < 2 : !d.roster.some(p => p.id === d.me && p.devices >= 2))
    return stop("新增備援 Passkey", "請在人員管理中為自己新增並驗證第二把 Passkey。", "staff");
  if (!single(d) && d.roster.length < 2)
    return stop("邀請第二位管理員", "兩位管理員必須分別提案和覆核，各自備妥兩把已驗證的 Passkey。", "staff");
  if (!single(d) && d.roster.filter(p => p.devices >= 2).length < 2)
    return stop("等待另一位管理員完成備援", "請另一位管理員在本人帳號下新增並驗證備援 Passkey。", "staff");
  if (!d.setupRemoved) return stop("移除已用的認領設定", "請維運人員移除已使用的認領碼設定，再重新檢查。");
  if (!canReview(d)) {
    if (single(d) && !d.pilot.signers) return stop("等待核准公鑰登記", "請維運人員登記合約、派送及驗收的三把公鑰。");
    if (single(d) && d.pilot.request) return stop("取得試辦授權", "匯出名冊摘要交給保管人。待本版授權載入後，回到此頁重新檢查。", "grant");
    return stop("等待發布與名冊核准", "請保管人核對本站的版本、還原紀錄及管理員名冊。");
  }
  return null;
}

export function approvalTask(d: Status, topic: Topic): Task {
  const phase = topic === "directory" ? "directory" : topic === "pilot" || topic === "private" ? "acceptance" :
    topic === "borg" || (topic === "deploy" && d.contracts.status === "enabled") ? "owner" : "wallet";
  return { action: "approve", phase, topic };
}

function acceptance(d: Status): Task {
  const step = (action: Action, title: string, hint: string): Task => ({ phase: "acceptance", action, title, hint });
  if (d.pilot.active && d.pilot.callbacks.length !== 2)
    return step("wait", "等待兩個回呼網址獲准", "本版授權尚未列入兩個獨立的 HTTPS 回呼，無法登記或測試登入。");
  const valid = d.clients.filter(c => !c.expired);
  if (valid.length < 2 || (d.pilot.active && d.clients.length !== 2))
    return step("clients", "登記兩個驗收站", "目前有 " + valid.length + " 家有效機構。請先確認兩個獨立站點的回呼網址與網域所有權。");
  const scope = (d.pilot.active ? d.pilot.scopes : ["openid"]).find(s => !valid.every(c =>
    c.options.some(p => p.scope === s && (p.status === "trial" || p.status === "approved") && p.passed === requiredChecks(s).length)));
  if (!scope) return step("done", d.pilot.active ? "試辦範圍已驗收" : "基本登入已驗收",
    d.pilot.active ? "登入僅限指定的驗收身分、機構與期限。" : "其他登入範圍仍須分別查核及核准。");
  const rows = valid.map(c => c.options.find(p => p.scope === scope));
  const run = rows.find(o => o?.pilot && o.status === "trial" && !o.passed)?.pilot;
  if (!run) return approvalTask(d, "pilot");
  if (d.pilot.active && !rows.every(o => o?.pilot === run && o.progress?.ready))
    return step("trial", "完成兩站的測試登入", "每站依序用 A、B、C、A 登入，再用 A 取消一次。完成後重新檢查。");
  return approvalTask(d, "private");
}

function nodeTask(d: Status): Task {
  const stop = (title: string, hint: string): Task => ({ phase: "wallet", action: "sync", title, hint });
  const node = d.node;
  if (node.source !== "project")
    return stop("等待接入站台自有節點", "請維運人員確認站台已連上專案的 BORG 跟隨節點。");
  if (node.status === "wrong-chain")
    return stop("BORG 鏈與站台設定不符", "請暫停部署，由維運人員比對鏈 ID 和創世區塊。");
  if (node.status === "disconnected")
    return stop("BORG 節點已斷線", "目前沒有連線中的同儕。請維運人員檢查節點連線，再重新檢查進度。");
  if (node.status === "unavailable")
    return stop("無法讀取 BORG 節點", "請維運人員確認節點已啟動且可讀取，再重新檢查進度。");
  if (node.historyBase)
    return stop("BORG 區塊歷史不完整", "目前只保留第 " + node.historyBase + " 塊起的紀錄。請維運人員補齊從創世區塊開始的歷史。");
  return stop("等待 BORG 節點同步", "需要連續 300 秒比對相符。目前已確認 " + d.stable.seconds + " 秒，請稍後重新檢查。");
}

// Info: (20261228 - Luphia) 只依站台已讀回的事實安排下一步。工單核准、實際送出、匯入、啟用各自獨立，不能用期限推測交易結果。
export function nextTask(d: Status): Task {
  const block = access(d);
  if (block) return block;
  if (!d.directory.installed) {
    const review = !d.pilot.active && d.stable.ready && d.pending.find(p => p.topic !== "directory" && p.author !== d.me);
    if (review) return approvalTask(d, review.topic);
    if (d.directory.operation && !d.directory.retry) return { phase: "directory", action: "wait", title: "等待安裝私密目錄",
      hint: "目錄已核准。請等維運人員完成停寫、備份與還原查核，安裝後再重新檢查。" };
    return approvalTask(d, "directory");
  }
  const { status, revision, automatic } = d.contracts;
  if (status === "loading") return { phase: "wallet", action: "reload", title: "重新載入錢包設定",
    hint: "已儲存第 " + revision + " 版。" + (automatic ? "請等服務自動重啟後重新載入。" : "請先由維運人員重啟服務，再重新載入。") };
  if (!d.stable.ready || status === "paused") return nodeTask(d);
  if (status === "scanning") return { phase: "wallet", action: "scan", title: "等待金鑰事件掃描完成",
    hint: "第 " + revision + " 版已載入，掃描進度為區塊 " + (d.contracts.height ?? 0) + "。完成後才能確認啟用。" };
  if (status === "readback") return { phase: "wallet", action: "readback", title: "啟用已載入的錢包設定",
    hint: "使用 Passkey 確認第 " + revision + " 版。系統會比對瀏覽器、網站和鏈上權限。" };
  const pending = d.pending.find(p => p.author !== d.me) ?? d.pending[0];
  if (pending) return approvalTask(d, pending.topic);
  if (!d.pilot.active && d.lastOrderKind === "owner" && !d.ownerReady) return approvalTask(d, "borg");
  if (status !== "enabled") {
    const existing = status === "stale" || revision > 0 || d.contracts.wallet || d.lastOrderKind === "wallet" || d.lastOrderKind === "anchor";
    return approvalTask(d, existing || !d.pilot.active ? "import" : "deploy");
  }
  if (!d.ownerReady && d.pilot.active)
    return approvalTask(d, d.owner || d.lastOrderKind === "owner" ? "borg" : "deploy");
  return acceptance(d);
}

// Info: (20261228 - Luphia) 其他入口只供人工選擇已存在的結果、續作及獨立驗收；預覽和核准仍由伺服器逐項檢查。
export function alternatives(d: Status, task: Task): Topic[] {
  if (!canReview(d) || !d.stable.ready || (d.funding && d.funding.state !== "ready") || (d.pilot.active && !d.directory.installed) ||
    ["loading", "scanning", "readback", "paused"].includes(d.contracts.status)) return [];
  const topics: Topic[] = ["import"];
  const enabled = d.contracts.status === "enabled";
  if (!d.order && !d.pending.some(p => p.topic === "deploy") &&
    ((!d.contracts.revision && !d.contracts.wallet) || (!d.owner && (enabled || !d.pilot.active)))) topics.push("deploy");
  if (enabled || !d.pilot.active) topics.push("borg");
  if (d.directory.installed && (!d.pilot.active || (enabled && d.pilot.callbacks.length === 2)) && d.clients.length >= 2)
    topics.push("pilot", "private");
  for (const p of d.pending) if (!topics.includes(p.topic)) topics.push(p.topic);
  return topics.filter(t => task.action !== "approve" || task.topic !== t);
}

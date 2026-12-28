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
type Action = "service" | "wait" | "staff" | "grant" | "sync" | "reload" | "scan" | "readback" | "clients" | "trial" | "done";
export type Task = { phase: Phase; action: Action; title: string; hint: string } | { phase: Phase; action: "approve"; topic: Topic };

export const date = (at?: number) => at ? new Date(at).toLocaleString("zh-TW", { hour12: false }) : "—";
export function bolt(wei: string) {
  const digits = wei.padStart(19, "0");
  const fraction = digits.slice(-18).replace(/0+$/, "");
  return digits.slice(0, -18) + (fraction ? "." + fraction : "");
}

// Info: (20261228 - Luphia) 只縮短可用餘額，手續費上限、質押及轉帳差額一律顯示原值。
export function balanceText(wei: string) {
  const label = bolt(wei);
  const [whole, part = ""] = label.split(".");
  if (part.length <= 6) return label;
  if (whole === "0" && Number(part.slice(0, 6)) === 0) return "小於 0.000001";
  return "約 " + (whole + "." + part.slice(0, 6)).replace(/\.?0+$/, "");
}

export const single = (d: Status) => d.pilot.active || !!d.individual?.active ||
  (!d.release && (d.purpose === "service" || (d.pilot.eligible && d.roster.length === 1)));
const readyStaff = (d: Status) => d.roster.filter(p => p.devices >= 2 && p.approved);
export const canReview = (d: Status) => !!d.release && d.claimed && d.audit.ok && d.setupRemoved && !d.locked &&
  (d.pilot.active ? d.pilot.ready : d.individual?.active ? d.individual.ready : readyStaff(d).length >= 2) && readyStaff(d).some(p => p.id === d.me);

function access(d: Status): Task | null {
  const stop = (title: string, hint: string, action: Action = "wait"): Task => ({ phase: "access", action, title, hint });
  if (!d.claimed) return stop("等待站台認領", "請先完成首位管理員認領，再重新檢查。");
  if (d.locked) return stop("站台已暫停寫入", "維護期間無法核准變更。請等維運人員確認服務已恢復。");
  if (!d.audit.ok) return stop("稽核紀錄無法驗證", "請先由維運人員核對稽核紀錄及備份。");
  if (d.pilot.active || d.pilot.eligible && !d.release ? d.pilot.credentials.length < 2 : !d.roster.some(p => p.id === d.me && p.devices >= 2))
    return stop("新增備援 Passkey", "請在人員管理中為自己新增並驗證第二把 Passkey。", "staff");
  if (d.web && !canReview(d)) {
    if (!d.setupRemoved) return stop("等待完成站台認領", "請等維運人員移除已使用的認領設定，系統會自動更新。", "service");
    return stop("等待開站授權", "維運人員核對版本、名冊和兩把 Passkey 後，網站會自動顯示下一步。現在可以關閉頁面。", "service");
  }
  if (d.individual?.request && !canReview(d))
    return stop("核對管理員與兩把 Passkey", "一位管理員就能完成核准。請將這份名冊摘要交給發布端綁定，生效後即可繼續。", "grant");
  if (!single(d) && d.roster.length < 2)
    return stop("邀請第二位管理員", "兩位管理員必須分別提案和覆核，各自備妥兩把已驗證的 Passkey。", "staff");
  if (!single(d) && d.roster.filter(p => p.devices >= 2).length < 2)
    return stop("等待另一位管理員完成備援", "請另一位管理員在本人帳號下新增並驗證備援 Passkey。", "staff");
  if (!d.setupRemoved) return stop("移除已用的認領設定", "請維運人員移除已使用的認領碼設定，再重新檢查。");
  if (!canReview(d)) {
    if (d.pilot.eligible && single(d) && !d.pilot.signers) return stop("等待核准公鑰登記", "請維運人員登記合約、派送及驗收的三把公鑰。");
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
  // Info: (20261228 - Luphia) 以兩份生效中的設定確認部署完成。尚未登記機構時，讓管理員知道可以在此結束。
  if (d.web && d.contracts.status === "enabled" && d.ownerReady && !d.clients.length) {
    const waiting = d.pilot.active && d.pilot.callbacks.length !== 2;
    return step(waiting ? "wait" : "clients", "合約部署與設定已完成",
      "錢包與存證已啟用，主人合約工廠已核對。現在可以關閉頁面。" +
      (waiting ? "私密登入驗收需先核准兩個機構回呼網址。" : "準備驗收私密登入時，再登記兩家機構。"));
  }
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

function serviceTask(d: Status): Task {
  const phase = d.contracts.status === "enabled" ? "owner" : "wallet";
  const ready = (title: string, hint: string): Task => ({ action: "service", phase, title, hint });
  const p = d.web!;
  if (d.rehearsal && d.funding?.state === "ready" && p.issue === "provision" && d.pilot.limits && d.contracts.status === "unconfigured") {
    if (d.rehearsal.complete) return ready("兩把 Passkey 驗證通過", "兩把憑證都屬於你的管理員帳號。交易仍暫停，未建立工單。正式執行時，每批都需重新核准。");
    return d.rehearsal.id ? ready("請改用第二把 Passkey", "第一把已驗證。請在 5 分鐘內用同一帳號的另一把憑證完成驗證。") :
      ready("驗證兩把 Passkey", "先核對兩批部署計畫，再依序使用兩把不同的 Passkey。這次只驗證憑證，不會建立工單、扣款或變更合約設定。");
  }
  if (d.contracts.status === "stale" || d.owner && !d.ownerReady)
    return ready("設定需要重新核實", "站台設定與目前的授權不一致。已暫停部署，請由維運人員確認版本。");
  if (p.phase === "offline")
    return ready("部署服務暫時離線", "服務恢復後會自動核對鏈上進度。請保留原核准，不必重新提案。");
  if (p.phase === "stopped") {
    switch (p.issue) {
      case "receipt": return ready("正在核對未確認的交易", "尚未取得完整收據。系統只會查詢原交易，結果確認前不會重送。");
      case "funds": return ready("部署費用尚未備妥", "系統會再次核對餘額。請勿向未經驗證的地址轉帳。");
      case "operator": return ready("請使用獲授權的帳號", "需要確認管理員和兩把 Passkey 與本次開站授權相符。");
      case "approval": return ready("這次核准已停止執行", "系統正在核對收據，舊核准到期後只會列出尚未完成的交易。");
      case "ledger": return ready("部署紀錄需要核對", "交易序號或紀錄尚未核對完成，已停止派送。請由維運人員確認紀錄。");
      case "network": return ready("等待區塊鏈確認", "系統會自動核對站台節點與創世區塊，確認前暫停派送。");
      case "signer": return ready("簽署服務尚未就緒", "無法確認簽署服務或當次核准。請保留原提案，等待系統重新檢查。");
      case "expired": return ready("開站授權已到期", "請由維運人員更新本版授權，原交易紀錄會保留。");
      case "provision": return ready("等待開站授權", "需要完成本次部署計畫的一次性授權。授權生效後就能在這裡核准。");
      default: return ready("部署已暫停", "系統未能核實站台與部署計畫。請等待服務恢復，無須重新提案。");
    }
  }
  if (p.kind === phase) {
    if (p.phase === "review" || p.phase === "resume" || p.phase === "funds") return approvalTask(d, "deploy");
    if (p.phase === "import") return approvalTask(d, phase === "wallet" ? "import" : "borg");
    if (p.phase === "signing") return ready("核准完成，正在簽署", "CAFECA 會自動送出本批交易。現在可以關閉頁面，稍後回來查看。");
    if (p.phase === "sending") return ready("正在部署" + stages[phase], "CAFECA 會逐筆確認交易。現在可以關閉頁面，稍後回來查看。");
    if (p.phase === "checking") return ready("正在核對部署結果", "系統會核對收據、合約程式和管理權限，完成後請確認設定。");
  }
  return ready("正在準備" + stages[phase], "系統會自動準備部署內容，請稍候。");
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
    hint: "已儲存第 " + revision + " 版。" + (automatic ? d.web ? "服務將自動重啟並載入設定。" : "請等服務自動重啟後重新載入。" : "請先由維運人員重啟服務，再重新載入。") };
  if (!d.stable.ready || status === "paused") return nodeTask(d);
  if (status === "scanning") return { phase: "wallet", action: "scan", title: "等待金鑰事件掃描完成",
    hint: "第 " + revision + " 版已載入，掃描進度為區塊 " + (d.contracts.height ?? 0) + "。完成後才能確認啟用。" };
  if (status === "readback") return { phase: "wallet", action: "readback", title: "啟用已載入的錢包設定",
    hint: "使用 Passkey 確認第 " + revision + " 版。系統會比對瀏覽器、網站和鏈上權限。" };
  if (d.web && (status !== "enabled" || !d.ownerReady)) return serviceTask(d);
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
  if (d.web || !canReview(d) || !d.stable.ready || (d.funding && d.funding.state !== "ready") || (d.pilot.active && !d.directory.installed) ||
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

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CafecaMark } from "../components/cafeca-logo";
import "../components/cafeca-logo.css";
import "./style.css";
import { Face } from "./face";
import { Join, Manage, Sample, Sources } from "./setup";
import { AuthorityPage } from "./authority";
import { type Local, loadLocal } from "./storage";
import { Action, Back, Brand, Heading, message, useTask } from "./ui";
import { ProofError } from "./profile";

const routes = ["home", "show", "verify", "sources", "sample", "join", "manage", "issue", "help"];
function route() {
  const hash = location.hash.substring(1);
  return routes.includes(hash) ? hash : "home";
}
function Home() {
  return <>
    <div className="hero">
      <span className="seal" aria-hidden><CafecaMark /></span>
      <Heading label="個人數位身分證 · 當面查驗" desc="兩支裝置，當面互掃。由你選擇出示什麼，也由你決定信任誰。">只證明需要的事</Heading>
    </div>
    <Action href="#show">出示證明</Action>
    <Action href="#verify" secondary>查驗他人</Action>
    <p className="hint centered">免登入 · 不傳送帳戶地址 · 不上鏈</p>
    <nav className="links" aria-label="離線準備">
      <a href="#manage">我的證明</a><a href="#sources">簽發來源</a><a href="#help">使用說明</a>
    </nav>
  </>;
}
function KeepLocal() {
  const [state, update] = useState<"available" | "waiting" | "kept" | "declined">("available");
  if (location.protocol === "file:" || !navigator.storage?.persist) return null;
  async function request() {
    update("waiting");
    try {
      update(await navigator.storage.persist() ? "kept" : "declined");
    } catch { update("declined"); }
  }
  return <details>
    <summary>減少瀏覽器自動清除資料的機會</summary>
    <p>可請瀏覽器保留此網站的本機資料，範圍包含同一來源的其他功能。只在自己的裝置使用。這無法防止手動清除、裝置遺失或損壞。</p>
    {state === "available" ? <Action secondary onClick={() => void request()}>請求保留本機資料</Action> :
      <p role="status">{state === "waiting" ? "正等候瀏覽器回覆…" :
        state === "kept" ? "瀏覽器已同意保留。" : "瀏覽器未同意。出門前請確認可以離線重開。"}</p>}
  </details>;
}
function Help() {
  return <>
    <Heading label="使用說明" desc="當面出示原型，請先使用合成資料測試。">斷網前先準備</Heading>
    <ol>
      <li>兩人各自從可信來源開啟工具。加入主畫面或加入書籤，再從預計使用的入口開啟。確認顯示「離線可用」，關閉網路重開測試。</li>
      <li>持有人加入有效證明，查驗人另外核對簽發來源、適用項目與整批狀態。使用範例時只需一台裝置建立範例。</li>
      <li>持有人選「出示證明」，對方選「查驗他人」，選同一項。查驗人先掃連線碼，持有人再掃請求碼。當面比對相同 8 碼後，由持有人確認一次，查驗人掃最後一組回應。</li>
    </ol>
    <p className="notice">配對無法排除即時轉送，請核對眼前裝置。狀態最長有效 24 小時，簽發者可另行更新。瀏覽器清除資料或換機須向原簽發者撤銷及重領。</p>
    {location.protocol !== "file:" && <details>
      <summary>保存一份不依賴網站的工具</summary>
      <p>單檔版內含完整程式，不包含你的資料。用支援本機檔案儲存的桌面瀏覽器開啟，需另行設定密語和取得證明。請使用可信來源，勿在陌生裝置輸入密語。</p>
      <a href="./portable.html" download="CAFECA-offline.html" className="action alt"><CafecaMark />下載離線工具</a>
    </details>}
    <KeepLocal />
    <details><summary>隱私及安全限制</summary>
      <p>本機保留信任選擇、公開狀態、申請公鑰、證明種類和到期時間。私鑰與證明內容加密保存。每次使用不同憑證，姓名、特徵和簽發紀錄仍可能讓對方辨識你。</p>
      <p>請勿還原舊的瀏覽器備份或在不可信的裝置操作。請將簽發工具放在隔離裝置。此原型沒有政府核發效力或第三方安全認證。</p>
    </details>
    <Action href="#sample">用範例練習</Action>
    <a href="#issue" className="quiet">獨立簽發工具</a>
    <Back>回到離線工具</Back>
  </>;
}
function Page({ path }: { path: string }) {
  const { run, busy, error, clear } = useTask();
  const [state, save] = useState<Local>();
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let active = true;
    loadLocal().then(s => { if (active) save(s); }).catch(err => {
      if (active) setFailed(message(err instanceof ProofError ? err : new ProofError("storage")));
    });
    return () => { active = false; };
  }, []);
  if (failed || !globalThis.crypto?.subtle || window.top !== window.self) return <>
    <Heading label="已停止">無法使用本機安全儲存</Heading>
    <p role="alert">{failed || "請在獨立視窗開啟可信任的單檔，或使用 HTTPS 與本機 localhost。請保留原始資料。"}</p>
  </>;
  if (!state) return <p role="status">正在檢查本機資料…</p>;
  const props = { state, save, run, busy };
  return <>
    {error && <div role="alert" className="warning">{error}<button type="button" onClick={clear}>關閉提示</button></div>}
    <div className="stack" aria-busy={busy} inert={busy}>
      {path === "home" && <Home />}
      {path === "help" && <Help />}
      {(path === "show" || path === "verify") && <Face {...props} verify={path === "verify"} />}
      {path === "sources" && <Sources {...props} />}
      {path === "manage" && <Manage {...props} />}
      {path === "join" && <Join {...props} />}
      {path === "sample" && <Sample {...props} />}
      {path === "issue" && <AuthorityPage {...props} />}
    </div>
    {busy && <p className="working" role="status">裝置處理中…</p>}
  </>;
}

function App() {
  const [path, setPath] = useState(route);
  const [offline, status] = useState(location.protocol === "file:" ? "單檔離線版" : "檢查離線狀態");
  useEffect(() => {
    function navigate() {
      setPath(route());
      window.scrollTo(0, 0);
      document.querySelector("main")?.focus({ preventScroll: true });
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    if (location.protocol === "file:") return;
    const failed = () => status("尚未離線保存");
    const t = window.setTimeout(failed, 12000);
    async function ready() {
      if (!("serviceWorker" in navigator)) return failed();
      const url = new URL("./sw.js", location.href).href;
      const scope = new URL("./", location.href).href;
      const current = await navigator.serviceWorker.getRegistration(scope);
      if (current?.scope !== scope || current.active?.scriptURL !== url) {
        await navigator.serviceWorker.register(url, { scope, updateViaCache: "none" });
      }
      const registration = await navigator.serviceWorker.ready;
      const worker = registration.active;
      if (registration.scope !== scope || worker?.scriptURL !== url) return failed();
      const channel = new MessageChannel();
      channel.port1.onmessage = e => {
        window.clearTimeout(t);
        status(e.data === "CACHED" ? "離線可用" : "尚未離線保存");
        channel.port1.close();
      };
      worker.postMessage("CHECK", [channel.port2]);
    }
    void ready().catch(failed);
    return () => window.clearTimeout(t);
  }, []);
  return <>
    <Brand offline={offline} />
    <main tabIndex={-1}><Page key={path} path={path} /></main>
    <footer><span>當面查驗 · 測試版</span>{path !== "home" && <a href={path === "help" ? "#home" : "#help"}>{path === "help" ? "返回首頁" : "使用說明"}</a>}</footer>
  </>;
}

const root = createRoot(document.getElementById("root")!);
root.render(<App />);
window.addEventListener("pagehide", () => root.unmount(), { once: true });
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

import type { Metadata } from "next";
import Link from "next/link";
import { CafecaMark, CafecaWordmark } from "@/components/cafeca-logo";
import { ProofActions } from "@/components/proof-actions";
import { presentationHref } from "@/lib/presentation-href";
import { LandingCta } from "@/components/landing-cta";
import { HeroCard } from "@/components/hero-card";
import { BudgetPreview } from "@/components/budget-preview";
import { registrationForPage } from "@/server/activation/private";

export const metadata: Metadata = {
  title: "CAFECA 個人數位身分證｜當面出示與獨立查驗",
  description: "自己決定出示什麼。準備好證明與可信簽發資料後，任何人都能當面離線查驗。另可用 Passkey 登入、簽署文件及管理授權。",
};

const nav = [
  ["#what", "功能"], ["#direct", "當面查驗"], ["#budget", "代理預算"], ["#keys", "安全設計"], ["#faq", "常見問題"],
];

const features = [
  { title: "用自己的身分登入", label: "我的數位身分證", href: "/id", icon: "M3 5h18v14H3zM7.5 9a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2M5 16c.7-2.3 4.3-2.3 5 0m3-6h5m-5 4h4",
    text: "以 Passkey 登入。當服務需要實名資格或其他資料時，先確認請求來源、要求的項目和用途。" },
  { title: "簽下讀過的那一版", label: "開啟文件簽署", href: "/documents", icon: "M14 3H5v18h14v-8M9 12l9-9 3 3-9 9-4 1zM18 8l-3-3",
    text: "逐項確認全文、文字附件、相對人及金額。改版要重新簽署，完成後可下載原件與簽署證據。站點須先設定文件金鑰。" },
  { title: "代表公司前先核對", label: "管理企業委任", href: "/company", icon: "M3 21h18M5 21V5l9-2v18m0-12 5 2v10M8 8h2m-2 4h2m-2 4h2",
    text: "代表權須經複核，委任有文件類別、金額上限及到期日。成員簽署後，代表人再覆核，最後由相對人確認。" },
];

const channels = [
  { title: "私人文字", href: "/private", label: "核對裝置", icon: "M6 11V8a6 6 0 0 1 12 0v3M5 11h14v10H5zM12 15v2", text: "雙方各限一台瀏覽器，透過另一個管道核對相同安全碼後，才在裝置上加密與解密文字。平台可見聯絡關係與時間。" },
  { title: "一般聊天與通話", href: "/chat", label: "開啟聊天", icon: "M4 5h16v11H9l-5 4z", text: "一般聊天、檔案與通話經 DropHere 處理，保護方式和保留規則與私人文字不同。分享位置或檔案前先確認對象。" },
  { title: "企業 AI 代理", href: "/settings/agents", label: "管理 AI 連結", icon: "M12 3v3M6 6h12v9H6zM9.5 10.5h.01M14.5 10.5h.01M9 19h6M3.5 9.5v3M20.5 9.5v3", text: "平台和代理服務方可以讀取你送出的內容。通知與對話分別同意，隨時可撤回。代理變更用途須重新取得同意。允許聊天不會授予簽約或付款權。" },
];

const budgetRules = [
  ["指定服務商", "只有你指定的服務可以動用這筆額度。"],
  ["限定用途", "超出約定用途的工作不會核准。"],
  ["設定期限", "額度到期後自動失效。"],
  ["金額上限", "全期、連續 24 小時及單次各有上限。"],
];

const faq = [
  ["任何人都可以查驗嗎？", "可以。雙方各自使用相容工具，查驗人自行決定採信的簽發者和項目。當面出示不需要機構代號、CAFECA 帳號或平台逐次同意。"],
  ["如果 CAFECA 停止服務呢？", "先把離線工具存到兩台裝置，確認可以斷網重開。有效證明與簽發者的最新整批狀態可在本機查驗，不依賴 CAFECA 或 BORG。狀態最多有效 24 小時，過期需向原簽發者或可信鏡像取得更新。沒有可用更新時，無法確認。"],
  ["出示姓名就能確認是眼前本人嗎？", "姓名證明只確認簽發者核實的內容及對方當下能使用相符的金鑰。它不提供照片，也不排除即時轉送。請當面核對裝置，有需要時另行核對本人。"],
  ["遺失存有離線證明的裝置怎麼辦？", "請向各簽發者撤銷原批次，重新申請。舊的狀態快照在有效期內可能看不到新撤銷。網站帳號掛失及登入復原不會撤銷或復原外部證明。"],
  ["建立數位身分就代表已經實名嗎？", "Passkey 讓你以已登記的憑證登入。需要實名資格時，須另行申請並通過查驗。CAFECA 也不取代政府核發的證件。"],
  ["使用 CAFECA 登入網站，對方會看到什麼？", "開通私密登入的網站只會取得該站專屬的登入代號。實名資格、同人辨識或調閱收據需要另外同意。登入不會提供錢包地址，也不授權簽約或付款。可以到安全頁撤回授權。"],
  ["遺失手機，應該先做什麼？", "用另一把有效的 Passkey 進入安全頁，結束遺失裝置的登入並掛失憑證。掛失會影響同一把 Passkey 的同步副本。若曾啟用鏈上帳戶，還要確認鏈上撤權。沒有備用憑證時，請查看適用的恢復流程。"],
  ["簽完文件會自動轉帳嗎？", "簽署只確認該份合約。付款、代理撥款及授權額度各有獨立的核准流程。簽署證據包含公鑰與帳戶地址，分享證據包前請確認收件人。"],
  ["換裝置可以讀舊的私人文字嗎？", "通訊金鑰只保留在原瀏覽器。換機需移除原裝置並重新核對，舊密文不會轉到新裝置。已下載、截圖或另存的副本無法遠端收回。"],
  ["AI 可以自己決定動用多少 BOLT 嗎？", "不行。AI 只能在你授權的額度內安排工作，額度限定服務商、用途、期限及金額，超出就不會核准。CAFECA 只管理授權額度，實際付款由外部服務完成。現有 BORG 代理撥款依協定運作，不受指定服務額度的限制。"],
];

export default async function Landing() {
  const registration = await registrationForPage();
  return <div className="min-h-dvh overflow-x-clip bg-surface">
    <a href="#main" className="sr-only focus:not-sr-only">跳至主要內容</a>
    <header className="sticky top-0 z-40 border-b border-line bg-surface/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-5 py-4 sm:px-8">
        <Link href="/" aria-label="CAFECA 首頁" className="inline-flex"><CafecaWordmark /></Link>
        <nav aria-label="首頁導覽" className="hidden gap-6 text-sm text-ink-2 lg:flex">
          {nav.map(([href, label]) => <a key={href} href={href} className="hover:text-brand">{label}</a>)}
        </nav>
        <div className="flex items-center gap-2">
          <LandingCta size="md" registration={registration} />
          <details className="relative lg:hidden">
            <summary aria-label="開啟章節選單" className="grid size-11 cursor-pointer list-none place-items-center rounded-xl border border-line bg-surface [&::-webkit-details-marker]:hidden">
              <svg className="size-5" aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </summary>
            <nav aria-label="章節選單" className="absolute right-0 top-13 z-50 w-44 rounded-2xl border border-line bg-surface p-2 shadow-lg">
              {nav.map(([href, label]) => <a key={href} href={href} className="block rounded-lg px-4 py-3 text-sm hover:bg-surface-2 hover:text-brand">{label}</a>)}
            </nav>
          </details>
        </div>
      </div>
    </header>
    <main id="main">
      <div className="bg-bg">
        <section id="start" className="bg-[radial-gradient(ellipse_at_82%_12%,var(--brand-bg),transparent_65%)]">
          <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 pt-10 pb-8 sm:px-8 sm:py-16 lg:grid-cols-[1.25fr_1fr] lg:py-20">
            <div>
              <p className="mb-5 text-sm font-semibold tracking-[0.15em] text-brand">CAFECA · 個人數位身分證</p>
              <h1 className="text-[clamp(1.9rem,8.5vw,3.25rem)] font-bold leading-[1.24] tracking-tight">
                你的身分，<br /><span className="text-brand">由你決定出示什麼</span>
              </h1>
              <p className="mt-5 max-w-lg text-base leading-8 text-ink-2 sm:text-lg sm:leading-8">
                進場只需證明年滿 18 歲，就不必透露姓名或生日。兩人當面掃碼，任何人都能在自己的裝置上查驗。
              </p>
              <div className="mt-8 hidden sm:block"><ProofActions /></div>
              <p className="mt-4 text-sm leading-6 text-ink-2">免登入，準備完成後可離線使用。<a href="#direct" className="font-semibold text-brand hover:underline">如何準備？</a></p>
            </div>
            <HeroCard />
          </div>
        </section>
        <section id="what" className="mx-auto max-w-6xl scroll-mt-20 px-5 pt-6 pb-14 sm:px-8 sm:pb-20">
          <h2 className="text-xl font-bold sm:text-2xl">你現在想做什麼？</h2>
          <div className="mt-5 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[...features, ...channels].map((f, i) => <article key={f.href} id={i === 3 ? "how" : undefined} className="flex scroll-mt-24 flex-col items-start rounded-2xl border border-line bg-surface p-6">
              <span className="mb-4 grid size-11 place-items-center rounded-xl bg-brand-bg text-brand">
                <svg className="size-6" aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={f.icon} /></svg>
              </span>
              <h3 className="text-lg font-bold">{f.title}</h3>
              <p className="mt-2 mb-4 grow text-[15px] leading-7 text-ink-2">{f.text}</p>
              <Entry href={f.href} label={f.label} />
            </article>)}
          </div>
        </section>
      </div>
      <section id="direct" className="scroll-mt-20 border-y border-line">
        <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
          <Heading label="當面出示與查驗" title="兩台裝置，在沒有網路的地方也能查驗" />
          <ol className="mt-9 grid md:grid-cols-3 md:gap-7">
            {[
              ["各自準備", "雙方先保存離線工具。持有人取得有效證明，查驗人從獨立管道核對簽發者指紋、可證明的項目和最新狀態。"],
              ["當面核對", "選同一項，互掃連線碼和請求碼。比對相同的 8 碼後，持有人在本機解鎖、查看實際欄位，再決定是否出示一次。"],
              ["自己驗證", "查驗人掃描加密回應，在自己裝置驗簽。過期或不明來源無法通過。狀態最長有效 24 小時，離線期間可能已有新撤銷。"],
            ].map(([title, text], i) => <li key={title} className="flex gap-4 md:block">
              <div className="flex flex-col items-center md:flex-row md:gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#77338a] font-bold text-white">{i + 1}</span>
                {i < 2 && <span aria-hidden className="w-0.5 grow bg-line md:h-0.5 md:w-auto" />}
              </div>
              <div className="pb-7 md:pb-0">
                <h3 className="text-lg font-bold leading-10 md:mt-3 md:leading-7">{title}</h3>
                <p className="mt-1 leading-7 text-ink-2 md:mt-2">{text}</p>
              </div>
            </li>)}
          </ol>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-5 rounded-2xl bg-surface-2 p-5 sm:px-6 md:mt-8">
            <p className="min-w-0 flex-[1_1_28rem] text-sm leading-7 text-ink-2">當面查驗由雙方直接完成，無須 CAFECA 核准或連線 BORG。CAFECA 停止服務時，已保存的工具仍可驗證有效資料。網站代管登入、簽約和付款另外授權。</p>
            <a href={presentationHref("help")} referrerPolicy="no-referrer" className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-brand/25 bg-surface px-5 font-semibold text-brand">
              <CafecaMark className="size-5" />準備離線工具
            </a>
          </div>
        </div>
      </section>
      <section className="bg-bg">
        <div className="mx-auto grid max-w-6xl gap-5 px-5 py-14 sm:px-8 sm:py-20 lg:grid-cols-2 lg:gap-6">
          <div id="budget" className="scroll-mt-24 rounded-3xl border border-line bg-surface p-6 sm:p-8">
            <Heading label="代理預算" title="AI 能動用多少，由你事先授權" />
            <p className="mt-4 leading-8 text-ink-2">為指定服務設定一筆獨立的 BOLT 授權額度。四項條件都符合的工作才會核准，實際付款由外部服務完成。</p>
            <dl className="mt-5 grid gap-3 sm:grid-cols-2">
              {budgetRules.map(([term, text]) => <div key={term} className="rounded-xl bg-surface-2 px-4 py-3">
                <dt className="font-semibold">{term}</dt>
                <dd className="mt-1 text-sm leading-6 text-ink-2">{text}</dd>
              </div>)}
            </dl>
            <p className="mt-5 mb-6 text-sm leading-7 text-ink-2">額度可以隨時停止，已交付的項目仍需對帳。拖動下方範例的摘要用量，觀察未結算的項目如何影響剩餘額度。</p>
            <BudgetPreview />
            <div className="mt-6"><Entry href="/settings/borg" label="查看 BORG 代理與撥款" /></div>
          </div>
          <div id="keys" className="flex scroll-mt-24 flex-col items-start rounded-3xl bg-[#281b38] p-6 text-white sm:p-8">
            <p className="mb-3 text-sm font-semibold tracking-widest text-[#ecb6f3]">安全設計</p>
            <h2 className="text-2xl font-bold leading-snug sm:text-3xl">換了手機、離開公司，還能做什麼？</h2>
            <div className="mt-7 w-full space-y-5">
              {[
                ["平時準備備用憑證", "將另一把有效的 Passkey 保存在可獨立使用的裝置。確認能登入後，再移除不再需要的憑證。"],
                ["遺失後掛失並撤權", "從另一把憑證掛失，停止相關登入及未完成的敏感核准。已部署的鏈上權限要另行確認撤銷結果。"],
                ["工作結束就撤回委任", "代表人或受任人可以撤回文件委任。未完成的簽署會停止，已完成的文件仍可查驗當時的簽署紀錄。"],
              ].map(([title, body]) => <div key={title} className="border-t border-white/25 pt-5">
                <h3 className="font-semibold">{title}</h3><p className="mt-2 text-sm leading-7 text-white/80">{body}</p>
              </div>)}
            </div>
            <Link className="mt-8 inline-flex min-h-12 items-center gap-2 rounded-xl border border-white/40 px-5 text-sm font-semibold hover:bg-white/10 lg:mt-auto" href="/security"><CafecaMark className="size-5" />管理裝置與登入</Link>
          </div>
        </div>
      </section>
      <section id="faq" className="scroll-mt-20 border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
          <Heading label="常見問題" title="開始之前，先了解使用範圍" />
          <div className="mt-7 border-b border-line lg:columns-2 lg:gap-x-12">
            {faq.map(([q, text]) => <details className="group break-inside-avoid border-t border-line" key={q}><summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 font-semibold">
              {q}<span aria-hidden className="text-xl font-normal text-brand group-open:rotate-45">＋</span>
            </summary><p className="max-w-3xl pb-6 text-[15px] leading-7 text-ink-2">{text}</p></details>)}
          </div>
        </div>
      </section>
    </main>
    <footer className="border-t border-line bg-surface-2">
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-5 px-5 pt-9 pb-28 text-sm text-ink-2 sm:px-8 sm:pb-9">
        <div>CAFECA Fintech © 2017 - {new Date().getFullYear()}. All rights reserved.</div>
        <nav aria-label="服務與條款" className="flex flex-wrap gap-x-5 gap-y-3">
          {[["/start", "登入"], ["/link", "連結裝置"], ["/recover", "恢復身分"], ["/terms", "服務條款"], ["/privacy", "隱私權告知"]].map(
            ([href, label]) => <Link key={href} className="hover:text-brand" href={href}>{label}</Link>)}
        </nav>
      </div>
    </footer>
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden">
      <ProofActions compact />
    </div>
  </div>;
}

function Heading({ label, title }: { label: string; title: string }) {
  return <div>
    <p className="mb-3 text-sm font-semibold tracking-widest text-brand">{label}</p>
    <h2 className="text-2xl font-bold leading-snug sm:text-3xl">{title}</h2>
  </div>;
}

function Entry({ href, label }: { href: string; label: string }) {
  return <Link href={href} className="inline-flex items-center gap-2 text-sm font-semibold text-brand hover:underline">
    <CafecaMark className="size-4" />{label}
  </Link>;
}

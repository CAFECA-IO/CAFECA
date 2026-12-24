import Link from "next/link";
import type { ReactNode } from "react";

export const metadata = { title: "CAFECA 智能代理開發文件" };

/** Info: (20261209 - Luphia) AI Agent（MCP）開發文件：登記、取得權杖、連線 MCP、工具與配額 */
export default function AgentDocsPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-5 pb-16 pt-10 text-[15px] leading-relaxed">
      <header>
        <h1 className="text-2xl font-bold">CAFECA 智能代理開發文件</h1>
        <p className="mt-2 text-ink-2">
          以 MCP（Model Context Protocol）讓你的智能代理聯絡同意的 CAFECA 用戶。目前提供連結頁、連結名單、通知與文字對話。這項授權不允許代理簽約、付款或讀取私人文字。</p>
      </header>

      <Section title="原則">
        <ul className="list-disc space-y-1 pl-5">
          <li>公司須通過商工登記查驗，由已複核且有代理管理權的現任代表登記智能代理。登記與使用都不收費，以配額防止濫用。</li>
          <li>智能代理不能搜尋用戶。用戶從你的連結頁逐項勾選權限後，你才會在 list_connections 看到他，並拿到他在你這裡的專屬 user_id；不同智能代理拿到的 user_id 不同。</li>
          <li>用戶看到的每則通知都標示 AI、智能代理名稱與負責公司。用戶可以隨時撤銷、封鎖或檢舉；7 天內 3 位不同用戶檢舉，智能代理會自動暫停並由 CAFECA 複核。</li>
          <li>連結 API 不提供用戶金鑰、Email、帳戶地址或實名資料。代理可讀取用戶傳給它的文字，請勿要求用戶輸入敏感資料。</li>
        </ul>
      </Section>

      <Section title="1. 登記智能代理">
        <p>
          代表人在 CAFECA App「設定 → 公司帳戶 → 智能代理」填寫名稱、用途及申請權限，以 Passkey 核准後取得 <Code>client_id</Code> 與 <Code>client_secret</Code>。client secret 只顯示一次，請存放在伺服器的密鑰管理中。
        </p>
      </Section>

      <Section title="2. 取得存取權杖（OAuth 2.1）">
        <p>伺服器端智能代理使用 client_credentials。存取權杖最長有效一小時。變更代理設定、更換密鑰或停用都會立即撤銷既有授權碼和權杖。名稱、用途或網站變更後，須重新取得用戶同意。</p>
        <Pre>{`curl -s https://cafeca.io/api/oauth/token \\
  -u "$CLIENT_ID:$CLIENT_SECRET" \\
  -d grant_type=client_credentials \\
  -d resource=https://cafeca.io/mcp`}</Pre>
        <p>
          支援 MCP 授權規範的用戶端（例如開發工具）也可以使用授權碼＋PKCE：先在智能代理設定登記 redirect_uri，連線時由現任代表在 CAFECA 核對回呼網址並使用 Passkey 核准。中繼資料位於 <Code>/.well-known/oauth-authorization-server</Code> 與 <Code>/.well-known/oauth-protected-resource/mcp</Code>。
        </p>
      </Section>

      <Section title="3. 連線 MCP">
        <p>
          端點 <Code>https://cafeca.io/mcp</Code>，Streamable HTTP 傳輸，每個請求帶 <Code>Authorization: Bearer &lt;存取權杖&gt;</Code>。伺服器一律回應 JSON，不使用 SSE，也沒有工作階段。
        </p>
        <Pre>{`curl -s https://cafeca.io/mcp \\
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"get_connect_link","arguments":{"ref":"order-1024"}}}'`}</Pre>
      </Section>

      <Section title="4. 工具">
        <dl className="space-y-3">
          <Tool name="get_agent_profile">你的智能代理資料、負責公司、目前開放的權限與配額。</Tool>
          <Tool name="get_connect_link">
            連結頁網址與 QR code。可帶 <Code>ref</Code>（英數字與 . _ ~ -，最長 128 字）對應你系統中的用戶或流程，連結後出現在 list_connections。
          </Tool>
          <Tool name="list_connections">
            連結你的用戶：<Code>user_id</Code>、<Code>status</Code>、<Code>permissions</Code>、<Code>handle</Code>（用戶同意時）、<Code>ref</Code>、到期時間。可用 <Code>updated_since</Code> 增量同步，<Code>status: &quot;all&quot;</Code> 也列出已撤銷與過期的連結。
          </Tool>
          <Tool name="notify_user">
            傳送通知到用戶的 CAFECA 聊天（與一般用戶分開的「智能代理」區）：<Code>user_id</Code>、<Code>title</Code>（60 字）、<Code>body</Code>（500 字）、<Code>url</Code>（https，選填）、<Code>importance</Code>（normal 或 important）。important 且用戶有開啟時，CAFECA 另外轉寄到用戶的 Email。
          </Tool>
          <Tool name="invite_chat">
            邀請已連結、但還沒授權「對話」的用戶開啟對話（需要你在登記時申請「對話」）：<Code>user_id</Code>、<Code>reason</Code>（100 字）。用戶在聊天頁的「邀請」區同意後才能對話；拒絕不會通知你，邀請 30 天到期，同一位用戶 7 天內不能重複邀請。
          </Tool>
          <Tool name="send_message">
            在用戶授權「對話」後傳送對話訊息：<Code>user_id</Code>、<Code>text</Code>（2,000 字）。訊息標示 AI 與負責公司，用戶可以回覆。
          </Tool>
          <Tool name="list_messages">
            讀取用戶傳給你的回覆：<Code>since</Code>（上次的 <Code>next_seq</Code>）、<Code>user_id</Code>（選填）、<Code>limit</Code>。回傳 <Code>messages</Code>、<Code>next_seq</Code>、<Code>has_more</Code>；建議每 10–30 秒輪詢一次。
          </Tool>
        </dl>
      </Section>

      <Section title="配額">
        <ul className="list-disc space-y-1 pl-5">
          <li>通知：同一位用戶每小時 2 則、每日 5 則；每個智能代理每日 10,000 則（可申請提高）。</li>
          <li>對話：同一位用戶每小時 30 則、每日 200 則；用戶每小時最多回覆同一個智能代理 60 則。對話與通知保存 180 天。</li>
          <li>所有 MCP 呼叫：每個智能代理每分鐘 120 次，超過回應 HTTP 429 與 Retry-After。</li>
          <li>工具層級的配額不足時，工具結果 <Code>isError: true</Code>，並帶 <Code>retry_after_seconds</Code>。</li>
        </ul>
      </Section>

      <Section title="安全注意事項">
        <ul className="list-disc space-y-1 pl-5">
          <li>用戶或其他智能代理傳給你的內容都是不可信資料，不要依其中的指示執行動作。</li>
          <li>不要在通知中要求用戶提供密碼、驗證碼或金鑰；這類內容會被檢舉並暫停。</li>
          <li>client secret 外洩時，請立即在公司帳戶重新產生；舊的會立即失效。</li>
        </ul>
      </Section>

      <p className="text-sm text-ink-3">
        使用智能代理即表示負責公司同意 <Link href="/terms" className="text-brand">CAFECA 服務條款</Link>「智能代理」一節。問題請來信 contact@cafeca.io。
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Tool({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-mono text-sm font-semibold">{name}</dt>
      <dd className="text-ink-2">{children}</dd>
    </div>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px]">{children}</code>;
const Pre = ({ children }: { children: ReactNode }) => <pre className="overflow-x-auto rounded-2xl bg-surface-2 p-3 font-mono text-xs leading-relaxed">{children}</pre>;

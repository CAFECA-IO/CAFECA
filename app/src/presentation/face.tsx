import { useEffect, useRef, useState } from "react";
import { type Challenge, type Showing, type Checking, type Verdict,
  beginChecking, beginShowing, HELLO, REQUEST, RESPONSE } from "./exchange";
import { type Fact, type Reason, ProofError, ensure, facts, subjects } from "./profile";
import { type Local, type Stock, loadLocal, sourceIn, stillCurrent } from "./storage";
import { type Consent, review } from "./wallet";
import { Action, Back, Badge, Check, Heading, type Screen, PickFact, UnlockBox, date, message, printable } from "./ui";
import { OpticalCode, Scan } from "./optical";

type Stage =
  | { at: "choose" }
  | { at: "hello"; device: Showing }
  | { at: "read"; fact: Fact }
  | { at: "request"; reader: Checking }
  | { at: "scan"; device: Showing }
  | { at: "collect"; reader: Checking }
  | { at: "unlock"; challenge: Challenge; slot: Stock }
  | { at: "consent"; preview: Consent }
  | { at: "response"; response: string; expires: number; sample: boolean }
  | { at: "result"; result: Verdict }
  | { at: "stopped"; reason: Reason };

function remaining(stage: Stage) {
  if ("device" in stage) return stage.device.expires;
  if ("reader" in stage) return stage.reader.expires;
  if ("challenge" in stage) return stage.challenge.expires;
  if ("preview" in stage) return stage.preview.expires;
  if ("expires" in stage) return stage.expires;
  return 0;
}
function Pair({ code }: { code: string }) {
  return <div className="pair"><span>雙方核對碼</span><strong>{code}</strong></div>;
}
function Summary({ fact, value }: { fact: Fact; value: string | true }) {
  return <div className="disclosure">
    <span>{subjects[fact].label}</span>
    <strong>{value === true ? "是，已滿 18 歲" : value}</strong>
  </div>;
}
function VerdictCard({ result }: { result: Verdict }) {
  return <>
    <Badge sample={result.sample} />
    <Heading label={result.sample ? "示範驗簽完成" : "簽發、持有與狀態檢查通過"}>
      {result.sample ? "這是範例資料" : result.fact === "age_over_18" ? "已證明年滿 18 歲" : "姓名證明有效"}
    </Heading>
    <Summary fact={result.fact} value={result.value} />
    <dl>
      <dt>簽發來源</dt><dd>{result.issuer}</dd>
      <dt>狀態截至</dt><dd>{date(result.asOf)}</dd>
      <dt>狀態更新期限</dt><dd>{date(result.statusUntil)}</dd>
      <dt>證明到期</dt><dd>{date(result.validUntil)}</dd>
    </dl>
    <p className="notice">{result.sample ? "合成資料不可作為資格或身分依據。" : "已確認對方能使用本份證明的金鑰。"}
      尚未比對眼前本人。離線期間可能已有新撤銷。</p>
    <details><summary>檢視採信依據</summary><p>你事先採信的簽發者指紋</p><code>{printable(result.pin)}</code>
      <p className="hint">已核對本次請求、欄位、簽發與持有簽章、有效期及整批狀態。沒有建立帳號或保留原始證明。</p></details>
  </>;
}

function availableStock(state: Local, now: number) {
  return state.stock.filter(row => {
    const source = sourceIn(state, row.pin);
    return row.validUntil > now && source && source.expires > now && source.allowed.includes(row.fact);
  });
}

export function Face({ state, save, run, busy, verify }: Screen & { verify: boolean }) {
  const [stage, setStage] = useState<Stage>({ at: "choose" });
  const [compared, setCompared] = useState(false);
  const [slotId, setSlotId] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const active = useRef<{ cancel: () => void } | null>(null);
  const expires = remaining(stage);
  const seconds = Math.max(0, Math.ceil((expires - now) / 1000));
  const stock = availableStock(state, now);
  function close() {
    active.current?.cancel();
    active.current = null;
    setStage({ at: "choose" });
    setCompared(false);
    setSlotId("");
    setNow(Date.now());
    run(async () => save(await loadLocal()));
  }
  useEffect(() => () => { active.current?.cancel(); active.current = null; }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelector("main")?.focus({ preventScroll: true });
  }, [stage.at]);
  useEffect(() => {
    if (!expires) return;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= expires) {
        active.current?.cancel();
        active.current = null;
        setStage({ at: "stopped", reason: "expired" });
      }
    };
    const interval = window.setInterval(tick, 500);
    return () => window.clearInterval(interval);
  }, [expires]);
  useEffect(() => {
    if (stage.at !== "result" && stage.at !== "consent") return;
    function clear() {
      active.current?.cancel();
      active.current = null;
      setCompared(false);
      setSlotId("");
      setStage({ at: "choose" });
    }
    const hide = () => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", hide);
    hide();
    const timeout = stage.at === "result" ? window.setTimeout(clear, 60000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.clearTimeout(timeout);
    };
  }, [stage.at]);
  function step(action: () => Promise<Stage>) {
    run(async () => {
      try {
        const next = await action();
        setNow(Date.now());
        setStage(next);
      } catch (err) {
        active.current?.cancel();
        active.current = null;
        setStage({ at: "stopped", reason: err instanceof ProofError ? err.reason : "invalid" });
      }
    });
  }
  function choose(fact: Fact) {
    if (verify) setStage({ at: "read", fact });
    else step(async () => {
      await stillCurrent(state);
      const device = await beginShowing(fact);
      active.current = device;
      return { at: "hello", device };
    });
  }

  if (stage.at === "choose") {
    const allowed = facts.filter(f => verify
      ? state.trusted.some(a => a.allowed.includes(f) && a.expires > now)
      : stock.some(row => row.fact === f));
    const hasTrust = state.trusted.some(a => a.allowed.length);
    const update = !verify && !allowed.length && state.stock.some(row => {
      const source = sourceIn(state, row.pin);
      return row.validUntil > now && source && !source.sample && source.allowed.includes(row.fact) && source.expires <= now;
    });
    if (update) return <>
      <Heading label="出示證明 · 當面" desc="你還有未到期的證明。請先取得原簽發者最新的整批狀態，無須重新領證。">
        請更新簽發資料
      </Heading>
      <Action href="#sources">更新簽發資料</Action>
      <Back>回到離線工具</Back>
    </>;
    return <>
      <Heading label={verify ? "查驗他人 · 當面" : "出示證明 · 當面"}
        desc={allowed.length ? "一次只選一項。兩台裝置需在 90 秒內完成三次掃碼。" : verify
          ? "請事先從自己信任的管道取得簽發資料。查驗不需登入或向 CAFECA 登記。"
          : "證明與帳戶分開。你可向獨立簽發者申請，或先用範例練習。"}>
        {allowed.length ? verify ? "想確認哪一項？" : "想出示什麼？" : verify
          ? hasTrust ? "請更新簽發資料" : "先選擇信任來源" : state.pending ? "等候簽發回覆" : "還沒有可用的證明"}
      </Heading>
      <PickFact available={allowed} onPick={choose} />
      {!verify && <>
        <Action secondary={!!allowed.length} href="#join">{state.pending ? "接收簽發回覆" : "加入證明"}</Action>
        {!state.pending && !allowed.length && <Action secondary href="#sample">用範例練習</Action>}
      </>}
      {(verify || state.stock.length > 0) && <Action href="#sources" secondary={!verify || !!allowed.length}>
        {hasTrust ? "管理簽發來源" : "加入簽發來源"}</Action>}
      <Back>回到離線工具</Back>
    </>;
  }

  function content() {
    switch (stage.at) {
      case "hello": return <>
        <Heading label="出示 1 / 3 · 連線" desc="這張碼只用來配對，沒有姓名、帳號或證明。">請對方掃描此碼</Heading>
        <OpticalCode label="限時連線碼" value={stage.device.hello} />
        <Action onClick={() => setStage({ at: "scan", device: stage.device })}>對方已掃，下一步</Action>
      </>;
      case "read": return <>
        <Heading label="查驗 1 / 3 · 連線" desc={"只要求「" + subjects[stage.fact].label + "」，用途為" + subjects[stage.fact].purpose + "。"}>掃描對方的連線碼</Heading>
        <Scan label="掃描連線碼" prefix={HELLO} onValue={s => step(async () => {
          await stillCurrent(state);
          const reader = await beginChecking(s, stage.fact, async pin => sourceIn(state, pin));
          active.current = reader;
          return { at: "request", reader };
        })} />
      </>;
      case "request": return <>
        <Heading label="查驗 2 / 3 · 提出要求" desc="請對方掃完所有畫面，再一起核對下方 8 碼。">請對方掃描請求碼</Heading>
        <OpticalCode label="加密請求碼" value={stage.reader.request} />
        <Pair code={stage.reader.code} />
        <Action onClick={() => setStage({ at: "collect", reader: stage.reader })}>核對碼相同，下一步</Action>
      </>;
      case "scan": return <>
        <Heading label="出示 2 / 3 · 核對請求" desc="對方螢幕會輪播多張 QR，請持續對準至讀取完成。">掃描對方的請求碼</Heading>
        <Scan label="掃描請求碼" prefix={REQUEST} onValue={s => step(async () => {
          const challenge = await stage.device.receive(s);
          const slot = stock.find(row => row.fact === challenge.fact);
          ensure(slot, "expired");
          return { at: "unlock", challenge, slot };
        })} />
      </>;
      case "unlock": {
        const matches = stock.filter(row => row.fact === stage.challenge.fact);
        const selected = matches.find(row => row.id === slotId) ?? stage.slot;
        const source = sourceIn(state, selected.pin)!;
        return <>
          <Heading label="出示 2 / 3 · 附近裝置，身分未核實" desc={"對方聲明用途為" + subjects[selected.fact].purpose + "，不留存。"}>
            對方要求{subjects[selected.fact].label}
          </Heading>
          <Pair code={stage.challenge.code} />
          <Check checked={compared} change={setCompared}>已與面前的查驗人當面核對相同 8 碼</Check>
          <label>選一份證明
            <select value={selected.id} onChange={e => setSlotId(e.target.value)}>
              {matches.map((row, i) => <option key={row.id} value={row.id}>
                {i + 1} · {sourceIn(state, row.pin)!.name} · {row.pin.slice(0, 8)} · {date(row.validUntil)} 到期
              </option>)}
            </select>
          </label>
          <Badge sample={source.sample} />
          <p className="hint">解鎖後可先查看完整內容，再決定是否交付。</p>
          <UnlockBox existing={state.wallet} run={run} busy={busy} disabled={!compared} label="解鎖預覽" onUnlock={async access => {
            ensure(compared);
            try {
              await stillCurrent(state);
              const preview = await review(state, access, stage.challenge, selected.id);
              setStage({ at: "consent", preview });
            } catch (err) {
              if (err instanceof ProofError && err.reason === "unlock") throw err;
              stage.challenge.cancel();
              setStage({ at: "stopped", reason: err instanceof ProofError ? err.reason : "invalid" });
            }
          }} />
        </>;
      }
      case "consent": {
        const p = stage.preview;
        return <>
          <Badge sample={p.sample} />
          <Heading label="出示 3 / 3 · 最後確認">只出示{subjects[p.fact].label}？</Heading>
          <Summary fact={p.fact} value={p.value} />
          {stock.filter(row => row.pin === p.pin && row.fact === p.fact).length === 1 &&
            <p className="hint">這是此來源最後一份{subjects[p.fact].label}證明。{p.sample ? "之後可重新建立範例。" : "下次使用前請先向簽發者補領。"}</p>}
          <dl>
            <dt>接收方</dt><dd>附近裝置 · 身分未核實</dd>
            <dt>對方聲明</dt><dd>{subjects[p.fact].purpose} · 不留存</dd>
            <dt>簽發者</dt><dd>{p.issuer}</dd>
            <dt>不交付</dt><dd>{subjects[p.fact].excluded}</dd>
          </dl>
          <p className="notice">{p.fact === "verified_name" && "全名可能被用來跨場合辨識你。"}對方可另行記錄。確認會消耗一份，即使對方未掃完也不會重用。</p>
          <details><summary>同時交付的驗證資料</summary>
            <p>簽發證書、本份公鑰、簽章、效期（至 {date(p.validUntil)}）、狀態索引和請求摘要。狀態截至 {date(p.asOf)}。核對碼 {p.code}。</p>
            <code>{printable(p.pin)}</code>
          </details>
          <Action disabled={busy} onClick={() => step(async () => {
            const response = await p.release(true);
            const next = await loadLocal();
            save(next);
            return { at: "response", response, expires: p.expires, sample: p.sample };
          })}>確認出示一次</Action>
        </>;
      }
      case "response": return <>
        <Badge sample={stage.sample} />
        <Heading label="已使用一份 · 等待掃描" desc="請讓對方掃完所有畫面，在自己的裝置確認結果。此處無法得知對方是否已收到。">出示加密回應</Heading>
        <OpticalCode label="加密證明碼" value={stage.response} />
      </>;
      case "collect": return <>
        <Heading label="查驗 3 / 3 · 驗章" desc="持續對準，直到讀完所有畫面。只採信這台裝置的查驗結果。">掃描對方的回應碼</Heading>
        <Pair code={stage.reader.code} />
        <Scan label="掃描回應碼" prefix={RESPONSE} onValue={s => step(async () => {
          await stillCurrent(state);
          const result = await stage.reader.verify(s);
          await stillCurrent(state);
          return { at: "result", result };
        })} />
      </>;
      case "result": return <VerdictCard result={stage.result} />;
      case "stopped": return <>
        <Heading label="本次已停止">{stage.reason === "revoked" || stage.reason === "invalid" ? "未通過" : "目前無法確認"}</Heading>
        <p className="warning" role="alert">{message(new ProofError(stage.reason))}</p>
        {!verify && stage.reason === "revoked" && <Action href="#manage">管理本機證明</Action>}
        {(stage.reason === "stale" || stage.reason === "unknown") && <Action href="#sources">管理簽發來源</Action>}
      </>;
    }
  }
  return <>
    {!!expires && <div className="timer" aria-label="本次剩餘秒數">剩餘 {seconds} 秒</div>}
    {content()}
    {stage.at === "response" || stage.at === "result" ? <Action onClick={close}>結束並清除畫面</Action> :
      <Back onClick={close}>{stage.at === "stopped" ? "重新選擇" : "取消本次查驗"}</Back>}
  </>;
}

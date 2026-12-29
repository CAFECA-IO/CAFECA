import { useState } from "react";
import { OpticalCode, Scan } from "./optical";
import { SOURCE, maxFrames } from "./frames";
import { type Fact, dec, enc, ensure, facts, fingerprint, parseJSON, subjects, text, utf8 } from "./profile";
import { type TrustEntry, commitLocal } from "./storage";
import { type Bulletin, type Source, inspectBulletin } from "./trust";
import { Action, Back, Badge, Check, Download, Heading, ReadFile, type Screen, UnlockBox, date, printable } from "./ui";
import { discard, enroll, importProof, samplePack, trustChanges } from "./wallet";

export function PublicSource({ bulletin, pin, name }: { bulletin: Bulletin; pin: string; name: string }) {
  const encoded = SOURCE + enc(utf8(JSON.stringify(bulletin)));
  return <div className="stack">
    <p>{name} · SHA-256</p>
    <code>{printable(pin)}</code>
    {encoded.length <= 320 * maxFrames && <details>
      <summary>顯示公開資料 QR</summary>
      <OpticalCode value={encoded} label="簽發者公開資料" />
    </details>}
    <Download data={bulletin} name="status">下載簽發者公開資料</Download>
  </div>;
}
function SourceDetails({ item, state, save, run }: Screen & { item: TrustEntry }) {
  return <details className="item">
    <summary>{item.name} · {item.allowed.length ? item.allowed.map(f => subjects[f].label).join("、") : "已停止採信"}</summary>
    <div className="stack">
      <Badge sample={item.sample} />
      <p>發布於 {date(item.issued)}，{date(item.expires)} 前須更新。</p>
      <PublicSource {...item} />
      {!!item.allowed.length && <Back onClick={() => run(async () => {
        const trusted = state.trusted.map(row => row.pin === item.pin ? { ...row, allowed: [] } : row);
        save(await commitLocal(state, { trusted }));
      })}>停止採信這個來源</Back>}
    </div>
  </details>;
}

export function Sources(props: Screen) {
  const { state, run, save, busy } = props;
  const [source, setSource] = useState<Source>();
  const [approved, setApproved] = useState(false);
  const [pin, setPin] = useState("");
  const [allowed, setAllowed] = useState<Fact[]>([]);
  const [saved, setSaved] = useState<TrustEntry>();
  async function select(value: unknown) {
    const result = await inspectBulletin(value);
    const old = state.trusted.find(row => row.pin === result.pin);
    setAllowed(old?.allowed ?? []);
    setPin("");
    setApproved(false);
    setSource(result);
  }
  if (saved) return <>
    <Badge sample={saved.sample} />
    <Heading label="本機信任設定" desc={saved.name + " · 狀態更新期限 " + date(saved.expires)}>簽發資料已保存</Heading>
    {state.stock.some(item => item.pin === saved.pin && saved.allowed.includes(item.fact)) &&
      <Action href="#show">出示證明</Action>}
    <Action href="#verify">查驗他人</Action>
    {!saved.sample && <Action href="#join" secondary>向這個來源申請證明</Action>}
    <Back>回到離線工具</Back>
  </>;
  if (source) {
    const previous = state.trusted.find(row => row.pin === source.pin);
    const sameScope = previous && allowed.every(f => previous.allowed.includes(f));
    const needsPin = !source.sample && !sameScope;
    return <>
      <Badge sample={source.sample} />
      <Heading label="簽章相符 · 尚待你確認" desc="名稱由簽發者自填。請從已知的獨立管道核對完整指紋，避免直接採信出示者提供的來源。">
        {source.name}
      </Heading>
      <code>{printable(source.pin)}</code>
      <p className="hint">資料發布於 {date(source.issued)}，有效至 {date(source.expires)}。</p>
      {needsPin && <label>輸入另行取得的完整 SHA-256 指紋
        <input autoComplete="off" spellCheck={false} value={pin} maxLength={96} onChange={e => setPin(e.target.value)} />
      </label>}
      <fieldset><legend>允許這個來源證明哪些事？</legend>
        {facts.map(f => <Check key={f} checked={allowed.includes(f)} change={v => setAllowed(v ? [...allowed, f] : allowed.filter(x => x !== f))}>
          {subjects[f].label}
        </Check>)}
      </fieldset>
      <Check checked={approved} change={setApproved}>{source.sample ? "僅用來練習，不作為真實身分依據" :
        sameScope ? "已核對原有來源和更新時間" : "已從獨立可信管道核對完整指紋與簽發資格"}</Check>
      <Action disabled={busy || !approved || !allowed.length || (needsPin && !pin)} onClick={() => run(async () => {
        const changes = await trustChanges(state, source, allowed, needsPin ? pin : source.pin);
        save(await commitLocal(state, changes));
        setSaved(changes.trusted[0]);
      })}>{source.sample ? "加入示範來源" : "確認採信範圍"}</Action>
      <Back onClick={() => setSource(undefined)} />
    </>;
  }
  return <>
    <Heading label="來源與狀態" desc="在這台裝置決定信任誰。建議出門前取得簽發者最新的整批狀態，最長有效 24 小時。">加入或更新簽發來源</Heading>
    <ReadFile run={run} onValue={select}>讀取公開資料檔</ReadFile>
    <Scan label="掃描公開資料 QR" prefix={SOURCE} onValue={raw => run(() => select(parseJSON(text(dec(raw.slice(SOURCE.length))))))} />
    {!!state.trusted.length && <section className="stack">
      <h2>這台裝置上的來源</h2>
      {state.trusted.map(item => <SourceDetails key={item.pin} item={item} {...props} />)}
    </section>}
    <Back>回到離線工具</Back>
  </>;
}

export function Sample({ state, run, save, busy }: Screen) {
  const [item, setItem] = useState<TrustEntry>();
  if (item) return <>
    <Badge sample />
    <Heading label="已在本機建立" desc="在另一台裝置選「查驗他人」→「加入簽發來源」→「掃描公開資料 QR」，依提示加入示範來源。">先讓對方加入範例</Heading>
    <PublicSource {...item} />
    <Action href="#show">對方已準備好，出示證明</Action>
    <Back>回到離線工具</Back>
  </>;
  return <>
    <Heading label="離線練習" desc="只在出示的這台裝置建立一次。系統會簽發「年滿 18 歲」和「林予安」兩種合成資料，各三份。">建立示範證明</Heading>
    <p className="notice">使用獨立的示範簽發者，有效狀態最長 24 小時。兩台裝置都會標示示範，請勿用於真實查驗。</p>
    <UnlockBox existing={state.wallet} busy={busy} run={run} label="建立範例" onUnlock={async access => {
      const next = await samplePack(state, access);
      save(next);
      setItem(next.trusted[0]);
    }} />
    <Back />
  </>;
}

export function Join({ state, run, save, busy }: Screen) {
  const [now] = useState(() => Date.now());
  const [pin, setPin] = useState("");
  const [claim, setClaim] = useState<Fact>();
  const [n, setN] = useState(3);
  const [envelope, setEnvelope] = useState<unknown>();
  const [complete, setComplete] = useState(false);
  const [receipt, setReceipt] = useState("");
  const eligible = state.trusted.filter(row => !row.sample && row.allowed.length && row.expires > now);
  const item = eligible.find(row => row.pin === pin) ?? eligible[0];
  const fact = item?.allowed.find(f => f === claim) ?? item?.allowed[0];
  const { pending } = state;
  if (complete) return <>
    <Heading label="欄位、裝置、簽章與狀態已核對" desc="每份證明只能出示一次。">證明已加入</Heading>
    <Action href="#show">出示證明</Action>
    <Back>回到離線工具</Back>
  </>;
  if (pending) {
    const source = state.trusted.find(row => row.pin === pending.pin);
    return <>
      <Heading label="領取證明" desc={(source?.name ?? "原來源") + " · " + subjects[pending.fact].label + " · " + date(pending.expires) + " 前完成"}>
        {envelope ? "驗證簽發回覆" : "將申請交給簽發者"}
      </Heading>
      {!envelope && <>
        <p>請和簽發者當面核對申請摘要，依照對方的程序完成身分查核。申請檔只包含本次公鑰與簽署請求。</p>
        {receipt ? <code>{printable(receipt)}</code> :
          <Back onClick={() => run(async () => setReceipt(await fingerprint(JSON.stringify(pending.application))))}>顯示申請摘要</Back>}
        <Download name="application" data={pending.application}>下載申請檔</Download>
        <ReadFile run={run} onValue={async value => {
          ensure(!!value && typeof value === "object" && "format" in value && value.format === "cafeca-encrypted-1");
          setEnvelope(value);
        }}>讀取加密回覆檔</ReadFile>
        <a className="quiet" href="#sources">更新簽發資料</a>
      </>}
      {envelope != null && <UnlockBox existing={state.wallet} busy={busy} run={run} label="驗證並加入" onUnlock={async access => {
        save(await importProof(state, access, envelope));
        setEnvelope(undefined);
        setComplete(true);
      }} />}
      <Back>稍後再處理</Back>
    </>;
  }
  return <>
    <Heading label="取得外部簽發證明" desc="你可以自行選擇簽發者。請先核對對方的身分和資格，再決定是否申請。">加入證明</Heading>
    {!item ? <Action href="#sources">加入或更新簽發來源</Action> : <>
      <label>簽發來源<select value={item.pin} onChange={e => setPin(e.target.value)}>
        {eligible.map(a => <option key={a.pin} value={a.pin}>{a.name} · {a.pin.slice(0, 8)}</option>)}
      </select></label>
      <label>申請項目<select value={fact} onChange={e => setClaim(e.target.value as Fact)}>
        {item.allowed.map(f => <option key={f} value={f}>{subjects[f].label}</option>)}
      </select></label>
      <label>一次性證明數量<select value={n} onChange={e => setN(Number(e.target.value))}>
        {[1, 3, 5, 8].map(x => <option key={x} value={x}>{x} 份</option>)}
      </select></label>
      <UnlockBox existing={state.wallet} busy={busy} run={run} label="建立申請" onUnlock={async access => {
        const next = await enroll(state, access, item.pin, fact, n);
        save(next);
        setReceipt(await fingerprint(JSON.stringify(next.pending!.application)));
      }} />
    </>}
    <Back />
  </>;
}

export function Manage({ state, busy, run, save }: Screen) {
  const [remove, setRemove] = useState<"all" | "invalid" | "pending">();
  return <>
    <Heading label="只存放在此瀏覽器" desc="狀態過期時需另行更新，實際可用性以驗章結果為準。">我的離線證明</Heading>
    {state.stock.length > 0 ? <ul className="stock">
      {state.stock.map(row => {
        const source = state.trusted.find(a => a.pin === row.pin);
        return <li key={row.id}><strong>{subjects[row.fact].label}{source?.sample ? " · 示範" : ""}</strong>
          <span>{source?.name} · {date(row.validUntil)} 到期</span></li>;
      })}
    </ul> : <p>目前尚無已簽發的證明。</p>}
    <Action href="#join">{state.pending ? "繼續申請" : "加入證明"}</Action>
    <Action href="#sources" secondary>管理簽發來源</Action>
    {state.wallet && <details><summary>管理本機資料</summary>
      <div className="stack">
        {state.pending && <Back onClick={() => setRemove("pending")}>取消未完成申請</Back>}
        <Back onClick={() => setRemove("invalid")}>清除已過期或撤銷的證明</Back>
        <Back onClick={() => setRemove("all")}>刪除所有持有人證明和申請</Back>
        {remove && <>
          <p className="warning">{remove === "all" ? "將移除這台裝置上的所有持有人證明、申請與對應金鑰。" :
            remove === "pending" ? "將移除原申請的收件金鑰。" : "將清除超過效期、或依這台裝置的有效狀態已撤銷的證明。"}無法復原。遺失或外洩須另向簽發者申請撤銷。</p>
          <UnlockBox key={remove} existing={state.wallet} busy={busy} run={run} label="確認刪除" onUnlock={async access => {
            save(await discard(state, access, remove));
            setRemove(undefined);
          }} />
        </>}
      </div>
    </details>}
    <Back>回到離線工具</Back>
  </>;
}

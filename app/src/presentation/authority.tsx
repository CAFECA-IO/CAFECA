import { useState } from "react";
import { type Authority, createAuthority, issue, publish, revoke } from "./issuer";
import { sealGrant, validateApplication } from "./enrollment";
import { DAY, ensure, fingerprint, subjects, validName } from "./profile";
import { protect, unlockLocal } from "./protection";
import { commitLocal } from "./storage";
import { checkUpdate, inspectBulletin } from "./trust";
import { PublicSource } from "./setup";
import { Action, Back, Check, Download, Heading, ReadFile, type Screen, UnlockBox, date, printable } from "./ui";

type Reviewed = Awaited<ReturnType<typeof validateApplication>>;
type Operation = { kind: "update" } | { kind: "issue"; reviewed: Reviewed; digest: string; raw: unknown } |
  { kind: "revoke"; digest: string };

export function AuthorityPage({ state, save, run, busy }: Screen) {
  const [name, setName] = useState("");
  const [op, setOp] = useState<Operation>();
  const [approved, setApproved] = useState(false);
  const [checked, setChecked] = useState(false);
  const [file, setFile] = useState<Awaited<ReturnType<typeof sealGrant>>>();
  const [published, setPublished] = useState(false);
  const [today, setToday] = useState(() => Math.floor(Date.now() / DAY) * DAY);
  const current = state.issuer;
  function reset() {
    setName("");
    setApproved(false);
    setChecked(false);
    setOp(undefined);
    setFile(undefined);
    setPublished(false);
    setToday(Math.floor(Date.now() / DAY) * DAY);
  }
  if (!current) return <>
    <Heading label="獨立簽發工具 · 原型" desc="任何人都能建立來源，由查驗人自行決定是否採信。不代表 CAFECA 或政府已認證你的資格。">
      建立本機簽發來源
    </Heading>
    <p className="warning">限合成資料演練。私鑰與撤銷索引只存於本瀏覽器。請使用隔離裝置，遺失資料將無法續發狀態或撤銷。</p>
    <label>公開簽發名稱<input value={name} maxLength={60} autoComplete="off" onChange={e => setName(e.target.value)} /></label>
    <UnlockBox busy={busy} run={run} disabled={!validName(name)} label="建立簽發來源" onUnlock={async access => {
      const { lock } = await unlockLocal("issuer", access);
      const issuer = await createAuthority(name, false);
      const { pin, bulletin, issued } = await inspectBulletin(await publish(issuer));
      save(await commitLocal(state, { issuer: { pin, name, sealed: await protect(lock, issuer), bulletin, issued } }));
      reset();
    }} />
    <Back />
  </>;
  if (file) return <>
    <Heading label="已完成簽發" desc="只交給原申請人。請保留原申請檔，必要時可用來指定要撤銷的批次。">下載裝置專用加密檔</Heading>
    <Download name="grant" data={file}>下載加密回覆</Download>
    <p className="notice">關閉後請勿重新簽發同一份申請。若交付中斷，請先撤銷原批次。</p>
    <Back onClick={reset}>已保存，返回</Back>
  </>;
  if (!op) return <>
    <Heading label="獨立簽發工具 · 原型" desc="供合成資料演練。請以可信渠道另行公布完整指紋，至少每日發布一次整批狀態。">{current.name}</Heading>
    {published && <p role="status" className="notice">已發布新狀態。請分送最新公開資料，舊快照在期限內仍可能被採用。</p>}
    <p className="hint">目前狀態發布於 {date(current.issued)}，請在有效期內更新。</p>
    <PublicSource {...current} />
    {current.issued < today ? <p className="warning">簽發前請先更新今天的整批狀態，並讓雙方取得最新公開資料。</p> :
    <ReadFile run={run} onValue={async raw => {
      const reviewed = await validateApplication(raw, current.pin, Date.now());
      setOp({ kind: "issue", reviewed, raw, digest: await fingerprint(JSON.stringify(raw)) });
    }}>讀取申請與核實資料</ReadFile>}
    <Action secondary onClick={() => setOp({ kind: "update" })}>更新整批狀態</Action>
    <details><summary>撤銷已發出的證明</summary>
      <p className="hint">用原申請檔的完整摘要比對批次。撤銷後公開狀態將一併更新。</p>
      <ReadFile run={run} onValue={async raw => setOp({ kind: "revoke", digest: await fingerprint(JSON.stringify(raw)) })}>
        讀取要撤銷的原申請
      </ReadFile>
    </details>
    <Back>回到離線工具</Back>
  </>;
  const issueName = op.kind === "issue" && op.reviewed.fact === "verified_name";
  return <>
    <Heading label={current.name}>{op.kind === "issue" ? "審查原裝置申請" :
      op.kind === "revoke" ? "撤銷這批證明？" : "發布最新狀態"}</Heading>
    {op.kind !== "update" && <><p>完整申請摘要</p><code>{printable(op.digest)}</code></>}
    {op.kind === "issue" && <>
      <p>{subjects[op.reviewed.fact].label} · {op.reviewed.points.length} 份 · 有效期最長 7 天</p>
      <Check checked={checked} change={setChecked}>已當面核對完整申請摘要及申請人對裝置的控制</Check>
      {issueName && <label>另經核實的完整姓名<input value={name} maxLength={60} autoComplete="off" onChange={e => setName(e.target.value)} /></label>}
      <Check checked={approved} change={setApproved}>{issueName ? "我已獨立核實這個姓名" : "我已獨立核實申請人年滿 18 歲"}</Check>
    </>}
    {op.kind === "revoke" && <Check checked={approved} change={setApproved}>我已確認應撤銷此批次全部證明，無法還原</Check>}
    {op.kind === "update" && <p>簽發新的整批狀態，請在 24 小時內再次更新。每次發布需相隔至少一秒。</p>}
    <UnlockBox existing={current.sealed} busy={busy} run={run}
      disabled={op.kind !== "update" && (!approved || (op.kind === "issue" && (!checked || (issueName && !validName(name)))))}
      label={op.kind === "issue" ? "確認簽發" : op.kind === "revoke" ? "撤銷並更新狀態" : "簽署新狀態"}
      onUnlock={async access => {
        const { lock, data } = await unlockLocal<Authority>("issuer", access, current.sealed);
        ensure(data && data.certificate === current.bulletin.certificate, "mismatch");
        if (op.kind === "issue") {
          ensure(checked && approved);
          const now = Date.now();
          const snapshot = await inspectBulletin(current.bulletin, now);
          ensure(snapshot.issued >= Math.floor(now / DAY) * DAY, "stale");
          const result = await issue(data, op.raw, issueName ? { verified_name: name } : { age_over_18: true }, now);
          const envelope = await sealGrant(result.grant, op.reviewed.recipient);
          save(await commitLocal(state, { issuer: { ...current, sealed: await protect(lock, result.authority) } }));
          reset();
          setFile(envelope);
        } else {
          let next = data;
          if (op.kind === "revoke") {
            const found = Object.entries(data.allocations).find(([, allocation]) => allocation.request === op.digest);
            ensure(approved && found, "mismatch");
            next = revoke(data, found[0]);
            ensure(next.revoked.length > data.revoked.length, "used");
          }
          const fresh = await inspectBulletin(await publish(next));
          checkUpdate(await inspectBulletin(current.bulletin, current.issued), fresh);
          save(await commitLocal(state, { issuer: { ...current, bulletin: fresh.bulletin,
            issued: fresh.issued, sealed: await protect(lock, next) } }));
          reset();
          setPublished(true);
        }
      }} />
    <Back onClick={reset} />
  </>;
}

import "server-only";

/**
 * Info: (20260930 - Luphia)
 * 調閱時限與保存期限（規格 §16.6 P3-B4／B5）。
 * 目前的數值是給法律顧問審閱的草案預設值；法遵定案後以環境變數設定，並設 POLICY_APPROVED=1、POLICY_VERSION=<定案版本>。
 */
const n = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

export function policy() {
  return {
    version: process.env.POLICY_VERSION ?? "draft-2026-09",
    approved: process.env.POLICY_APPROVED === "1",
    disclosure: {
      /** Info: (20260930 - Luphia) 洗錢防制與當事人同意（同意後）：幾個工作天內回應 */
      amlBusinessDays: n("DISCLOSURE_SLA_AML_DAYS", 5),
      /** Info: (20260930 - Luphia) 司法機關：文書未載期限時，幾個工作天內回應 */
      authorityBusinessDays: n("DISCLOSURE_SLA_AUTHORITY_DAYS", 5),
      /** Info: (20260930 - Luphia) 當事人同意請求：幾天未回覆即失效 */
      consentDays: n("DISCLOSURE_CONSENT_DAYS", 7),
      /** Info: (20260930 - Luphia) 放行後資料包可下載的天數 */
      packageDays: n("DISCLOSURE_PACKAGE_DAYS", 7),
    },
    retention: {
      /** Info: (20260930 - Luphia) 已被較新核准案件取代的舊案件：證件影像、臉部影片與人臉特徵保存天數 */
      supersededCaseDays: n("RETENTION_SUPERSEDED_CASE_DAYS", 180),
      /** Info: (20260930 - Luphia) 未通過的案件：證件影像、臉部影片與人臉特徵保存天數 */
      rejectedCaseDays: n("RETENTION_REJECTED_CASE_DAYS", 180),
      /** Info: (20261208 - Luphia) 帳號終止後，實名證據（證件影像、臉部影片、人臉特徵）再保存幾年（隱私權告知第四點） */
      closedAccountYears: n("RETENTION_CLOSED_ACCOUNT_YEARS", 5),
      /** Info: (20261208 - Luphia) 有效的實名證據、調閱紀錄、稽核紀錄 */
      activeEvidence: "使用服務期間保存；帳號終止後依 closedAccountYears 清除實名影像",
    },
    account: {
      /** Info: (20261208 - Luphia) 超過幾天未使用視為久未使用（服務條款第八條） */
      inactiveDays: n("ACCOUNT_INACTIVE_DAYS", 365),
      /** Info: (20261208 - Luphia) 預定刪除後的寬限期：期間內使用者再次使用即自動取消 */
      graceDays: n("ACCOUNT_DELETION_GRACE_DAYS", 30),
    },
  };
}

/** Info: (20260930 - Luphia) 加上 N 個工作天（略過週六、週日；國定假日尚未計入） */
export function addBusinessDays(from: number, days: number): number {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = new Date(d.getTime() + 8 * 3600_000).getUTCDay(); // Info: (20260930 - Luphia) 台灣時間
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.getTime();
}

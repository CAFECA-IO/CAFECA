import type { Phase } from "@/server/migration/model";

export const steps = ["預檢", "隔離演練", "來源停寫", "最終移交", "正式驗收", "啟用與結案"];
export const stages: Record<Phase, [number, string, string]> = {
  PREFLIGHT: [0, "核對兩端", "確認主機、部署、資料目錄與密鑰相容性。預檢不會移動業務資料。"],
  EXPORTING: [1, "建立演練快照", "來源仍提供服務。快照按檔案分段、加密及驗證。"],
  REHEARSING: [1, "隔離演練中", "production 會在隔離卷還原，用自有節點核對收據並重建事件索引。"],
  PREPARED: [1, "演練通過", "請先確認已完成備份與復原演習，並取得維護時段核准。演練結果有效六小時。"],
  FREEZING: [2, "等待確認停寫", "維運人員須重啟來源服務，核對所有寫入已排空並完成備份，再簽署 seal。"],
  FROZEN: [2, "來源已停寫", "正在讀取最終清單。快照僅包含停寫後仍存在的檔案。"],
  TRANSFERRING: [3, "傳輸中", "目標正在核對清單並接收尚未驗證的分段。"],
  VERIFYING: [3, "驗證還原結果", "核對附件、合約、收據、稽核鏈與索引進度。"],
  VERIFIED: [4, "最終快照已驗證", "兩端仍停寫。在受控的 cafeca.io 驗收登入與路由，再由維運人員簽署交接。"],
  ROUTED: [4, "路由已驗收", "流量切換與開放寫入分開執行。仍需來源的接管憑證。"],
  RELEASED: [4, "來源已交出寫入權", "原站將持續封鎖。後續須在 production 核對接管與備份狀態。"],
  OPENING: [5, "準備啟用", "production 重啟後會再次核對最終快照與節點。"],
  ACTIVE: [5, "production 已啟用", "請核對登入與背景工作，完成新備份還原測試及對帳。不可直接回切舊站。"],
  COMPLETE: [5, "移交完成", "保留控制卷與資料卷，依保存政策清理暫存並撤銷一次性配對。"],
  ABORTED: [0, "已中止", "來源保留寫入權。重新移交前須核對封鎖標記、封存本次作業並重新配對。"],
  RECOVERY_REQUIRED: [5, "等待復原", "維持停寫。保全最新資料、控制卷與鏈上進度，完成對帳後再決定復原方式。"],
};
const errors: Record<string, string> = {
  APPROVAL_REQUIRED: "已收到演練配對，請向維運人員核對公開指紋後由原站管理員核准。",
  REHEARSAL_ONLY: "這組配對只允許預檢與演練，無法停寫或切換。",
  PAIR_MISMATCH: "配對指紋或作業已變更，請重新核對。",
  HSM_REQUIRED: "硬體金鑰不可匯出。請使用已在兩端配置相同 HSM 的移交流程。",
  RECIPIENT_EXPIRED: "本次收件票證已逾期。請重新確認操作。",
  PAIR_REQUIRED: "請維運人員在來源與 production 安裝同一組限時配對。",
  PAIR_EXPIRED: "配對已過期。請先核對控制卷與寫入權，禁止手動解除封鎖。",
  WRONG_ENVIRONMENT: "此環境無法發起移交。請核對 production 專案與來源站設定。",
  WRONG_ORIGIN: "請由 https://cafeca.io 操作，並核對網站對外網址。",
  INVALID_PASSKEY: "無法驗證此 Passkey。請核對所選帳號、角色與網域。",
  PROOF_EXPIRED: "Passkey 挑戰已逾時或作業已更新，請重新檢查。",
  NODE_NOT_READY: "請確認 production 自有節點已連上同一條鏈並同步完成。",
  HISTORY_GAP: "請從創世區塊重播，核對第 235 塊起的歷史事件。",
  TARGET_NOT_EMPTY: "production 已有資料。請先備份並釐清來源，系統不會覆寫。",
  TARGET_AUDIT_CHANGED: "目標保留的匿名失敗稽核已變動，請停止並由維運人員重新核對。",
  KEY_MISMATCH: "請保管人核對長期密鑰、HSM、DropHere 與工作階段密鑰。",
  KEY_MISSING: "未能使用必要的密鑰。請保管人確認憑證與 HSM 設定。",
  SESSION_NOT_ROTATED: "請為 production 設定獨立的工作階段密鑰。",
  PREFLIGHT_CHANGED: "部署或金鑰已變更，請重新預檢與演練。",
  REHEARSAL_EXPIRED: "演練結果已超過六小時，請重新演練。",
  REASON_REQUIRED: "請填寫 1 至 200 字的原因，避免輸入憑證或密鑰。",
  JOB_CONFLICT: "控制卷與配對不一致，請維運人員核對作業識別碼。",
  STALE_REVISION: "狀態已更新。請重新整理後再操作。",
  AUDIT_MISMATCH: "稽核鏈驗證失敗。請稽核人員比對備份與鏈上摘要。",
  DEPLOYMENT_MISMATCH: "合約部署與現有資料不符。請先核對合約版本。",
  SPACE_INSUFFICIENT: "請維運人員擴充隔離卷與控制卷的可用空間。",
  PEER_UNAVAILABLE: "對端暫時無法回應，請確認 HTTPS 連線與對端版本。",
  PROTOTYPE_KYC: "含有原型核准紀錄，需先完成實名資格覆核。",
  PENDING_TRANSACTION: "尚有未確認的交易。請先對帳，避免重複上鏈。",
  PRODUCTION_GATE: "請維運人員核對正式模式、網域與 HSM 設定。",
};
export function explain(code: string) {
  if (code in errors && Object.hasOwn(errors, code)) return errors[code];
  return /^[A-Z0-9_]+$/.test(code) ? `請維運人員檢查此項目後重試（${code}）。` : code;
}

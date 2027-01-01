import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { dataRoot, requireWritable } from "./data-root";
import { currentFileDigest, reserveWrite, verifySnapshot } from "./activation/control";
import { hashOf } from "./activation/trust";
import type { PrivacySettings } from "./activation/private";
import type { WorkOrder } from "./activation/deployment";
import type { ManagedVersion } from "./activation/contracts";
import type { Decision, Proposal, Topic } from "./activation/approval";

/** Info: (20260927 - Luphia) 原型用的 JSON 檔案儲存（data/store.json）。正式環境換成資料庫。 */

export type AgentRecord = {
  owner: string;
  name: string;
  salt: string;
  operator: string;
  channel?: string;
  createdAt: number;
  log: { ts: number; text: string; tx?: string }[];
} & (
  // Info: (20261221 - Luphia) 舊版付款私鑰留在原站。隔離演練只保留原站與公開地址的參照，不能用於簽署或正式移交。
  | { operatorKey: string; operatorKeyRef?: never }
  | { operatorKey?: never; operatorKeyRef: string }
);

export type VisaAuth = {
  id: string;
  channel: string;
  owner: string;
  merchant: string;
  amount: string;
  status: "authorized" | "captured" | "released";
  captured?: string;
  txs: string[];
  ts: number;
};

export type Store = {
  webSessions?: Record<string, import("./access").WebSession>;
  privateDevices?: Record<string, import("./private-text").PrivateDevice>;
  privateRooms?: Record<string, import("./private-text").PrivateRoom>;
  documents?: Record<string, import("./documents").DocumentRecord>;
  mandates?: Record<string, import("./mandate").Mandate>;
  corporateChecks?: Record<string, import("@/lib/enterprise").CorporateCheck>;
  usedLoginProofs?: Record<string, number>;
  actionChallenges?: Record<string, import("./authorization").PendingAction>;
  accessVersions?: Record<string, number>;
  lostCredentials?: Record<string, Record<string, number>>;
  securityEvents?: Record<string, import("./access").SecurityEvent[]>;
  /** Info: (20261222 - Luphia) 加密的機構、本人及歷史代號。短效登入請求分開保存，移交時全部失效。 */
  federation?: { v: 1; sealed: string };
  federationGrants?: Record<string, string>;
  handles: Record<string, string>; // Info: (20260927 - Luphia) handle → address
  profiles: Record<string, { handle: string; iss: string; createdAt: number; changedAt?: number }>;
  /** Info: (20260929 - Luphia) 變更代稱後保留的舊代稱（舊代稱 → 原擁有者），其他人不能註冊 */
  retiredHandles?: Record<string, string>;
  /** Info: (20260929 - Luphia) 代稱變更付款（交易雜湊 → 付款紀錄） */
  handleFees?: Record<string, { owner: string; paidAt: number; used: boolean; usedFor?: string; usedAt?: number }>;
  agents: Record<string, AgentRecord>; // Info: (20260927 - Luphia) id → record
  visa: VisaAuth[];
  visaChannels: Record<string, string>; // Info: (20260927 - Luphia) owner → channel
  /** Info: (20260927 - Luphia) 模擬 KYC 單位保存的紀錄：身分證字號只存 HMAC，用於重新 KYC 恢復時比對本人 */
  kyc: Record<string, KycRecord>;
  /** Info: (20260927 - Luphia) 活體驗證挑戰（一次性） */
  kycChallenges: Record<string, { code: string; actions: string[]; exp: number; used: boolean }>;
  /** Info: (20260927 - Luphia) 實體卡訂單：以鏈上付款交易為憑 */
  cardOrders: Record<string, CardOrder>;
  /** Info: (20260927 - Luphia) 裝置配對 session：新裝置只知道自己的公鑰，既有裝置確認後把身分地址回填 */
  pairings: Record<string, Pairing>;
  /** Info: (20260927 - Luphia) 票券（活動、交通等），由票券發行方簽章，持有人以數位身分出示 */
  tickets: Record<string, Ticket>;
  /** Info: (20260929 - Luphia) 身分狀態同步進度（處理到哪個區塊的 RecoveryExecuted） */
  /** Info: (20260929 - Luphia) 法人帳戶（規格 §16.4）：法人地址（小寫）→ 驗證紀錄；一個統編只能綁一個法人帳戶 */
  entities?: Record<string, EntityRecord>;
  /** Info: (20260929 - Luphia) 工商憑證綁定挑戰（一次性，10 分鐘） */
  moeacaChallenges?: Record<string, { entity: string; account: string; tbs: string; exp: number; used: boolean }>;
  /** Info: (20261224 - Luphia) 切換 DropHere 前的訊息及附件索引，僅供原樣保存。 */
  messages?: {
    id: string;
    from: string;
    to: string;
    fromDevice?: string;
    kind: "text" | "pay.request" | "pay.receipt" | "pay.transfer" | "file" | "location" | "agent.intent" | "system";
    envelopes?: Record<string, { iv: string; ct: string }>;
    body?: unknown;
    ts: number;
  }[];
  chatBlobs?: Record<string, { from: string; to: string; size: number; createdAt: number }>;
  /** Info: (20261208 - Luphia) DropHere 存取金鑰（聊天、通話、檔案）：地址 → 金鑰 ID 與以 AES-256-GCM 加密的 Secret */
  dropHere?: Record<string, { keyId: string; secret: string; linkedAt: number }>;
  /** Info: (20261208 - Luphia) 聊天室（DropHere CAFECA Room，兩人一間）：房號 → 成員、建立者（房主）、最後活動時間 */
  dropHereRooms?: Record<
    string,
    {
      members: string[];
      owner: string;
      createdAt: number;
      lastAt?: number;
      /** Info: (20261211 - Luphia) 從這些成員的清單隱藏（要求刪除、但房主的 DropHere 授權暫時無法使用） */
      hiddenFor?: string[];
      /** Info: (20261211 - Luphia) 等待房主的 DropHere 授權恢復後刪除 */
      pendingDelete?: { by: string; at: number };
    }
  >;
  /** Info: (20261214 - Luphia) deployment：同步進度所屬的部署（deploymentTag）；與目前部署不同時從 startBlock 重新掃描 */
  identitySync?: { lastBlock: number; deployment?: string; log: { account: string; block: number; action: "reattest" | "suspend" | "skip"; tx?: string; at: number }[] };
  /** Info: (20260929 - Luphia) 依賴方（資料調閱 API 的使用者，規格 §16.6 P2）：id → 登記資料；API 金鑰只存 SHA-256 */
  relyingParties?: Record<string, RelyingParty>;
  /** Info: (20260929 - Luphia) 資料調閱申請 */
  disclosures?: Record<string, Disclosure>;
  /** Info: (20261004 - Luphia) 條款同意紀錄（P3-B2）：帳戶（小寫）→ 每次同意的版本、內容雜湊、時間與 Passkey 簽章 */
  termsConsents?: Record<string, { version: string; hash: string; at: number; signature: string }[]>;
  /** Info: (20261211 - Luphia) 已寄過哪些新版條款的生效前公告（帳戶 → 版本） */
  termsNotices?: Record<string, string[]>;
  /** Info: (20260930 - Luphia) 稽核紀錄上鏈紀錄（P3-A6） */
  auditAnchors?: { count: number; head: string; tx: string; block: number; at: number }[];
  /**
   * Info: (20261207 - Luphia)
   * 裝置金鑰目錄（鏈下）：帳戶（小寫）→ keyId（小寫）→ 公鑰。
   * 從 KeyringValidator 同步而來，登入與 Passkey 簽章驗證只讀這裡，不需要區塊鏈（server/passkey-auth）。
   */
  keyDirectory?: Record<string, Record<string, DirectoryKey>>;
  /**
   * Info: (20261207 - Luphia)
   * 身分（與鏈無關；docs/identity-continuity-plan.md 第 1 階段）：identityId（小寫）→ 身分。
   * identityId 由根金鑰推導：CREATE2(錢包工廠, keccak256(qx, qy), 帳戶實作)，工廠與實作以確定性部署（新身分）
   * 或舊部署重建（Boltchain 時期身分）在每條鏈地址相同，所以 identityId 同時也是每條鏈上的錢包地址。
   */
  identities?: Record<string, IdentityRecord>;
  /** Info: (20261207 - Luphia) 身分的裝置金鑰（資料庫為準；鏈上 Keyring 是錢包的鏡像）：identityId → keyId → 金鑰 */
  identityKeys?: Record<string, Record<string, IdentityKey>>;
  /** Info: (20261207 - Luphia) 已使用的裝置變更同意（雜湊 → 到期時間），防止重放 */
  usedKeyChanges?: Record<string, number>;
  /** Info: (20261214 - Luphia) 舊版：keyDirectory 對應的 KeyringValidator（小寫）。已由 keyDirectoryDeployment 取代，只為相容保留 */
  keyDirectoryKeyring?: string;
  /**
   * Info: (20261214 - Luphia)
   * keyDirectory 對應的部署（deploymentTag：chainId、startBlock、創世區塊、KeyringValidator）。
   * 與目前部署不同時整份目錄與同步進度視為過期：鏈重置後 chainId 與 CREATE3 地址都不變，只看 keyring 地址會沿用舊鏈的目錄。
   */
  keyDirectoryDeployment?: string;
  /** Info: (20261207 - Luphia) 金鑰目錄同步進度（處理到哪個區塊的 KeyAdded／KeyRemoved／KeysWiped／RecoveryExecuted） */
  keyDirectorySync?: { lastBlock: number; at: number };
  /** Info: (20261207 - Luphia) 上鏈排隊（server/anchor/outbox.ts）：鏈不可用時保留，恢復後依序送出 */
  anchorOutbox?: AnchorJob[];
  /** Info: (20261207 - Luphia) 已上鏈紀錄：同一筆可有多條鏈（換鏈時重新上傳） */
  anchorRecords?: AnchorRecord[];
  /** Info: (20261214 - Luphia) 新的 CafecaAnchor 從既有歷史接續的紀錄（鏈重置或換鏈後；server/anchor/checkpoint.ts） */
  anchorCheckpoints?: AnchorCheckpoint[];
  /** Info: (20261214 - Luphia) 鏈重置後重新簽發身分證明的紀錄（server/chain-reset.ts）：deploymentTag → 已處理的帳戶 */
  reattestRuns?: Record<string, { at: number; done: Record<string, { tx?: string; error?: string; at: number }> }>;
  /** Info: (20261208 - Luphia) 最後使用時間（帳號生命週期，server/accounts.ts）：帳戶（小寫）→ 毫秒 */
  accountActivity?: Record<string, number>;
  /** Info: (20261208 - Luphia) 久未使用帳號的刪除流程：帳戶（小寫）→ 目前狀態 */
  accountDeletions?: Record<string, AccountDeletion>;
  /** Info: (20261208 - Luphia) 聯絡 Email（已驗證）：帳戶（小寫）→ Email；用於重要通知 */
  emails?: Record<string, { email: string; verifiedAt: number }>;
  /** Info: (20261208 - Luphia) Email 驗證碼（只存雜湊，10 分鐘有效） */
  emailCodes?: Record<string, { email: string; hash: string; exp: number; tries: number; sentAt: number[] }>;
  /** Info: (20261208 - Luphia) 平台保留的代稱（管理者保留、或被管理者變更／移除的舊代稱）：代稱 → 保留者、時間、原因 */
  reservedHandles?: Record<string, { by: string; at: number; reason: string }>;
  /** Info: (20261208 - Luphia) 刪除流程的操作紀錄（預定、取消、刪除） */
  accountDeletionLog?: Record<string, { account: string; action: string; by: string; at: number; note?: string }>;
  /** Info: (20260929 - Luphia) 管理後台人員（P3-A3）：每人一個帳號、以 Passkey 登入 */
  staff?: Record<string, Staff>;
  activation?: {
    claimed: { serial: string; operation: string; staff: string; at: number };
    pending?: Partial<Record<Topic, Proposal>>;
    privacy?: PrivacySettings;
    order?: WorkOrder;
    pilotPlans?: string;
    pilotCohort?: string;
    pilotClients?: string;
    contracts?: { current: ManagedVersion; previous: ManagedVersion[] };
    owner?: { decision: Decision; factory: string; code: `0x${string}` };
    directory?: { decision: Decision; keys: string; installed?: number; operation?: string; supply?: "sealed-v1" };
    recovery?: { serial: string; target: string; active: boolean };
    audit?: { operation: string; staff: string; action: string; at: number }[];
  };
  /** Info: (20260929 - Luphia) 人員邀請碼（只存 SHA-256；72 小時、一次性） */
  staffInvites?: Record<string, { name: string; roles: StaffRole[]; staffId?: string; by: string; exp: number; used: boolean;
    origin?: string; issuerVersion?: number; recovery?: string }>;
  /** Info: (20261209 - Luphia) AI Agent（MCP，server/agents.ts）：Agent id → 登記資料；只能由已驗證的公司帳戶登記 */
  aiAgents?: Record<string, AiAgent>;
  /** Info: (20261209 - Luphia) 用戶主動連結 Agent 的授權：`${agentId}:${帳戶小寫}` → 授權 */
  aiAgentConnections?: Record<string, AiAgentConnection>;
  /** Info: (20261209 - Luphia) Agent 送給用戶的通知（收件匣） */
  aiAgentNotices?: Record<string, AiAgentNotice>;
  /** Info: (20261211 - Luphia) 智能代理與用戶的對話（第二期「對話」權限） */
  aiAgentMessages?: Record<string, AiAgentMessage>;
  /** Info: (20261211 - Luphia) 每個智能代理的對話序號（list_messages 的游標） */
  aiAgentMsgSeq?: Record<string, number>;
  /** Info: (20261211 - Luphia) 聊天邀請（服務條款 2027-01 第五條第 4 項）：其他用戶或智能代理要和你聊天、通話前的邀請 */
  chatInvites?: Record<string, ChatInvite>;
  /** Info: (20261211 - Luphia) 可以互傳訊息與通話的用戶（鍵為兩個地址排序後以 | 相接）；既有聊天室的雙方也視為聯絡人 */
  chatContacts?: Record<string, { a: string; b: string; createdAt: number; source: "invite" | "room" }>;
  /** Info: (20261211 - Luphia) 封鎖名單：blocker → 被封鎖的地址 → 封鎖時間 */
  chatBlocks?: Record<string, Record<string, number>>;
  /** Info: (20261210 - Luphia) CAFECA 的系統通知（小鈴鐺）：帳號、代稱、實名驗證等由 CAFECA 發出的通知 */
  systemNotices?: Record<string, SystemNotice>;
  /** Info: (20261209 - Luphia) OAuth 授權碼與 refresh token（只存 SHA-256） */
  aiAgentGrants?: Record<string, AiAgentGrant>;
  /** Info: (20261209 - Luphia) 用戶檢舉 Agent */
  aiAgentReports?: { agentId: string; account: string; reason: string; at: number }[];
  /** Info: (20261210 - Luphia) Borg drone 的主人合約（ADR-15，server/borg）：帳戶（小寫）→ 主人合約 */
  borgOwners?: Record<string, BorgOwner>;
  /** Info: (20261210 - Luphia) CAFECA 簽發過主人身分憑證的 drone：drone 地址（小寫）→ 紀錄 */
  borgDrones?: Record<string, BorgDrone>;
  /** Info: (20261210 - Luphia) 代送紀錄（每位會員每日上限） */
  borgRelays?: { account: string; kind: "deploy" | "execute"; tx: string; at: number; operation?: import("./borg/executions").RelayOperation }[];
  /** Info: (20261211 - Luphia) 新的 drone 經 CAFECA 加入主人的配對請求（Borg 配對規格第 2 版） */
  borgPairs?: Record<string, BorgPair>;
  /** Info: (20261211 - Luphia) 主人拒絕後的冷卻：`${drone}|${account}` → 到期時間（7 天內不再通知） */
  borgPairCooldown?: Record<string, number>;
  /** Info: (20261210 - Luphia) Borg 的後台設定（非機密值與金鑰的保存位置；server/borg/config.ts、keys.ts） */
  borgSettings?: BorgSettings;
  borgOperations?: import("./borg/operations-state").BorgOperations;
  /** Info: (20261210 - Luphia) 全站顯示設定（後台 → 網站設定） */
  siteSettings?: { testnet?: boolean; updatedAt?: number; updatedBy?: string };
  /** Info: (20261210 - Luphia) 主人與 drone 的對話（存在 CAFECA）：id → 訊息 */
  borgMessages?: Record<string, BorgMessage>;
};

export type BorgKeyRef =
  | { source: "hsm"; label: string; address?: string; createdAt: number; createdBy: string }
  | { source: "sealed"; sealed: string; address?: string; createdAt: number; createdBy: string };

export type BorgSettings = {
  enabled?: boolean;
  rpcUrl?: string;
  chainId?: number;
  protocol?: string;
  ownerFactory?: string;
  relayPerDay?: number;
  credentialsPerDay?: number;
  /** Info: (20261210 - Luphia) 後台產生的金鑰：HSM 標籤，或（開發與測試網）以 AES-256-GCM 封存 */
  keys?: Partial<Record<"secret" | "issuer" | "relayer", BorgKeyRef>>;
  // Info: (20261221 - Luphia) 隔離演練專用的原站與公開地址參照。與簽署程式使用的 keys 分開，不能用於正式移交。
  sourceKeyRefs?: { secret: string; issuer: string; relayer: string };
  updatedAt?: number;
  updatedBy?: string;
};

export type BorgMessage = {
  id: string;
  drone: string;
  account: string;
  /** Info: (20261210 - Luphia) 同一個 drone 的對話內遞增 */
  seq: number;
  /** Info: (20261210 - Luphia) owner＝會員送出；drone＝drone 的回覆；system＝CAFECA 的狀態訊息 */
  from: "owner" | "drone" | "system";
  text: string;
  /** Info: (20261210 - Luphia) drone 回覆的是哪一則 */
  replyTo?: string;
  at: number;
  /** Info: (20261210 - Luphia) drone 已取走（owner 的訊息） */
  deliveredAt?: number;
  readAt?: number;
  /** Info: (20261210 - Luphia) 需要主人處理的警戒（生存紅色、需要確認、停止對話），在聊天的對話中醒目顯示 */
  alert?: boolean;
};

export type BorgOwner = {
  account: string;
  /** Info: (20261210 - Luphia) 主人合約地址（CREATE2 預先算出，部署前就確定） */
  owner: string;
  /** Info: (20261210 - Luphia) CREATE2 salt（由伺服器金鑰從 identityId 推導） */
  salt: string;
  /** Info: (20261210 - Luphia) 主人合約的根 Passkey */
  keyId: string;
  qx: string;
  qy: string;
  rpIdHash: string;
  factory: string;
  chainId: number;
  createdAt: number;
  deployedAt?: number;
  deployTx?: string;
};

export type BorgPair = {
  id: string;
  drone: string;
  /** Info: (20261211 - Luphia) A：drone 輸入主人地址；B：QR code */
  mode: "A" | "B";
  /** Info: (20261211 - Luphia) 方式 A 的主人合約地址 */
  owner?: string;
  /** Info: (20261211 - Luphia) 方式 B：keccak256(code) */
  codeHash?: string;
  codeTries?: number;
  /** Info: (20261211 - Luphia) 由 drone 提供的名稱（不可信，只供顯示） */
  label: string;
  chainId: number;
  ip: string;
  /** Info: (20261211 - Luphia) 方式 A：主人合約對應的會員；方式 B：送出 code 的會員（之後只有他能處理） */
  account?: string;
  /** Info: (20261211 - Luphia) 主人拒絕後 7 天內的請求：照常回傳，但不通知、不列入主人的待處理清單 */
  silent?: boolean;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "declined" | "expired" | "cancelled";
  endedAt?: number;
  result?: { owner: string; nullifier: string; credential: string; chainId: number; expiresBlock: number | null };
};

export type BorgDrone = {
  drone: string;
  account: string;
  owner: string;
  nullifier: string;
  credentialHash?: string;
  expiresBlock?: number;
  registrationTx?: string;
  messagingPaused?: boolean;
  issuedAt: number;
  /** Info: (20261210 - Luphia) drone 第一次以 drone.key 來取訊息（鏈上主人＝主人合約）的時間 */
  registeredAt?: number;
  /** Info: (20261210 - Luphia) issued＝已簽發憑證、drone 尚未來過；active＝drone 已上線；unlinked＝停止對話 */
  status: "issued" | "active" | "unlinked";
  statusReason?: string;
  /** Info: (20261210 - Luphia) 最近一次來取訊息 */
  lastSeenAt?: number;
  /** Info: (20261210 - Luphia) 最近一次比對鏈上主人 */
  lastCheckAt?: number;
  /** Info: (20261210 - Luphia) 下一則訊息的序號（drone 以 since 取得新訊息） */
  nextSeq?: number;
};

/** Info: (20261209 - Luphia) 用戶可授權給 Agent 的權限；第一期只開放 notify */
export type AgentScope = "notify" | "chat" | "info" | "sign";

export type AiAgent = {
  id: string;
  needsRotation?: boolean;
  tokenVersion?: string;
  /** Info: (20261209 - Luphia) 負責的公司帳戶（法人地址，小寫） */
  entity: string;
  name: string;
  purpose: string;
  homepage?: string;
  /** Info: (20261209 - Luphia) 申請的權限（用戶在授權畫面逐項勾選） */
  scopes: AgentScope[];
  /** Info: (20261209 - Luphia) OAuth 授權碼流程允許的 redirect_uri */
  redirectUris: string[];
  /** Info: (20261209 - Luphia) client secret 的 SHA-256 */
  secretHash: string;
  secretRotatedAt: number;
  /** Info: (20261209 - Luphia) active；disabled＝公司停用；suspended＝平台暫停（檢舉或管理者）；revoked＝已刪除 */
  status: "active" | "disabled" | "suspended" | "revoked";
  statusReason?: string;
  statusAt?: number;
  /** Info: (20261209 - Luphia) 每日總量上限的調整（管理者核准） */
  quota?: { notifyPerDay?: number };
  createdAt: number;
  createdBy: string;
  updatedAt?: number;
};

export type AiAgentConnection = {
  consentId?: string;
  chatGrant?: string;
  agentId: string;
  account: string;
  /** Info: (20261209 - Luphia) 用戶在這個 Agent 的專屬代號（不同 Agent 不同） */
  sub: string;
  scopes: AgentScope[];
  /** Info: (20261209 - Luphia) 同意提供代稱給 Agent */
  shareHandle: boolean;
  /** Info: (20261209 - Luphia) 重要通知也寄到聯絡 Email（Email 本身不提供給 Agent） */
  emailImportant: boolean;
  /** Info: (20261209 - Luphia) Agent 連結頁帶的自訂參數（Agent 用來對應自己的用戶） */
  ref?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  revokedAt?: number;
  /** Info: (20261209 - Luphia) 用戶封鎖：不能再收到這個 Agent 的任何東西，也不能再連結，直到解除 */
  blockedAt?: number;
  lastActionAt?: number;
};

export type AiAgentMessage = {
  chatGrant?: string;
  id: string;
  agentId: string;
  account: string;
  /** Info: (20261211 - Luphia) agent：智能代理傳給用戶；user：用戶傳給智能代理 */
  from: "agent" | "user";
  text: string;
  /** Info: (20261211 - Luphia) 這個智能代理的對話序號（遞增） */
  seq: number;
  createdAt: number;
  /** Info: (20261211 - Luphia) 用戶已讀（智能代理傳來的） */
  readAt?: number;
  /** Info: (20261211 - Luphia) 智能代理已取走（用戶傳去的） */
  deliveredAt?: number;
};

export type AiAgentNotice = {
  id: string;
  agentId: string;
  account: string;
  title: string;
  body: string;
  url?: string;
  importance: "normal" | "important";
  createdAt: number;
  readAt?: number;
  email?: { sent: boolean; reason?: string };
};

export type AiAgentGrant = {
  kind: "code" | "refresh";
  agentId: string;
  /** Info: (20261209 - Luphia) 授權的公司管理者 */
  by: string;
  scope: string;
  resource: string;
  exp: number;
  used?: boolean;
  redirectUri?: string;
  codeChallenge?: string;
  createdAt: number;
};

export type AccountDeletion = {
  status: "scheduled" | "cancelled" | "deleted";
  closingAt?: number;
  scheduledAt: number;
  scheduledBy: string;
  /** Info: (20261208 - Luphia) 寬限期結束時間；之前使用者再次使用即自動取消 */
  dueAt: number;
  reason: string;
  /** Info: (20261208 - Luphia) 預定刪除時的最後使用時間 */
  lastActiveAt: number;
  cancelledAt?: number;
  cancelledBy?: string;
  deletedAt?: number;
  deletedBy?: string;
  removed?: Record<string, number>;
  /** Info: (20261208 - Luphia) 預定刪除時的 Email 通知結果（沒有登記 Email 時 sent＝false、reason＝no-email） */
  notice?: { sent: boolean; reason?: string; at: number };
};

export type IdentityRecord = {
  id: string;
  rootKeyId: string;
  /** Info: (20261231 - Luphia) 訪客試辦只可登入及查看自己的身分。換版或關閉註冊不會讓它變成一般會員。 */
  registration?: "public-pilot";
  /**
   * Info: (20261211 - Luphia)
   * 推導 identityId 用的工廠類型：v2＝確定性部署的工廠；legacy＝Boltchain 時期的舊工廠（在本鏈重建）；
   *  v3＝ERC-7739 世代的工廠（factory3，直接使用 keyring2）
   */
  factoryKind: "v2" | "legacy" | "v3";
  /** Info: (20261211 - Luphia) 第一代身分已安裝 keyring2（ERC-7739 遷移）的時間；之後只接受 keyring2 格式的簽章 */
  keyring2At?: number;
  createdAt: number;
  /** Info: (20261207 - Luphia) 建立方式：register＝以 Passkey 簽章在資料庫建立；chain＝由鏈上事件同步而來 */
  source: "register" | "chain";
  /** Info: (20261208 - Luphia) 帳號已刪除（久未使用）：不能再登入；依法需保存的紀錄另行保留 */
  closedAt?: number;
  closedBy?: string;
  closedReason?: string;
};

export type ChatInvite = {
  id: string;
  /** Info: (20261211 - Luphia) user：一般用戶；agent：已連結的智能代理（from 為 agentId） */
  kind: "user" | "agent";
  from: string;
  to: string;
  /** Info: (20261211 - Luphia) 介紹（一般用戶最多 100 字）或智能代理的邀請理由 */
  note?: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "accepted" | "declined" | "cancelled" | "expired";
  respondedAt?: number;
  /** Info: (20261211 - Luphia) 受邀者封鎖了邀請者：不顯示給受邀者，邀請者那邊仍顯示等待中（不透露封鎖） */
  muted?: boolean;
};

export type SystemNotice = {
  id: string;
  account: string;
  title: string;
  body: string;
  /** Info: (20261210 - Luphia) App 內的連結（相對路徑） */
  url?: string;
  importance: "normal" | "important";
  createdAt: number;
  readAt?: number;
};

export type IdentityKey = {
  signCount?: number;
  qx: string;
  qy: string;
  rpIdHash: string;
  keyClass: number;
  credentialId?: string;
  label?: string;
  addedAt: number;
  source: "register" | "chain" | "device";
  /** Info: (20261207 - Luphia) 由哪一把金鑰同意加入（裝置變更時） */
  addedBy?: string;
  revokedAt?: number;
  /** Info: (20261207 - Luphia) 移除來源：chain＝鏈上已移除；user＝使用者在資料庫移除（鏈上同步前也立即生效） */
  revokedBy?: "chain" | "user";
};

export type DirectoryKey = { qx: string; qy: string; rpIdHash: string; keyClass: number; addedAt: number; syncedAt: number };

/** Info: (20261207 - Luphia) 上鏈工作：seqType 為序列種類（audit、asset、evidence…），seqId 在同一序列內遞增 */
export type AnchorJob = {
  id: string;
  seqType: string;
  seqId: number;
  root: string;
  meta: string;
  /** Info: (20261207 - Luphia) 鏈下先算好的 header 鏈（與鏈無關，見 server/anchor/header.ts） */
  prevHeaderHash: string;
  headerHash: string;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  /** Info: (20261214 - Luphia) 最後一次失敗時的部署（deploymentTag）；部署更新後不必等退避時間 */
  failedDeployment?: string;
  /** Info: (20261207 - Luphia) 已送出、等待確認的交易 */
  pendingTx?: { chainId: number; hash: string; sentAt: number };
};

export type AnchorRecord = {
  seqType: string;
  seqId: number;
  root: string;
  meta?: string;
  headerHash: string;
  chainId: number;
  /** Info: (20261214 - Luphia) 上鏈的 CafecaAnchor 地址（舊紀錄沒有；鏈重置後同 chainId 同地址，以 deployment 區分） */
  contract?: string;
  /** Info: (20261214 - Luphia) 上鏈時的部署（deploymentTag）；舊紀錄沒有 */
  deployment?: string;
  txHash: string;
  block: number;
  anchoredAt: number;
};

export type AnchorCheckpoint = {
  seqType: string;
  /** Info: (20261214 - Luphia) 接續點：舊歷史最後一筆（第 seqId 筆）的 headerHash */
  seqId: number;
  headerHash: string;
  /** Info: (20261214 - Luphia) 舊歷史第 1～seqId 筆 headerHash 的 Merkle root */
  historyRoot: string;
  chainId: number;
  contract: string;
  deployment: string;
  txHash: string;
  at: number;
};

export type StaffRole = "admin" | "kyc" | "disclosure" | "limits" | "audit";

export type Staff = {
  id: string;
  name: string;
  roles: StaffRole[];
  passkeys: { credentialId: string; qx: string; qy: string; label: string; addedAt: number; lastUsedAt?: number;
    publicKey?: string; handle?: string; counter?: number; verifiedAt?: number }[];
  sessionVersion?: number;
  active: boolean;
  createdAt: number;
  createdBy: string;
  lastLoginAt?: number;
};

export type RelyingParty = {
  id: string;
  name: string;
  ubn?: string;
  /** Info: (20260929 - Luphia) 與 Sign in with CAFECA 的 domain 相同（origin） */
  domains: string[];
  contact: string;
  keyHash: string;
  /** Info: (20260929 - Luphia) 資料包加密用 P-256 公鑰 */
  encJwk: { kty: string; crv: string; x: string; y: string };
  createdAt: number;
  createdBy: string;
  active: boolean;
  /** Info: (20260930 - Luphia) 資料處理約定（DPA）：未簽署不能使用 API（P3-B3） */
  dpa?: { version: string; signedAt: string; recordedBy: string; recordedAt: number };
};

export type Disclosure = {
  id: string;
  rp: string;
  account: string;
  fields: ("legal_name" | "birthday" | "sex" | "doc_type" | "nationality" | "issue_date" | "kyc_history" | "doc_images" | "entity")[];
  legalBasis: { type: "court" | "prosecutor" | "police" | "aml" | "consent"; ref: string; text: string };
  caseRef?: string;
  reason: string;
  relationship: { type: "signin" | "pairwise" | "none" | "receipt"; detail: string; receiptHash?: string };
  /** Info: (20260929 - Luphia) 司法機關要求暫緩通知當事人，到這個時間前使用者看不到 */
  noticeDeferredUntil?: number;
  status: "consent" | "review" | "approved1" | "released" | "rejected";
  consent?: { status: "pending" | "granted" | "denied" | "expired"; at?: number; signature?: string; expiresAt?: number };
  /** Info: (20260930 - Luphia) 應回應期限（司法機關文書所載，或依政策的工作天數；同意類在當事人同意後起算） */
  dueAt?: number;
  /** Info: (20260930 - Luphia) 依賴方提出的回應期限（文書所載） */
  respondBy?: number;
  /** Info: (20260929 - Luphia) [0] 第一位核准，[1] 第二位放行（不同人） */
  approvals: { who: string; at: number; fields: Disclosure["fields"]; note?: string }[];
  rejection?: { by: string; at: number; reason: string };
  release?: { at: number; by: string; expiresAt: number; fetched: number[] };
  createdAt: number;
};

export type GcisCompany = {
  ubn: string;
  name: string;
  status: string;
  responsible: string;
  changeDate: string;
  setupDate: string;
  location: string;
  capital: number;
  fetchedAt: number;
};

export type ReviewProof = {
  check: import("@/lib/enterprise").CorporateCheck;
  credential: import("./passkey-auth/device-login").DeviceAssertion;
  qx: string;
  qy: string;
};

export type EntityRecord = {
  entity: string;
  /** Info: (20260929 - Luphia) 建立者（第一位 ADMIN） */
  creator: string;
  displayName?: string;
  createdAt: number;
  previousApplications?: NonNullable<EntityRecord["application"]>[];
  /** Info: (20260929 - Luphia) 最近一次驗證申請 */
  application?: {
    id: string;
    ubn: string;
    applicant: string;
    applicantName: string | null;
    at: number;
    path: "representative" | "agent" | "moeaca";
    /** Info: (20260929 - Luphia) 工商憑證綁定（P1.5）：驗證過的憑證摘要 */
    moeaca?: { ubn: string; companyName: string; cardRank: string; serial: string; notAfter: string; fingerprint256: string; testPki: boolean };
    status: "pending" | "review" | "approved" | "rejected";
    gcis: GcisCompany | null;
    checks: Record<string, { ok: boolean; detail: string }>;
    letter?: string;
    evidenceHash?: string;
    authority?: { reference: string; expiresAt: number; documentLimit: number; manageAgents: boolean; reviewer: string; digest: string; leader: string;
      approval?: ReviewProof;
      revocation?: { at: number; cause: "loss" } | { at: number; cause: "review"; reviewer: string; note: string; proof: ReviewProof };
    };
    review?: { by: string; at: number; decision: "approved" | "rejected"; note?: string };
  /** Info: (20261020 - Luphia) 核准後由複核人員更正欄位的紀錄（只記欄位名稱，不記內容） */
  corrections?: { by: string; at: number; fields: string[]; note: string }[];
    result?: { txHash?: string; error?: string };
  };
  /** Info: (20260929 - Luphia) 已通過的綁定（統編與登記資料快照）；每日監控以這份快照比對 */
  verified?: { ubn: string; name: string; responsible: string; changeDate: string; approvedAt: number; txHash?: string };
  monitor?: { lastCheck: number; status: "ok" | "suspended" | "revoked" | "error"; detail?: string; tx?: string };
};

export type Ticket = {
  owner: string;
  kind: "event" | "transit" | "coupon";
  title: string;
  subtitle: string;
  venue: string;
  startsAt: number;
  seat?: string;
  issuer: string;
  issuedAt: number;
};

export type Pairing = {
  qx: string; qy: string; rpIdHash: string; name: string; exp: number; createdAt: number; address?: string;
  credentialId?: string; origin?: string; pollHash?: string; verifiedAt?: number;
};

export type KycRecord = {
  /** Info: (20260930 - Luphia) 切換正式簽章者時標記：原型期的驗證不再有效，需要重新驗證（P3-A5） */
  reverify?: { at: number; reason: string };
  level: number;
  ts: number;
  idHash?: string;
  /** Info: (20260927 - Luphia) KYC 案件（證件僅保存浮水印版；原始影像從未離開使用者裝置） */
  cases?: KycCase[];
};

export type KycCase = {
  id: string;
  purpose: "onboard" | "recover";
  createdAt: number;
  challenge: string;
  files: { front: string; back: string; face: string };
  hashes: { front: string; back: string; face: string };
  actions: { action: string; startedAt: number; completedAt: number; peak: number }[];
  docFeatures: unknown;
  /** Info: (20260927 - Luphia) 後台處理結果（團隊自建：OCR、活體重檢、人臉比對、翻拍偵測） */
  status: "pending" | "processing" | "approved" | "review" | "rejected";
  checks: Record<string, { ok: boolean; detail: string }>;
  /** Info: (20260929 - Luphia) 擷取出的欄位（不保存統一編號原文與住址，只保存統一編號 HMAC） */
  fields?: { name?: string; birthday?: string; sex?: string; docType?: string; issueDate?: string; nationality?: string; idNumberHash?: string } | null;
  /** Info: (20260929 - Luphia) 身分帳戶（新案件才有；舊案件以所在的 kyc[account] 為準） */
  account?: string;
  /** Info: (20260929 - Luphia) 各模組分數（決策紀錄，供稽核） */
  scores?: Record<string, number | string | boolean | null>;
  decidedBy?: "auto" | "reviewer" | "prototype";
  review?: { by: string; at: number; decision: "approved" | "rejected"; note?: string };
  /** Info: (20261020 - Luphia) 核准後由複核人員更正欄位的紀錄（只記欄位名稱，不記內容） */
  corrections?: { by: string; at: number; fields: string[]; note: string }[];
  /** Info: (20260929 - Luphia) 恢復案件：新裝置金鑰，核准後由平台備援金鑰發起 initiateRecovery */
  recovery?: { qx: string; qy: string; rpIdHash: string };
  /** Info: (20260929 - Luphia) 核准後的鏈上結果 */
  result?: { txHash?: string; recoveryTx?: string; readyAt?: number; error?: string };
  processedAt?: number;
  /** Info: (20260930 - Luphia) 保存期限到期、證件影像與臉部影片已清除的時間（P3-B5） */
  purgedAt?: number;
  /** Info: (20260929 - Luphia) 背景驗證嘗試次數（伺服器中途重啟時避免同一案件反覆讓程序當掉） */
  attempts?: number;
};

export type CardOrder = { owner: string; txHash: string; amount: string; paidAt: number; used: boolean; replaces?: string; issuedFor?: string };

const storeFile = () => path.join(dataRoot(), "store.json");
const EMPTY: Store = { handles: {}, profiles: {}, agents: {}, visa: [], visaChannels: {}, kyc: {}, kycChallenges: {}, cardOrders: {}, pairings: {}, tickets: {} };

export const emptyStore = () => structuredClone(EMPTY);

// Info: (20261222 - Luphia) 同一程序的不同 Next.js 路由可能分開載入模組，須共用寫入序列以避免重複兌換授權碼。
const writer = globalThis as typeof globalThis & { __cafecaStoreWrite?: Promise<unknown> };

async function load(): Promise<Store> {
  try {
    const raw = JSON.parse(await fs.readFile(storeFile(), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        ("staff" in raw && (!raw.staff || typeof raw.staff !== "object" || Array.isArray(raw.staff)))) throw new Error();
    return { ...structuredClone(EMPTY), ...raw };
  } catch (e) {
    // Info: (20261220 - Luphia) 只有首次啟動沒有檔案時才使用空資料。讀取失敗不得重開管理員註冊或覆寫資料。
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw new Error("無法讀取網站資料，請檢查資料卷或還原備份");
  }
}

export async function read(): Promise<Store> {
  await writer.__cafecaStoreWrite;
  return committed();
}

// Info: (20261225 - Luphia) 只讀最後完整提交版。簽署前可能已持有更新鎖，禁止遞迴等待自己。
export async function committed(): Promise<Store> {
  const s = await load();
  verifySnapshot(s);
  return s;
}

export function update<T>(fn: (s: Store) => T | Promise<T>): Promise<T> {
  const run = async () => {
    requireWritable();
    const FILE = storeFile();
    const original = process.env.CAFECA_STATION ? currentFileDigest() : undefined;
    const s = await load();
    verifySnapshot(s);
    const before = s.activation || process.env.CAFECA_STATION ? hashOf(s) : "";
    const out = await fn(s);
    requireWritable();
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    const raw = JSON.stringify(s, null, 2);
    await fs.writeFile(FILE + ".tmp", raw, { mode: 0o600, flush: true, flag: process.env.CAFECA_STATION ? "wx" : "w" });
    const finish = reserveWrite(s, raw, before, original);
    await fs.rename(FILE + ".tmp", FILE);
    finish?.();
    return out;
  };
  const next = (writer.__cafecaStoreWrite ?? Promise.resolve()).then(run);
  writer.__cafecaStoreWrite = next.then(() => undefined, () => undefined);
  return next;
}

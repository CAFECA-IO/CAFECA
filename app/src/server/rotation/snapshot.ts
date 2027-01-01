import "server-only";
import type { Store } from "../store";
import { check } from "./check";

// Info: (20261224 - Luphia) 新欄位須顯式決定換鑰時的保留或失效策略。遇到其他版本的資料立即停止。
const fields = {
  federation: "map",
  federationGrants: "expire",
  handles: "map",
  profiles: "map",
  retiredHandles: "map",
  handleFees: "map",
  agents: "map",
  visa: "list",
  visaChannels: "map",
  kyc: "map",
  kycChallenges: "expire",
  cardOrders: "map",
  pairings: "expire",
  tickets: "map",
  entities: "map",
  moeacaChallenges: "expire",
  messages: "list",
  chatBlobs: "map",
  dropHere: "map",
  dropHereRooms: "map",
  identitySync: "map",
  relyingParties: "map",
  disclosures: "map",
  termsConsents: "map",
  termsNotices: "map",
  auditAnchors: "list",
  keyDirectory: "map",
  identities: "map",
  identityKeys: "map",
  usedKeyChanges: "map",
  privateDevices: "map",
  privateRooms: "map",
  documents: "map",
  mandates: "map",
  corporateChecks: "expire",
  webSessions: "expire",
  usedLoginProofs: "map",
  actionChallenges: "expire",
  accessVersions: "map",
  lostCredentials: "map",
  securityEvents: "map",
  keyDirectoryKeyring: "text",
  keyDirectoryDeployment: "text",
  keyDirectorySync: "map",
  anchorOutbox: "list",
  anchorRecords: "list",
  anchorCheckpoints: "list",
  reattestRuns: "map",
  accountActivity: "map",
  accountDeletions: "map",
  emails: "map",
  emailCodes: "expire",
  reservedHandles: "map",
  accountDeletionLog: "map",
  staff: "map",
  activation: "map",
  staffInvites: "expire",
  aiAgents: "map",
  aiAgentConnections: "map",
  aiAgentNotices: "map",
  aiAgentMessages: "map",
  aiAgentMsgSeq: "map",
  chatInvites: "map",
  chatContacts: "map",
  chatBlocks: "map",
  systemNotices: "map",
  aiAgentGrants: "expire",
  aiAgentReports: "list",
  borgOwners: "map",
  borgDrones: "map",
  borgRelays: "list",
  borgPairs: "map",
  borgPairCooldown: "map",
  borgSettings: "map",
  borgOperations: "map",
  siteSettings: "map",
  borgMessages: "map",
} as const satisfies Record<keyof Store, "text" | "map" | "list" | "expire">;
type Key = keyof Store;
const count = (v: object | undefined) => Object.keys(v ?? {}).length;
const isMap = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);

export function validateStore(raw: unknown): asserts raw is Store {
  check(isMap(raw), "STORE_INVALID");
  for (const [k, v] of Object.entries(raw as Store)) {
    check(Object.hasOwn(fields, k), "UNKNOWN_SCHEMA");
    const f = fields[k as Key];
    check(f === "text" ? typeof v === "string" : f === "list" ? Array.isArray(v) : isMap(v), "STORE_INVALID");
  }
  for (const key of [
    "handles",
    "profiles",
    "agents",
    "visa",
    "visaChannels",
    "kyc",
    "kycChallenges",
    "cardOrders",
    "pairings",
    "tickets",
  ])
    check(Object.hasOwn(raw as object, key), "STORE_INCOMPLETE");
}

// Info: (20261224 - Luphia) 清除短期授權，保留撤銷紀錄、通知與防重送資訊。
export function expireCredentials(s: Store, time: number) {
  let invalidated = 0;
  for (const k of Object.keys(fields) as Key[]) {
    if (fields[k] !== "expire" || !s[k]) continue;
    invalidated += count(s[k] as object);
    if (k === "emailCodes") {
      for (const c of Object.values(s.emailCodes ?? {})) {
        c.hash = "";
        c.exp = 0;
      }
    } else Object.assign(s, { [k]: {} });
  }
  if (s.borgOperations) {
    if (s.borgOperations.pending) invalidated++;
    delete s.borgOperations.pending;
    s.borgOperations.revoked = true;
    s.borgOperations.autoHold = true;
    if (s.borgOperations.settings) for (const rule of s.borgOperations.settings.rules) rule.automatic = false;
    if (s.borgSettings) s.borgSettings.enabled = false;
  }
  for (const pair of Object.values(s.borgPairs ?? {})) {
    if (pair.status === "pending") {
      invalidated++;
      pair.status = "expired";
      pair.endedAt = time;
      pair.expiresAt = time;
      delete pair.codeHash;
    }
  }
  return invalidated;
}

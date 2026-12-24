import { fingerprint } from "./authorization";

export type ConsentTarget = {
  agentId: string; name: string; company: string; entity: string; purpose: string; version: string;
  expiresAt: number | null;
};

export type AgentOptions = {
  agentId: string; scopes: string[]; shareHandle?: boolean; emailImportant?: boolean; days?: number | null; ref?: string;
};

// Info: (20261224 - Luphia) 授權內容包含經營者、服務用途與連結版本，避免新用途或撤權前的請求沿用同意。
export function connectionFields(t: ConsentTarget, p: AgentOptions) {
  return { agentId: t.agentId, name: t.name, company: t.company, entity: t.entity, purpose: t.purpose, version: t.version,
    scopes: JSON.stringify([...p.scopes].sort()), handle: String(!!p.shareHandle), email: String(!!p.emailImportant),
    days: String(p.days ?? "unlimited"), ref: p.ref?.trim() ?? "" };
}

export function inviteFields(t: ConsentTarget, invite: string) {
  return { ...t, invite, expiresAt: String(t.expiresAt ?? "unlimited"), scope: "chat" };
}

export type AgentSettings = {
  name?: string; purpose?: string; homepage?: string; redirectUris?: string[]; scopes?: string[];
  status?: "active" | "disabled";
};
export type AgentChange = "register" | "update" | "rotate-secret" | "delete";

// Info: (20261224 - Luphia) 只簽明確可變更的欄位。舊表單不能覆蓋剛核准的設定或取代另一家公司的憑證。
export function managementFields(entity: string, id: string, change: AgentChange, version: string, p: AgentSettings = {}) {
  const settings = fingerprint([p.name, p.purpose, p.homepage, p.redirectUris, p.scopes, p.status]);
  return { entity: entity.toLowerCase(), id, change, version, settings };
}

export function oauthFields(version: string, resource: string, params: Record<string, string | undefined>) {
  return { version, resource, request: fingerprint(["client_id", "redirect_uri", "response_type", "code_challenge",
    "code_challenge_method", "state", "scope", "resource"].map(name => params[name])) };
}

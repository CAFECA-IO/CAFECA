export const categories = { service: "服務委託", purchase: "採購合約" } as const;
export type Category = keyof typeof categories;
export type MandateFields = {
  company: string; application: string; member: string; category: Category; limit: string; expiresAt: string; basis: string;
};
export type MandateView = MandateFields & {
  id: string; representative: string; createdAt: number; revokedAt?: number; current: boolean;
};
export type Mandates = {
  company: string; name: string; application: string; representative: string; maximum: number; expiresAt: number;
  available: boolean; managesAgents: boolean; grants: MandateView[];
};

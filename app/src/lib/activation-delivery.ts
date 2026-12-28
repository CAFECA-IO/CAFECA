// Info: (20261228 - Luphia) 管理頁只引用站內已收妥的公開證明。識別碼固定，用來區分兩批工單及各自的匯入結果。
export const deliveryTopics = {
  wallet: "deploy", owner: "deploy", deployment: "deploy", contracts: "import", factory: "borg",
} as const;
export type DeliverySlot = keyof typeof deliveryTopics;
export type Reference = { slot: DeliverySlot; digest: string };
export type DeliveryState = { state: "waiting" | "invalid" | "expired" } | { state: "ready"; reference: Reference; expires: number };

export function deliverySlot(topic: string, phase: string, pilot: boolean): DeliverySlot | null {
  if (topic === "deploy") return pilot ? phase === "owner" ? "owner" : "wallet" : "deployment";
  return topic === "import" ? "contracts" : topic === "borg" ? "factory" : null;
}

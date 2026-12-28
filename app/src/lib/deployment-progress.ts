export const deploymentPhases = ["preparing", "funds", "review", "signing", "sending", "checking", "import", "resume",
  "readback", "complete", "stopped", "offline"] as const;
export const deploymentIssues = ["none", "provision", "operator", "station", "signer", "network", "receipt", "approval",
  "ledger", "plan", "funds", "expired", "busy"] as const;
export type Progress = {
  kind: "wallet" | "owner"; phase: (typeof deploymentPhases)[number]; issue: (typeof deploymentIssues)[number];
  confirmed: number; total: number; at: number; digest: string | null;
};
export const heartbeatLifetime = 30_000;

// Info: (20261225 - Luphia) 僅允許 SDK 實際產生的完整範圍，不因某一項未通過降級。
export const loginScopes = [
  "openid", "openid l2", "openid l2 pairwise_id", "openid receipt", "openid l2 receipt", "openid l2 pairwise_id receipt",
] as const;

export const acceptanceVersion = "private-a/2";
export function requiredChecks(scope: string) {
  return [
    "issuer", "endpoints", "currentKey", "httpsCallbacks", "dnsOwnership", "consent", "deny", "sameAccount",
    "accountsDistinct", "sitesDistinct", "claimAllowlist", "wrongRedirect", "wrongIssuer", "wrongClient", "wrongAudience",
    "wrongState", "wrongNonce", "wrongVerifier", "wrongScope", "duplicateParameters", "parReplay", "codeReplay",
    "concurrentRedemption", "expiry", "revocation", "deviceLoss", "clientDisable", "renewal", "keyRotation",
    "signerOutage", "noSecretsInLogs", "cleanCallback",
    ...(scope.includes("l2") ? ["attested", "l2Expiry", "l2Suspension", "recovery", "chainUnavailable", "wrongRegistry"] : []),
    ...(scope.includes("pairwise_id") ? ["samePerson", "differentPerson", "differentInstitution", "pairwiseRotation"] : []),
    ...(scope.includes("receipt") ? ["disclosureConsent", "dpa", "receiptScope", "receiptRevocation"] : []),
  ];
}

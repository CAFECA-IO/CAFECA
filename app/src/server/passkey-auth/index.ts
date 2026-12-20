/**
 * Info: (20261207 - Luphia)
 * 身分模組（計畫 I-1）：登入、Passkey 簽章驗證只依賴鏈下金鑰目錄。
 * 規則：src/app/api/auth/**、server/session.ts、server/login.ts、server/passkey-auth/**（key-sync.ts 除外）
 * 不得直接引用 server/chain（ESLint no-restricted-imports 會擋下）。
 */
export { verifyAccountSignature, SIGNATURE_ERROR, type SignatureResult } from "./account-signature";
export { syncKeyDirectory } from "./key-sync";

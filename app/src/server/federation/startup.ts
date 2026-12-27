import "server-only";
import { directoryValue } from "@/server/activation/directory-material";
import { storageKey } from "../document-storage";
import { env } from "../env";
import { backendName } from "../keys";
import { pkcs11Extractable } from "../keys-pkcs11";
import { read, type Store } from "../store";
import { jwks } from "./tokens";
import { directory, ensure, hasLegacyPairwiseKey, localDemo, vaultKey } from "./vault";

// Info: (20261222 - Luphia) 啟動任何背景寫入前先檢查索引、對照及用途。遺失設定不可退回舊介面，也不能重建空目錄。
export async function checkFederation(s?: Store) {
  const store = s ?? await read();
  if (!store.federation && (!process.env.CAFECA_FEDERATION || localDemo())) {
    ensure(!directoryValue("CAFECA_IDENTITY_VAULT_KEY") && !Object.keys(store.federationGrants ?? {}).length, "vault_unavailable", 503);
    return;
  }
  const d = directory(store);
  const e = process.env;
  ensure(!hasLegacyPairwiseKey(), "legacy_key_retired", 503);
  const labels = [e.PKCS11_LOGIN_LABEL, e.PKCS11_NEXT_LOGIN_LABEL, e.PKCS11_DISCLOSURE_LABEL, e.PKCS11_KYC_SIGNER_LABEL,
    e.PKCS11_NEXT_KYC_SIGNER_LABEL, e.PKCS11_BORG_ISSUER_LABEL, e.PKCS11_BORG_RELAYER_LABEL, e.PKCS11_BORG_MAC_LABEL].filter(Boolean);
  ensure(new Set(labels).size === labels.length, "key_reused", 503);
  const raw = [env.recordSecret(), vaultKey().toString("hex"), e.SESSION_SECRET, directoryValue("LOGIN_SIGNING_KEY"),
    e.NEXT_LOGIN_SIGNING_KEY, e.DISCLOSURE_SIGNING_KEY, e.KYC_SIGNER_KEY, e.BORG_SECRET, e.CRON_SECRET, e.GUARDIAN_SEED, e.CARD_ISSUER_KEY, e.GUARDIAN_ROOT_KEY, e.NEXT_KYC_SIGNER_KEY, e.BORG_ISSUER_KEY, e.BORG_RELAYER_KEY,
    e.DEPLOYER_PRIVATE_KEY, e.OPERATOR_PRIVATE_KEY, e.ANCHOR_PRIVATE_KEY, e.PAYMASTER_SIGNER_KEY, e.VISA_OPERATOR_KEY, e.MERCHANT_KEY,
    e.NEXT_IDENTITY_VAULT_KEY, e.NEXT_RECORD_SECRET, e.NEXT_SESSION_SECRET,
    e.CAFECA_DOCUMENT_STORAGE_KEY && storageKey().toString("hex"),
    e.NEXT_DOCUMENT_STORAGE_KEY && storageKey(e.NEXT_DOCUMENT_STORAGE_KEY).toString("hex")];
  const secrets = raw.filter((v): v is string => !!v).map((v) => /^(?:0x)?[a-f0-9]{64}$/i.test(v) ? v.toLowerCase().replace(/^0x/, "") : v);
  ensure(new Set(secrets).size === secrets.length, "key_reused", 503);
  if (d.mode === "private") {
    ensure(env.sessionSecret().trim().length >= 24 && env.recordSecret().trim().length >= 24 &&
      secrets.every((v) => !/^0+$/.test(v)), "key_missing", 503);
    if (e.CAFECA_MODE === "production") {
      ensure(backendName() === "pkcs11" && e.PKCS11_LOGIN_LABEL && !e.KYC_SIGNER_KEY && !e.NEXT_KYC_SIGNER_KEY &&
        !e.LOGIN_SIGNING_KEY && !e.NEXT_LOGIN_SIGNING_KEY && !e.DISCLOSURE_SIGNING_KEY, "hsm_required", 503);
      for (const label of [e.PKCS11_LOGIN_LABEL, e.PKCS11_NEXT_LOGIN_LABEL, e.PKCS11_DISCLOSURE_LABEL,
        e.PKCS11_KYC_SIGNER_LABEL, e.PKCS11_NEXT_KYC_SIGNER_LABEL]) {
        if (label) ensure(!await pkcs11Extractable("ec", label), "hsm_required", 503);
      }
    }
    await jwks();
  }
}

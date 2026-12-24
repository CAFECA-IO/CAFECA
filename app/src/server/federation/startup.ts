import "server-only";
import { env } from "../env";
import { backendName, pairwiseMac } from "../keys";
import { pkcs11Extractable } from "../keys-pkcs11";
import { read, type Store } from "../store";
import { jwks } from "./tokens";
import { checkLegacyKey, directory, ensure, legacyOpen, vaultKey } from "./vault";

// Info: (20261222 - Luphia) 啟動任何背景寫入前先檢查索引、對照及用途。遺失設定不可退回舊介面，也不能重建空目錄。
export async function checkFederation(s?: Store) {
  const store = s ?? await read();
  if (!store.federation && !process.env.CAFECA_FEDERATION) {
    ensure(!process.env.CAFECA_IDENTITY_VAULT_KEY && !Object.keys(store.federationGrants ?? {}).length, "vault_unavailable", 503);
    return;
  }
  const d = directory(store);
  const mac = pairwiseMac();
  if (legacyOpen(d)) await checkLegacyKey(d, mac);
  if (!d.legacyTag) ensure(!mac, "legacy_key_retired", 503);
  const e = process.env;
  const raw = [env.recordSecret(), vaultKey().toString("hex"), e.KYC_PAIRWISE_KEY, e.LOGIN_SIGNING_KEY,
    e.NEXT_LOGIN_SIGNING_KEY, e.DISCLOSURE_SIGNING_KEY, e.KYC_SIGNER_KEY, e.BORG_SECRET];
  if (d.mode === "private" || env.recordSecret() !== env.sessionSecret()) raw.push(env.sessionSecret());
  const secrets = raw.filter((v): v is string => !!v).map((v) => /^(?:0x)?[a-f0-9]{64}$/i.test(v) ? v.toLowerCase().replace(/^0x/, "") : v);
  ensure(new Set(secrets).size === secrets.length, "key_reused", 503);
  if (d.mode === "private") {
    ensure(env.sessionSecret().length >= 24 && env.recordSecret().length >= 24, "key_missing", 503);
    if (e.CAFECA_MODE === "production") {
      ensure(backendName() === "pkcs11" && e.PKCS11_LOGIN_LABEL && !e.LOGIN_SIGNING_KEY && !e.NEXT_LOGIN_SIGNING_KEY, "hsm_required", 503);
      for (const label of [e.PKCS11_LOGIN_LABEL, e.PKCS11_NEXT_LOGIN_LABEL, e.PKCS11_DISCLOSURE_LABEL]) {
        if (label) ensure(!await pkcs11Extractable("ec", label), "hsm_required", 503);
      }
    }
    await jwks();
  }
}

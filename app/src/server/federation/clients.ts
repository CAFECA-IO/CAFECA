import "server-only";
import { resolveTxt } from "node:dns/promises";
import { writeAudit } from "../audit";
import { read, update } from "../store";
import { directory, ensure, equal, hash, historicalOrigins, opaque, open, saveDirectory, seal, type Client, type Directory } from "./vault";

type Enrollment = Pick<Client, "name" | "redirect" | "login" | "history" | "disclosureRp" | "evidence">;
const validity = 90 * 86400_000;

export function liveClient(d: Directory, id: string) {
  const c = d.clients.find((v) => v.id === id);
  ensure(c?.active && d.mode === "private" && c.verifiedAt + validity > Date.now(), "invalid_client", 401);
  return c;
}

export function authenticate(d: Directory, clientId: string, secret: string) {
  const c = liveClient(d, clientId);
  ensure(/^[\w-]{43}$/.test(secret) && equal(c.secretHash, hash(secret)), "invalid_client", 401);
  return c;
}

export async function registeredClients() {
  const s = await read();
  if (!s.federation && !process.env.CAFECA_FEDERATION) return { mode: "off", clients: [] };
  const d = directory(s);
  return {
    mode: d.mode,
    clients: d.clients.map(({ id, name, redirect, active, verifiedAt, login, history, disclosureRp }) =>
      ({ id, name, redirect, active, expires: verifiedAt + validity, login, history, disclosureRp })),
  };
}

// Info: (20261222 - Luphia) DNS 挑戰限本次管理員操作。只解析 TXT，不連線到管理員提交的 URL。
export function domainChallenge(by: string, p: Enrollment, clientId?: string, revision?: number) {
  ensure(p && typeof p.name === "string" && p.name.trim().length >= 2 && p.name.length <= 70 &&
    !/[\p{C}]/u.test(p.name) && typeof p.redirect === "string" && p.redirect.length <= 512);
  const url = URL.parse(p.redirect);
  ensure(url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    url.origin + url.pathname === p.redirect && /^([a-z\d][a-z\d-]*\.)+[a-z][a-z\d-]*$/.test(url.hostname) &&
    /^\/[a-z\d_/-]*$/i.test(url.pathname) && !url.pathname.includes("//"), "invalid_redirect");
  ensure((p.login === "A" || p.login === "B") && (p.history === "existing" || p.history === "new"));
  ensure(typeof p.evidence === "string" && /^[\w.-]{6,80}$/.test(p.evidence), "missing_evidence");
  ensure(!p.disclosureRp || /^rp[a-f\d]{12}$/.test(p.disclosureRp));
  const proof = seal({
    by, clientId, revision, exp: Date.now() + 1800_000, name: p.name.trim(), redirect: p.redirect, origin: url.origin,
    login: p.login, history: p.history, evidence: p.evidence, disclosureRp: p.disclosureRp || undefined,
  }, "dns");
  return { proof, host: "_cafeca-login." + url.hostname, value: "cafeca-login=" + hash(proof) };
}

export async function confirmClient(by: string, proof: string, resolver: (name: string) => Promise<string[][]> = resolveTxt) {
  const p = open<Enrollment & { origin: string; exp: number; by: string; clientId?: string; revision?: number }>(proof, "dns");
  ensure(p.by === by && p.exp > Date.now(), "challenge_expired");
  const records = await resolver("_cafeca-login." + new URL(p.origin).hostname + ".").catch(() => []);
  ensure(records.some((parts) => parts.join("") === "cafeca-login=" + hash(proof)), "domain_unverified", 409);
  const secret = opaque();
  const id = await update((s) => {
    const d = directory(s);
    ensure(p.exp > Date.now(), "challenge_expired");
    if (p.disclosureRp) {
      const rp = s.relyingParties?.[p.disclosureRp];
      ensure(rp?.active && rp.dpa && rp.domains.includes(p.origin), "rp_mismatch", 409);
    }
    const cur = d.clients.find((c) => c.origin === p.origin);
    if (p.clientId) {
      ensure(cur && cur.id === p.clientId && cur.name === p.name && cur.history === p.history &&
        cur.disclosureRp === p.disclosureRp && cur.login === p.login && cur.redirect === p.redirect &&
        cur.evidence === p.evidence && cur.revision === p.revision, "client_conflict", 409);
      cur.secretHash = hash(secret);
      cur.revision++;
      cur.verifiedAt = Date.now();
      cur.active = true;
    } else {
      ensure(!cur, "origin_reserved", 409);
      if (p.history === "new") {
        ensure(d.mode === "private" && !historicalOrigins(s, d).has(p.origin) && !d.aliases.some((a) => a.origin === p.origin),
          "history_conflict", 409);
      }
      d.clients.push({
        id: "cl_" + opaque(), name: p.name, origin: p.origin, redirect: p.redirect, history: p.history,
        secretHash: hash(secret), login: p.login, active: true, revision: 1, verifiedAt: Date.now(),
        evidence: p.evidence, disclosureRp: p.disclosureRp,
      });
    }
    saveDirectory(s, d);
    return (cur ?? d.clients.at(-1)!).id;
  });
  await writeAudit({ who: by, action: p.clientId ? "client.renew" : "client.register", client: id });
  return { id, secret };
}

export async function manageClient(by: string, id: string, action: "renew" | "disable") {
  if (action === "renew") {
    const client = directory(await read()).clients.find((c) => c.id === id);
    ensure(client, "client_unknown", 404);
    return domainChallenge(by, client, client.id, client.revision);
  }
  ensure(action === "disable");
  await update((s) => {
    const d = directory(s);
    const c = d.clients.find((v) => v.id === id);
    ensure(c?.active, "client_unknown", 404);
    c.active = false;
    c.revision++;
    for (const r of d.receipts) if (r.clientId === id) r.revokedAt ??= Date.now();
    saveDirectory(s, d);
  });
  await writeAudit({ who: by, action: "client.disable", client: id });
  return { ok: true };
}

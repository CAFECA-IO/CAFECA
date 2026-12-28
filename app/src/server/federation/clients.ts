import "server-only";
import { resolveTxt } from "node:dns/promises";
import { guarded, hashOf } from "@/server/activation/trust";
import { writeAudit } from "../audit";
import { read, update, type Store } from "../store";
import { directory, ensure, equal, hash, opaque, open, saveDirectory, seal, type Client, type Directory } from "./vault";

type Enrollment = Pick<Client, "name" | "redirect" | "login" | "disclosureRp" | "evidence">;
type Initiator = { release: string; key: string };
type DomainProof = Enrollment & { origin: string; exp: number; by: string; clientId?: string; revision?: number; initiator?: Initiator };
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

async function clientPolicy(s: Store) {
  const { release } = await import("@/server/activation/approval");
  try {
    const p = release().pilot;
    if (p) return { callbacks: s.activation?.directory?.installed ? p.callbacks : [] };
  } catch {
    return { callbacks: [] as string[] };
  }
}

export async function registeredClients() {
  const s = await read();
  const pilot = guarded() && process.env.CAFECA_STATION ? await clientPolicy(s) : undefined;
  if (!s.federation && process.env.CAFECA_FEDERATION !== "private") return { mode: "off", clients: [], pilot };
  const d = directory(s);
  return {
    mode: d.mode, pilot,
    clients: d.clients.map(({ id, name, redirect, revision, active, verifiedAt, login, disclosureRp }) =>
      ({ id, name, redirect, revision, active, expires: verifiedAt + validity, login, disclosureRp })),
  };
}

// Info: (20261222 - Luphia) DNS 挑戰限本次管理員操作。只解析 TXT，不連線到管理員提交的 URL。
export function domainChallenge(by: string, p: Omit<Enrollment, "login"> & { login: string }, clientId?: string, revision?: number, initiator?: Initiator) {
  ensure(p && typeof p.name === "string" && p.name.trim().length >= 2 && p.name.length <= 70 &&
    !/[\p{C}]/u.test(p.name) && typeof p.redirect === "string" && p.redirect.length <= 512);
  const url = URL.parse(p.redirect);
  ensure(url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    url.origin + url.pathname === p.redirect && /^([a-z\d][a-z\d-]*\.)+[a-z][a-z\d-]*$/.test(url.hostname) &&
    /^\/[a-z\d_/-]*$/i.test(url.pathname) && !url.pathname.includes("//"), "invalid_redirect");
  ensure(p.login === "A" && !("history" in p), "independent_proof_unavailable", 409);
  ensure(typeof p.evidence === "string" && /^[\w.-]{6,80}$/.test(p.evidence), "missing_evidence");
  ensure(!p.disclosureRp || /^rp[a-f\d]{12}$/.test(p.disclosureRp));
  const proof = seal({
    by, clientId, revision, initiator, exp: Date.now() + 1800_000, name: p.name.trim(), redirect: p.redirect, origin: url.origin,
    login: p.login, evidence: p.evidence, disclosureRp: p.disclosureRp || undefined,
  }, "dns");
  return { proof, secondKey: !!initiator, host: "_cafeca-login." + url.hostname, value: "cafeca-login=" + hash(proof) };
}

export function challengeCredential(proof: string, by: string) {
  const p = open<DomainProof>(proof, "dns");
  ensure(p.by === by && p.exp > Date.now(), "challenge_expired");
  return p.initiator?.key;
}

export async function confirmClient(by: string, proof: string, resolver: (name: string) => Promise<string[][]> = resolveTxt,
  authorize?: (s: Store) => Promise<unknown>, credential?: string) {
  const p = open<DomainProof>(proof, "dns");
  ensure(p.login === "A" && p.by === by && p.exp > Date.now(), "challenge_expired");
  const records = await resolver("_cafeca-login." + new URL(p.origin).hostname + ".").catch(() => []);
  ensure(records.some((parts) => parts.join("") === "cafeca-login=" + hash(proof)), "domain_unverified", 409);
  const secret = opaque();
  const id = await update(async s => {
    await authorize?.(s);
    const d = directory(s);
    ensure(p.exp > Date.now(), "challenge_expired");
    // Info: (20261226 - Luphia) TXT 驗證可能跨越換版或換人。落盤前再次比對新名冊的回呼，不沿用舊挑戰的權限。
    if (guarded()) {
      const { release } = await import("@/server/activation/approval");
      const r = release();
      const { pilot } = r;
      if (r.operatorKeys) {
        const { operatorFingerprint } = await import("@/server/activation/approval");
        const actor = s.staff?.[by];
        const pins = actor && r.operatorKeys[operatorFingerprint(actor)];
        ensure(authorize && actor?.active && p.initiator?.release === hashOf(r) && credential &&
          p.initiator.key !== credential && pins?.includes(p.initiator.key) && pins.includes(credential),
        "second_key_required", 403);
      }
      if (pilot) {
        ensure(p.initiator?.release === hashOf(r) && credential && p.initiator.key !== credential &&
          pilot.credentials.includes(p.initiator.key) && pilot.credentials.includes(credential), "pilot_second_key_required", 403);
        const { pilotClient } = await import("@/server/activation/pilot");
        pilotClient(pilot, p);
        const pinned = hashOf([...pilot.callbacks].sort());
        ensure(authorize && s.activation?.directory?.installed && (!s.activation.pilotClients || s.activation.pilotClients === pinned) &&
          d.clients.every(c => pilot.callbacks.includes(c.redirect)) && (p.clientId || d.clients.length < 2), "invalid_client", 403);
        s.activation.pilotClients = pinned;
      }
    }
    if (p.disclosureRp) {
      const rp = s.relyingParties?.[p.disclosureRp];
      ensure(rp?.active && rp.dpa && rp.domains.includes(p.origin), "rp_mismatch", 409);
    }
    const cur = d.clients.find((c) => c.origin === p.origin);
    if (p.clientId) {
      ensure(cur && cur.id === p.clientId && cur.name === p.name &&
        cur.disclosureRp === p.disclosureRp && cur.login === p.login && cur.redirect === p.redirect &&
        cur.evidence === p.evidence && cur.revision === p.revision, "client_conflict", 409);
      cur.secretHash = hash(secret);
      cur.revision++;
      for (const r of d.receipts) if (r.clientId === cur.id) r.revokedAt ??= Date.now();
      cur.verifiedAt = Date.now();
      cur.active = true;
    } else {
      ensure(!cur, "origin_reserved", 409);
      d.clients.push({
        id: "cl_" + opaque(), name: p.name, origin: p.origin, redirect: p.redirect,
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

export async function manageClient(by: string, id: string, action: "renew" | "disable", authorize?: (s: Store) => Promise<unknown>,
  initiator?: Initiator) {
  if (action === "renew") {
    const client = directory(await read()).clients.find((c) => c.id === id);
    ensure(client, "client_unknown", 404);
    if (initiator) {
      const { release } = await import("@/server/activation/approval");
      const { pilotClient } = await import("@/server/activation/pilot");
      const r = release();
      ensure(hashOf(r) === initiator.release && r.pilot, "challenge_expired");
      pilotClient(r.pilot, client);
    }
    return domainChallenge(by, client, client.id, client.revision, initiator);
  }
  ensure(action === "disable");
  await update(async s => {
    await authorize?.(s);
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

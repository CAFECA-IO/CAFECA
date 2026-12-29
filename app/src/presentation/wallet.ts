import { type Challenge, type Credentials } from "./exchange";
import { type DocumentSlot, acceptGrant, verifySlot } from "./credential";
import { applyForProof, openGrant } from "./enrollment";
import { createAuthority, issue, publish } from "./issuer";
import { type Fact, DAY, ProofError, ensure, isFact, point } from "./profile";
import { type Unlock, protect, unlockLocal } from "./protection";
import { type Local, type Stock, type TrustEntry, commitLocal, sourceIn } from "./storage";
import { type Source, inspectBulletin, checkUpdate } from "./trust";

type Enrollment = Awaited<ReturnType<typeof applyForProof>>;
type Wallet = { documents: Credentials[]; pending?: Enrollment };
const maxStock = 80;

export async function trustChanges(state: Local, source: Source, allowed: Fact[], confirmedPin: string) {
  const previous = state.trusted.find(row => row.pin === source.pin);
  ensure(allowed.every(isFact) && new Set(allowed).size === allowed.length, "scope");
  ensure(confirmedPin.toLowerCase().replace(/\s/g, "") === source.pin, "mismatch");
  const verified = await inspectBulletin(source.bulletin);
  const { pin, bulletin, name, sample, issued, expires } = verified;
  ensure(source.pin === pin && (previous || state.trusted.length < 40));
  if (previous) checkUpdate(await inspectBulletin(previous.bulletin, previous.issued), verified);
  const entry: TrustEntry = { pin, bulletin, name, sample, issued, expires, allowed };
  return { trusted: [entry, ...state.trusted.filter(row => row.pin !== pin)] };
}
async function open(state: Local, access: Unlock) {
  const { lock, data } = await unlockLocal<Wallet>("holder", access, state.wallet);
  const wallet = data ?? { documents: [] };
  ensure(wallet.documents.length === state.stock.length && wallet.documents.every(
    ({ slot }) => state.stock.some(row => row.id === slot.id && row.pin === slot.pin && row.fact === slot.fact)), "storage");
  return { lock, wallet };
}
function publicEnrollment({ ticket, fact, pin, keys }: Enrollment) {
  return { ticket, fact, pin, keys: keys.map(pair => point(pair.publicKey)) };
}

async function describe(slot: DocumentSlot, source: TrustEntry): Promise<Stock> {
  const { validUntil } = await verifySlot(slot, source);
  return { id: slot.id, pin: slot.pin, fact: slot.fact, validUntil };
}
export async function enroll(state: Local, access: Unlock, pin: string, fact: Fact, count: number) {
  const source = sourceIn(state, pin);
  ensure(source && source.allowed.includes(fact) && !source.sample, "scope");
  ensure(!state.pending && state.stock.length + count <= maxStock, "storage");
  const { lock, wallet } = await open(state, access);
  await inspectBulletin(source.bulletin);
  const now = Date.now();
  const pending = await applyForProof(pin, fact, count, now);
  return commitLocal(state, {
    pending: { application: pending.application, pin, fact, expires: now + DAY },
    wallet: await protect(lock, { ...wallet, pending }),
  });
}

export async function importProof(state: Local, access: Unlock, grant: unknown) {
  const { lock, wallet } = await open(state, access);
  const { pending, documents } = wallet;
  ensure(pending && state.pending && state.pending.expires > Date.now(), "expired");
  const source = sourceIn(state, pending.pin);
  ensure(source && !source.sample, "unknown");
  const slots = await acceptGrant(await openGrant(grant, pending.receiver), publicEnrollment(pending), source);
  ensure(slots.length + documents.length <= maxStock && slots.every(slot => !state.stock.some(row => row.id === slot.id)));
  const stock = await Promise.all(slots.map(slot => describe(slot, source)));
  return commitLocal(state, {
    pending: undefined, stock: [...state.stock, ...stock],
    wallet: await protect(lock, { documents: [...documents, ...slots.map((slot, i) => ({ slot, jwk: pending.keys[i].jwk }))] }),
  });
}

export async function discard(state: Local, access: Unlock, group: "pending" | "invalid" | "all") {
  const { lock, wallet } = await open(state, access);
  if (group === "all") return commitLocal(state, { pending: undefined, wallet: undefined, stock: [] });
  if (group === "pending") return commitLocal(state, { pending: undefined, wallet: await protect(lock, { documents: wallet.documents }) });
  // Info: (20261229 - Luphia) 撤銷索引只存在密文中。使用者解鎖並確認清理後才比對，無法查核的來源須保留。
  const now = Date.now();
  const documents: Credentials[] = [];
  for (const item of wallet.documents) {
    const { slot } = item;
    const record = state.stock.find(row => row.id === slot.id)!;
    if (record.validUntil <= now) continue;
    const source = sourceIn(state, slot.pin);
    if (source?.allowed.includes(slot.fact) && source.expires > now) {
      try {
        await verifySlot(slot, source, now);
      } catch (error) {
        if (error instanceof ProofError && error.reason === "revoked") continue;
        throw error;
      }
    }
    documents.push(item);
  }
  const stock = state.stock.filter(row => documents.some(item => item.slot.id === row.id));
  return commitLocal(state, { stock, wallet: await protect(lock, { ...wallet, documents }) });
}

// Info: (20261229 - Luphia) 出示後即使接收方沒有看到也不再重用。必須先在單一交易內刪除該份密文再顯示加密回應。
export async function review(state: Local, access: Unlock, challenge: Challenge, id: string) {
  const { lock, wallet } = await open(state, access);
  const credential = wallet.documents.find(item => item.slot.id === id);
  ensure(credential, "used");
  const source = sourceIn(state, credential.slot.pin);
  ensure(source, "unknown");
  const preview = await challenge.preview(credential, source);
  return {
    ...preview,
    release: (confirmed: boolean) => preview.release(confirmed, async use => {
      ensure(use === id);
      const documents = wallet.documents.filter(item => item.slot.id !== id);
      const sealed = await protect(lock, { ...wallet, documents });
      ensure(Date.now() < Math.min(preview.expires, preview.validUntil, source.expires), "expired");
      await commitLocal(state, { wallet: sealed, stock: state.stock.filter(row => row.id !== id) });
    }),
  };
}

// Info: (20261229 - Luphia) 示範根每次在本機產生，只簽固定合成資料，私鑰不保存。查驗裝置仍須另行採信這份範例。
export async function samplePack(state: Local, access: Unlock) {
  ensure(state.stock.length + 6 <= maxStock, "storage");
  const { wallet, lock } = await open(state, access);
  let sample = await createAuthority("離線示範簽發所", true);
  const source = await inspectBulletin(await publish(sample));
  const { trusted } = await trustChanges(state, source, ["age_over_18", "verified_name"], source.pin);
  const documents = [...wallet.documents];
  const stock = [...state.stock];
  for (const fact of trusted[0].allowed) {
    const enrollment = await applyForProof(source.pin, fact, 3);
    const result = await issue(sample, enrollment.application,
      fact === "age_over_18" ? { age_over_18: true } : { verified_name: "林予安" });
    sample = result.authority;
    const slots = await acceptGrant(result.grant, publicEnrollment(enrollment), trusted[0]);
    for (const [i, slot] of slots.entries()) {
      documents.push({ slot, jwk: enrollment.keys[i].jwk });
      stock.push(await describe(slot, trusted[0]));
    }
  }
  return commitLocal(state, { stock, trusted, wallet: await protect(lock, { ...wallet, documents }) });
}

export type Consent = Awaited<ReturnType<typeof review>>;

import { release } from "@/server/activation/approval";
import { guarded, hashOf } from "@/server/activation/trust";
import { confirmClient, domainChallenge, manageClient, registeredClients } from "@/server/federation/clients";
import { currentApprover, readIntent } from "@/server/activation/intent";
import { update, type Store } from "@/server/store";
import { response } from "@/server/federation/http";
import { ensure } from "@/server/federation/vault";
import { requireStaff } from "@/server/kyc-review";

export async function GET() {
  return response(async () => {
    await requireStaff("admin");
    return registeredClients();
  });
}

export async function POST(req: Request) {
  return response(async () => {
    const { intent, payload } = await readIntent(req, "client");
    const authorize = (s: Store) => currentApprover(s, intent, "client", payload);
    const p = payload as Parameters<typeof domainChallenge>[1] & { action: string; proof: string; id: string };
    const id = intent.staff.id;
    const key = hashOf(intent.proof.credentialId);
    if (p.action === "challenge" || p.action === "renew") {
      await update(authorize);
      const r = guarded() && release();
      const auth = r && (r.pilot || r.operatorKeys) ? { key, release: hashOf(r) } : undefined;
      return p.action === "challenge" ? domainChallenge(id, p, undefined, undefined, auth) :
        manageClient(id, p.id, p.action, undefined, auth);
    }
    if (p.action === "confirm") return confirmClient(id, p.proof, undefined, authorize, key);
    ensure(p.action === "disable");
    return manageClient(id, p.id, p.action, authorize);
  });
}

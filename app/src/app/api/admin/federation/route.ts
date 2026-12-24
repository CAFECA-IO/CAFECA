import { confirmClient, domainChallenge, manageClient, registeredClients } from "@/server/federation/clients";
import { browserBody, response } from "@/server/federation/http";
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
    const staff = await requireStaff("admin");
    const p = await browserBody(req);
    if (p.action === "challenge") return domainChallenge(staff.id, p);
    if (p.action === "confirm") return confirmClient(staff.id, p.proof);
    ensure(p.action === "renew" || p.action === "disable");
    return manageClient(staff.id, p.id, p.action);
  });
}

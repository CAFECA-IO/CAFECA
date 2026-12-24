import { permissions, revoke } from "@/server/federation/grants";
import { browserBody, response } from "@/server/federation/http";
import { requireSession } from "@/server/session";

export async function GET() {
  return response(async () => ({ clients: await permissions(await requireSession()) }));
}

export async function POST(req: Request) {
  return response(async () => {
    const { clientId } = await browserBody(req);
    return revoke(await requireSession(), clientId);
  });
}

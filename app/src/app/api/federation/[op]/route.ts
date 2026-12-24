import { backendBody, browserBody, response } from "@/server/federation/http";
import { consent, pushRequest, redeem, status } from "@/server/federation/grants";
import { directory, ensure } from "@/server/federation/vault";
import { discovery, jwks } from "@/server/federation/tokens";
import { read } from "@/server/store";
import { disclosureJwks } from "@/server/disclosure";

type Context = { params: Promise<{ op: string }> };

export async function GET(_req: Request, { params }: Context) {
  return response(async () => {
    const { op } = await params;
    ensure(directory(await read()).mode === "private", "temporarily_unavailable", 503);
    if (op === "jwks") return jwks();
    if (op === "disclosure-keys") {
      const keys = await disclosureJwks();
      ensure(keys, "temporarily_unavailable", 503);
      return keys;
    }
    ensure(op === "configuration", "invalid_request", 404);
    return discovery();
  });
}

export async function POST(req: Request, { params }: Context) {
  const { op } = await params;
  return response(async () => {
    if (op === "consent") return consent(await browserBody(req));
    const { auth, p } = await backendBody(req);
    if (op === "par") return pushRequest(auth, p);
    if (op === "token") return redeem(auth, p);
    ensure(op === "status" && p.size === 2 && p.has("sub") && p.has("access_token"));
    return status(auth, p.get("sub")!, p.get("access_token")!);
  }, op === "par" ? 201 : 200);
}

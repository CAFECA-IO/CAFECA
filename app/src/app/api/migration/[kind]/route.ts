import { after } from "next/server";
import { read } from "@/server/store";
import type { DeviceAssertion } from "@/server/passkey-auth/device-login";
import { assertion, challenge, matchMember, matchStaff, type Proof } from "@/server/migration/approval";
import { change, commit, ensureVolume, requirePhase } from "@/server/migration/control";
import { bodyOf, failureResponse, headers } from "@/server/migration/http";
import { check, paths, sha, type Pair } from "@/server/migration/model";
import { activePair } from "@/server/migration/enrollment";
import { operator } from "@/server/migration/operator";
import { productionGate } from "@/server/migration/readiness";
import { authenticate, seal } from "@/server/migration/transport";
import { current, peerAction } from "@/server/migration/workflow";

async function verify(p: Pair, body: Record<string, unknown>) {
  const s = current(p);
  requirePhase(s, "VERIFIED", "ROUTED");
  check(
    p.side === "target" && s.report?.kind === "final" && process.env.CAFECA_MIGRATION_MOUNT === p.id,
    "WRONG_ENVIRONMENT",
    403,
  );
  productionGate();
  ensureVolume(paths(), s);
  const role = body.role;
  check(role === "admin" || role === "member", "INVALID_ROLE", 400);
  const context = { action: "verify", actor: role, revision: s.revision, detail: s.report.digest };
  if (body.step === "challenge") return challenge(p, context);
  check(body.step === "verify", "INVALID_ACTION", 400);
  const credential = body.credential as DeviceAssertion;
  const proof = body.proof as Proof;
  const result = assertion(p, context, proof, credential);
  const data = await read();
  const ok =
    role === "admin"
      ? Object.values(data.staff ?? {}).some((st) => matchStaff(st, credential, result))
      : matchMember(data, credential, result);
  check(ok, "INVALID_PASSKEY", 403);
  commit(p, change("verify", role, s.revision, proof.request, s.report.digest), (v) => {
    if (role === "admin") v.adminProofAt = Date.now();
    else v.userProofAt = Date.now();
  });
  return { ok: true };
}

// Info: (20261221 - Luphia) 每個入口限定一種認證方式。維護期間不依靠網站 cookie，亦不接受任意檔案或外部網址。
export async function POST(req: Request, ctx: { params: Promise<{ kind: string }> }) {
  const { kind } = await ctx.params;
  try {
    check(["control", "peer", "verify"].includes(kind), "UNKNOWN_ROUTE", 404);
    const p = await activePair();
    check(!p.rehearsalOnly || kind !== "verify", "REHEARSAL_ONLY", 403);
    const body = await bodyOf(req, kind === "verify");
    if (kind === "verify") return Response.json(await verify(p, body), { headers });
    const command = authenticate(p, body, kind === "control");
    if (kind === "control") return Response.json(await operator(p, command, (task) => after(task)), { headers });
    const text = await peerAction(p, command, (task) => after(task));
    return new Response(await seal(p, "response/" + sha(body.data as string), Buffer.from(text)), { headers });
  } catch (e) {
    return failureResponse(e, kind === "peer");
  }
}

import { actionBody } from "@/server/authorization";
import { readIntent } from "@/server/activation/intent";
import { verifyBorgSite } from "@/server/activation/contracts";
import { exact, hashOf, requireCondition as check } from "@/server/activation/trust";
import { recipientDraft } from "@/server/borg/dispatch";
import { incomeDashboard } from "@/server/borg/income";
import { manageBorg, operationsScope, validateChange } from "@/server/borg/management";
import { seatId } from "@/server/borg/permit";
import { newRequest } from "@/server/borg/provision";
import { chainWindow, nodeStatus } from "@/server/borg-node";
import { borgBinding, revision } from "@/server/borg/authority";
import type { BorgChange, BorgSafety } from "@/lib/borg-operations";
import { requireStaff } from "@/server/kyc-review";
import { HttpError } from "@/server/session";
import { read } from "@/server/store";

const respond = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
async function run(fn: () => Promise<unknown>) {
  try {
    await requireStaff("admin");
    return respond(await fn());
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 503;
    const reason = error instanceof HttpError && /^[A-Z][A-Z_]+$/.test(error.message) ? error.message :
      status === 401 ? "請以管理員登入" : status === 403 ? "請核對管理員及 Passkey" : "BORG_CHECK_FAILED";
    return respond({ error: reason }, status);
  }
}

export const GET = (req: Request) => run(async () => {
  const query = new URL(req.url).searchParams;
  if (!query.size) return incomeDashboard();
  check(query.size === 1 && query.get("safety") === "1", "BORG_ACTION_INVALID");
  // Info: (20270102 - Luphia) 停用動作僅依賴本站原始授權與 Passkey。查鏈失敗時仍能停止後續派送。
  const s = await read();
  borgBinding(s);
  const op = s.borgOperations;
  const canRevoke = !!op?.certificate && !op.revoked;
  const sync = await nodeStatus().then(state => chainWindow(state)).catch(() => ({ ready: false, seconds: 0 }));
  return {
    revision: revision(s), agents: canRevoke && !!s.borgSettings?.enabled,
    automatic: canRevoke && !op?.autoHold && !!op?.settings?.rules.some(r => r.automatic),
    canRevoke, ready: sync.ready, stableSeconds: sync.seconds,
  } satisfies BorgSafety;
});
export const POST = (req: Request) => run(async () => {
  const query = new URL(req.url).searchParams;
  if (query.size) {
    check(query.size === 1 && query.get("preview") === "1", "BORG_ACTION_INVALID");
    const body = await actionBody(req);
    const s = await read();
    if (body.type === "request") {
      exact(body, "type");
      await verifyBorgSite(s);
      const request = await newRequest(s);
      return { request, fingerprint: hashOf(request) };
    }
    if (body.type === "draft") {
      exact(body, "type seat");
      check(seatId(body.seat), "BORG_RULE_INVALID");
      return recipientDraft(s, body.seat);
    }
    exact(body, "type base change");
    check(body.type === "preview" && body.base === revision(s), "BORG_PAYMENT_CHANGED", 409);
    await validateChange(s, body.change as BorgChange);
    return { digest: hashOf([operationsScope, body.base, body.change]) };
  }
  const { intent, payload } = await readIntent(req, operationsScope);
  return manageBorg(intent, payload);
});

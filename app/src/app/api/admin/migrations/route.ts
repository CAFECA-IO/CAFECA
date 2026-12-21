import { after } from "next/server";
import { requireStaff } from "@/server/kyc-review";
import type { DeviceAssertion } from "@/server/passkey-auth/device-login";
import { assertion, challenge, matchStaff, type Proof } from "@/server/migration/approval";
import { change, commit, requirePhase } from "@/server/migration/control";
import { check } from "@/server/migration/model";
import { activePair, pendingPair } from "@/server/migration/enrollment";
import { descriptor, fingerprint } from "@/server/migration/receiver";
import { bodyOf, failureResponse, headers } from "@/server/migration/http";
import { view } from "@/server/migration/operator";
import { localReport } from "@/server/migration/readiness";
import { current, sourceAction } from "@/server/migration/workflow";

export async function GET() {
  try {
    const staff = await requireStaff("admin", "audit");
    return Response.json({ ...(await localReport()), canManage: staff.roles.includes("admin") }, { headers });
  } catch (e) {
    return failureResponse(e);
  }
}

// Info: (20261221 - Luphia) 驗證碼綁定登入者、作業、動作、原因及控制版本。瀏覽器沒有簽發接管憑證或開放寫入的權限。
export async function POST(req: Request) {
  try {
    const staff = await requireStaff("admin");
    const body = await bodyOf(req, true);
    const { action, revision, id, confirm } = body;
    const p = action === "connect" ? await pendingPair() : await activePair();
    check(p.side === "source" && id === p.id, "WRONG_ENVIRONMENT", 403);
    if (action === "connect")
      check(revision === 0 && p.rehearsalOnly && confirm === fingerprint(descriptor(p)), "PAIR_MISMATCH", 403);
    check(!p.rehearsalOnly || action !== "freeze", "REHEARSAL_ONLY", 403);
    check(
      typeof action === "string" &&
        ["connect", "preflight", "rehearse", "freeze", "retry", "cancel"].includes(action) &&
        typeof revision === "number" &&
        Number.isSafeInteger(revision),
      "INVALID_ACTION",
      400,
    );
    const detail = typeof body.reason === "string" ? body.reason.trim() : "";
    check(detail && detail.length <= 200 && !/[a-z0-9_-]{43}|[\u0000-\u001f]/i.test(detail), "REASON_REQUIRED", 400);
    check(action !== "freeze" || confirm === "cafeca.io", "CONFIRMATION_REQUIRED", 400);
    const context = { action, actor: staff.id, revision, detail };
    if (body.step === "challenge") {
      check(current(p).revision === revision, "STALE_REVISION", 409);
      return Response.json(challenge(p, context), { headers });
    }
    check(body.step === "approve", "INVALID_ACTION", 400);
    const credential = body.credential as DeviceAssertion;
    const proof = body.proof as Proof;
    const verified = assertion(p, context, proof, credential);
    check(matchStaff(staff, credential, verified), "INVALID_PASSKEY", 403);
    const update = change(action, staff.id, revision, proof.request, detail);
    if (action === "connect") {
      const s = commit(p, update, (v) => {
        requirePhase(v, "PREFLIGHT");
        v.reason = detail;
      });
      return Response.json(view(s), { status: 202, headers });
    }
    const s = await sourceAction(p, update, (task) => after(task), detail);
    return Response.json(view(s), { status: 202, headers });
  } catch (e) {
    return failureResponse(e);
  }
}

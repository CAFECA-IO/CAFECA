import { signatureLabels, type Step } from "@/lib/document";
import type { Proof } from "@/lib/authorization";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { authorityToday, documentCase, documentIndex, draftDocument, signDocument, viewDocument } from "@/server/documents";
import { loadAuthority } from "@/server/mandate";
import { handle, requireActor } from "@/server/session";
import { read, update } from "@/server/store";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export const GET = handle(async (req: Request) => {
  const actor = await requireActor(), s = await read();
  const q = new URL(req.url).searchParams;
  const id = q.get("id");
  if (!id) return Response.json(documentIndex(s, actor), { headers });
  const d = documentCase(s, actor, id);
  if (q.get("authority") === "1") {
    const m = d.manifest;
    insist(m.company && d.packet, "限已完成的企業文件", 409);
    const facts = await loadAuthority(s, m.company.company, m.author).catch(() => null);
    const current = await read(), when = Date.now();
    const status = authorityToday(current, documentCase(current, actor, id), facts, when);
    return Response.json({ status, when }, { headers });
  }
  if (q.get("download") === "1") {
    insist(d.packet, "尚未完成簽署", 409);
    return Response.json(d.packet, { headers: { ...headers, "Content-Disposition": 'attachment; filename="cafeca-' + id + '.json"' } });
  }
  return Response.json(viewDocument(s, d), { headers });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor(), origin = actionOrigin(req);
  const b = await actionBody(req, 384 * 1024);
  const previous = b.previous ?? "";
  if (b.op === "draft") {
    insist(typeof previous === "string", "版本錯誤");
    return Response.json(await update(s => draftDocument(s, actor, b.draft, previous)), { headers });
  }
  const id = b.id, step = b.op as Step;
  insist(typeof id === "string" && typeof step === "string" && Object.hasOwn(signatureLabels, step), "操作錯誤");
  const state = await read(), doc = documentCase(state, actor, id), m = doc.manifest;
  const next = viewDocument(state, doc).next;
  insist(step === "document.cancel" || (next?.actor === actor.address && next.step === step), "目前無法簽署", 409);
  const facts = m.company && step !== "document.cancel"
    ? await loadAuthority(state, m.company.company, m.author, step === "document.accept" ? m.counterparty : undefined) : undefined;
  return Response.json(await update(s => signDocument(s, actor, origin, id, step, b.proof as Proof, facts)), { headers });
});

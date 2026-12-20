import { randomBytes } from "crypto";
import { effectiveLevel } from "@/server/identity";
import { handle, HttpError, requireSession } from "@/server/session";
import { settleOrders } from "@/server/cards";
import { update } from "@/server/store";
import { writeAudit } from "@/server/audit";

/** Info: (20261207 - Luphia) 我的實體卡申請 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ orders: await settleOrders(me) });
});

/**
 * Info: (20261207 - Luphia)
 * 申請實體卡。費用之後以 Apple Pay、Google Pay、LINE Pay 支付（尚未開放，目前申請不收費）。
 * 只有完成 L2 實名驗證的身分可以申請；同時只能有一筆尚未綁定的申請。
 */
export const POST = handle(async () => {
  const me = await requireSession();
  // Info: (20261207 - Luphia) 以 v2 的有效等級為準：撤銷、暫停、簽章者失效的身分不能申請或綁定實體卡
  if ((await effectiveLevel(me)) < 2) throw new HttpError(403, "需先完成實名驗證（證件＋臉部影像）才能申請實體卡");
  if ((await settleOrders(me)).some((o) => !o.used)) throw new HttpError(409, "已有一筆處理中的申請");
  const id = randomBytes(16).toString("hex");
  await update((s) => {
    s.cardOrders[id] = { owner: me, txHash: "", amount: "0", paidAt: Date.now(), used: false };
  });
  await writeAudit({ who: `user:${me}`, action: "card.apply", id });
  return Response.json({ id });
});

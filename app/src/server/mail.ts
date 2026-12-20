import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { HttpError } from "./session";

/**
 * Info: (20261208 - Luphia)
 * 寄信（SMTP）：SMTP_URL 例 smtps://user:pass@smtp.example.com:465；MAIL_FROM 例 "CAFECA <no-reply@cafeca.io>"。
 * 未設定 SMTP_URL 時：開發環境把信件內容印在伺服器 log；正式環境回 503（不假裝寄出）。
 */

const g = globalThis as unknown as { cafecaMail?: { transport: Transporter; url: string } };

export const mailConfigured = () => !!process.env.SMTP_URL?.trim();

function transport(): Transporter {
  const url = process.env.SMTP_URL!.trim();
  if (!g.cafecaMail || g.cafecaMail.url !== url) g.cafecaMail = { transport: nodemailer.createTransport(url), url };
  return g.cafecaMail.transport;
}

export async function sendMail(m: { to: string; subject: string; text: string }): Promise<{ sent: boolean }> {
  if (!mailConfigured()) {
    if (process.env.NODE_ENV === "production") throw new HttpError(503, "Email 服務尚未設定，暫時無法寄信");
    console.info(`[mail:dev] to=${m.to} subject=${m.subject}\n${m.text}`);
    return { sent: false };
  }
  const footer = "\n\n—\nCAFECA 數位身分證\n這封信由系統自動寄出，請勿直接回覆。";
  await transport().sendMail({ from: process.env.MAIL_FROM?.trim() || "CAFECA <no-reply@cafeca.io>", to: m.to, subject: m.subject, text: m.text + footer });
  return { sent: true };
}

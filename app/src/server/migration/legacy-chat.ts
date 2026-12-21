import "server-only";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store";
import { check, validId } from "./model";

// Info: (20261221 - Luphia) 舊版 /api/chat/blob 只寫入 UUID v4 加上 .bin，大小上限包含密文額外空間。
export const chatDirectory = "chat-blobs";
const prefix = chatDirectory + "/";
const maxSize = 10 * 1024 * 1024 + 64;
export const validChatSize = (size: number) => Number.isSafeInteger(size) && size > 0 && size <= maxSize;

export function chatFileId(name: string) {
  if (!name.startsWith(prefix) || !name.endsWith(".bin")) return;
  const id = name.slice(prefix.length, -4);
  return validId(id) ? id : undefined;
}

const address = (v: unknown) => typeof v === "string" && /^0x[a-f0-9]{40}$/i.test(v);
const device = (v: unknown) => typeof v === "string" && /^0x[a-f0-9]{64}$/i.test(v);
const time = (v: number) => Number.isSafeInteger(v) && v > 0;
const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
const encryptedKinds = new Set(["text", "pay.request", "pay.receipt", "pay.transfer", "file", "location"]);

// Info: (20261221 - Luphia) 保留原訊息及每台裝置的信封。伺服器沒有舊版裝置私鑰，不能解開訊息推測附件對應關係。
export function validateLegacyChat(s: Store) {
  const seen = new Set<string>();
  for (const m of s.messages ?? []) {
    check(
      record(m) && typeof m.id === "string" && validId(m.id) && !seen.has(m.id) && address(m.to) && time(m.ts),
      "CHAT_MESSAGE_INVALID",
    );
    seen.add(m.id);
    if (m.from === "system") {
      check(
        (m.kind === "agent.intent" || m.kind === "system") && m.body !== undefined && !m.envelopes && !m.fromDevice,
        "CHAT_MESSAGE_INVALID",
      );
      continue;
    }
    check(
      address(m.from) &&
        encryptedKinds.has(m.kind) &&
        m.body === undefined &&
        (m.fromDevice === undefined || device(m.fromDevice)) &&
        m.envelopes &&
        record(m.envelopes) &&
        Object.keys(m.envelopes).length,
      "CHAT_MESSAGE_INVALID",
    );
    for (const [id, envelope] of Object.entries(m.envelopes)) {
      check(
        device(id) &&
          record(envelope) &&
          typeof envelope.iv === "string" &&
          /^0x[a-f0-9]{24}$/i.test(envelope.iv) &&
          typeof envelope.ct === "string" &&
          envelope.ct.length >= 34 &&
          envelope.ct.length % 2 === 0 &&
          /^0x[a-f0-9]+$/i.test(envelope.ct),
        "CHAT_MESSAGE_INVALID",
      );
    }
  }
  for (const [id, item] of Object.entries(s.chatBlobs ?? {})) {
    check(
      validId(id) &&
        record(item) &&
        address(item.from) &&
        address(item.to) &&
        time(item.createdAt) &&
        validChatSize(item.size),
      "CHAT_ATTACHMENT_INVALID",
    );
  }
}

// Info: (20261221 - Luphia) 只接受索引和密文一對一相符的快照。舊索引未保存密文摘要，另由快照清單逐檔計算並在還原時核對。
export function checkChatFiles(root: string, s: Store, files: ReadonlyMap<string, unknown>) {
  const blobs = s.chatBlobs ?? {};
  for (const [id, item] of Object.entries(blobs)) {
    const name = prefix + id + ".bin";
    check(files.has(name), "CHAT_ATTACHMENT_MISSING");
    check(lstatSync(join(root, name)).size === item.size, "CHAT_ATTACHMENT_SIZE");
  }
  for (const name of files.keys()) {
    if (!name.startsWith(prefix)) continue;
    const id = chatFileId(name);
    check(id && Object.hasOwn(blobs, id), "CHAT_ATTACHMENT_ORPHAN");
  }
}

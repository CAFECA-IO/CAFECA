import "server-only";
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Funding } from "@/lib/activation-funding";
import { planPin, type PilotPolicy } from "./pilot";
import { exact, hashOf, requireCondition } from "./trust";

export const fundingLedger = () => join(/*turbopackIgnore: true*/ process.cwd(), "funding-ledger");
export const claimFile = (p: PilotPolicy) => hashOf(["reward", p.chainId, p.genesis, p.mining?.sponsor.toLowerCase(), 0]) + ".json";

// Info: (20261228 - Luphia) 網站只讀領款紀錄。代付和補款互斥，未知或未結案時不能顯示付款 QR。
function readEntry(dir: string, name: string) {
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  requireCondition(folder && folder.isDirectory() && folder.uid === process.getuid?.() && !(folder.mode & 0o077), "LEDGER_REQUIRED");
  const path = join(dir, name);
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const fd = openSync(/*turbopackIgnore: true*/ path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    requireCondition(st.isFile() && st.nlink === 1 && st.size < 1024 && st.uid === folder.uid && !(st.mode & 0o077), "LEDGER_INVALID");
    const content = readFileSync(fd, "utf8");
    requireCondition(content.length === st.size, "LEDGER_INVALID");
    return content;
  } finally { closeSync(fd); }
}

type Marker = { action: "claimed"; hash: string } | { action: "transfer"; reason: "gas" | "ended" | "inactive" };

// Info: (20261228 - Luphia) 以固定的鏈、帳戶及工單識別一次性領款，更新試辦期限不能取得另一筆代付。
export function disposition(p: PilotPolicy, dir: string): Marker | null {
  const content = readEntry(dir, claimFile(p));
  if (content === null) return null;
  const row = JSON.parse(content);
  requireCondition(row?.pilot === planPin(p) && JSON.stringify(row) === content, "RECONCILE_REWARD");
  if (row.action === "claimed") {
    exact(row, "pilot action hash");
    requireCondition(typeof row.hash === "string" && /^0x[a-f0-9]{64}$/.test(row.hash), "RECONCILE_REWARD");
    return { action: "claimed", hash: row.hash };
  }
  exact(row, "pilot action reason");
  const reason = row.reason;
  requireCondition(row.action === "transfer" && (reason === "gas" || reason === "ended" || reason === "inactive"), "RECONCILE_REWARD");
  return { action: "transfer", reason };
}

export function visibleFunding(p: PilotPolicy, f: Funding, dir = fundingLedger()): Funding {
  if (!p.mining || f.state === "blocked") return f;
  const marker = disposition(p, dir);
  if (p.mining.claimed && (marker?.action !== "claimed" || marker.hash !== p.mining.claimed)) return { state: "blocked" };
  if (f.state === "ready") {
    if (marker?.action === "claimed") {
      const hash = marker.hash;
      const done = readEntry(dir, hash.slice(2) + ".confirmed");
      if (done !== JSON.stringify({ hash })) return { state: "blocked" };
    }
    return f;
  }
  if (f.state === "transfer") {
    if (marker?.action === "transfer" && (marker.reason === f.reason || f.reason === "ended")) return f;
    return { state: "blocked" };
  }
  if (marker && (marker.action !== "claimed" || f.state !== "claiming")) return { state: "blocked" };
  return f;
}

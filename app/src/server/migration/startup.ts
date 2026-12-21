import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureVolume, readControl, regular } from "./control";
import { check, issue, pairFor, paths, project, ticket, type Control } from "./model";
import { productionGate } from "./readiness";

// Info: (20261221 - Luphia) 由本機簽章過的控制卷決定資料目錄。任何外部傳入的目錄都不能選擇目前的寫入端。
export function mount(dir = paths()) {
  process.env.CAFECA_PROCESS_ID = ticket();
  delete process.env.CAFECA_MIGRATION_MOUNT;
  const s = readControl(dir);
  if (!s || s.side !== "target") return s;
  check(
    process.env.CALOUD_ENV === "production" &&
      process.env.CAFECA_MIGRATION_PROJECT === project &&
      process.env.CAFECA_BORG_NODE === "1",
    "WRONG_ENVIRONMENT",
  );
  if (["VERIFIED", "ROUTED", "OPENING", "ACTIVE", "COMPLETE", "RECOVERY_REQUIRED"].includes(s.phase)) {
    const marker = join(dir.original, ".migration-fence");
    check(regular(marker) && readFileSync(marker, "utf8") === s.id, "WRONG_VOLUME");
    ensureVolume(dir, s);
    if (["OPENING", "ACTIVE", "COMPLETE"].includes(s.phase)) productionGate();
    process.env.CAFECA_MIGRATION_MOUNT = s.id;
  }
  return s;
}

// Info: (20261221 - Luphia) Caloud 要等 app 通過健康檢查才會啟動節點。先以維護模式回應，節點就緒後再核對與開放。
export function resume(s: Control) {
  const run = async () => {
    try {
      const { openCandidate } = await import("./operator");
      await openCandidate(pairFor(), s);
      process.send?.("cafeca:reload-contracts");
    } catch (e) {
      const code = issue(e);
      if (["NODE_NOT_READY", "RPC_UNAVAILABLE", "RPC_INCOMPLETE"].includes(code) && readControl()?.revision === s.revision)
        setTimeout(run, 15_000).unref();
      else console.error("[migration] 維護模式", code);
    }
  };
  void run();
}

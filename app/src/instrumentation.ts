/**
 * Info: (20261207 - Luphia)
 * 伺服器啟動時的上線閘門：CAFECA_MODE=production 且有不允許的設定時，直接結束程序（見 src/server/mode.ts）。
 * 之後啟動背景工作：上鏈佇列（server/anchor）與鏈下金鑰目錄同步（server/passkey-auth）。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    (await import("./instrumentation-node")).checkLaunchGate();
    const migration = await import("./server/migration/startup");
    const state = migration.mount();
    await (await import("./server/contract-settings")).loadContractSettings();
    // Info: (20261220 - Luphia) Caloud 的一般驗證可能帶入正式環境變數，臨時容器不應同步或送出交易。
    if (process.env.CALOUD_ENV === "verify") return;
    await (await import("./server/federation/startup")).checkFederation();
    if (state?.phase === "OPENING") {
      migration.resume(state);
      return;
    }
    if ((await import("./server/migration/control")).frozen()) return;
    // Info: (20261207 - Luphia) 上鏈佇列與金鑰目錄同步（失敗不影響服務）
    (await import("./server/anchor/worker")).startBackgroundJobs();
    // Info: (20261210 - Luphia) Borg drone 的對話與警戒（BORG_ENABLED=1 才執行；ADR-15）
    (await import("./server/borg/worker")).startBorgWorker();
  }
}

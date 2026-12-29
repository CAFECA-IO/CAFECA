// Info: (20261229 - Luphia) 網站入口、正在顯示的頁面及已啟用的離線包必須是同一版。
export const build = document.querySelector<HTMLMetaElement>('meta[name="cafeca-build"]')?.content;
const versioned = build && location.search === "?v=" + build;

export function monitorInstallation(status: (value: string) => void) {
  if (location.protocol === "file:") return;
  const workers = navigator.serviceWorker;
  const url = new URL("./sw.js", location.href).href;
  const scope = new URL("./", location.href).href;
  let updated = false;
  let verified = false;
  let pending: AbortController | undefined;
  async function check(signal: AbortSignal) {
    if (!workers || !build) throw new Error("UNAVAILABLE");
    const current = await workers.getRegistration(scope);
    if (current?.scope !== scope || current.active?.scriptURL !== url) {
      await workers.register(url, { scope, updateViaCache: "none" });
    }
    const registration = await workers.ready;
    if (signal.aborted) return;
    const worker = registration.active;
    if (!worker || worker.scriptURL !== url || registration.scope !== scope) throw new Error("MISMATCH");

    // Info: (20261229 - Luphia) Chromium 在啟用完成前便可能觸發 controllerchange。等新快取確實接手，再查五個檔案。
    if (worker.state === "activating") {
      worker.addEventListener("statechange", refresh, { once: true, signal });
      return;
    }
    if (worker.state !== "activated" || worker !== workers.controller) return;
    const { port1, port2 } = new MessageChannel();
    signal.addEventListener("abort", () => port1.close(), { once: true });
    port1.onmessage = ({ data }) => {
      port1.close();
      if (signal.aborted || worker !== workers.controller) return;
      if (data?.status === "CACHED" && data.build === build) {
        verified = true;
        if (versioned && location.search === "?v=" + build) history.replaceState(null, "", location.pathname + location.hash);
        finish("離線可用");
        return;
      }
      // Info: (20261229 - Luphia) 前版只回 CACHED。已開啟的查驗不強制重載，避免中斷掃描或同意。
      if (data !== "CACHED" && data?.status !== "CACHED") return finish("尚未離線保存");
      if (verified || !versioned) return finish("重開以更新");
      if (!updated) {
        updated = true;
        status("更新離線工具");
        void registration.update().catch(() => { if (!signal.aborted) finish("尚未離線保存"); });
      }
    };
    worker.postMessage("CHECK", [port2]);
  }

  function finish(label: string) {
    pending?.abort();
    status(label);
  }
  function refresh() {
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    const fail = () => { if (!signal.aborted) finish("尚未離線保存"); };
    const timer = window.setTimeout(fail, 12000);
    signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    if (verified) status("檢查離線狀態");
    void check(signal).catch(fail);
  }
  workers?.addEventListener("controllerchange", refresh);
  refresh();
  return () => {
    pending?.abort();
    workers?.removeEventListener("controllerchange", refresh);
  };
}

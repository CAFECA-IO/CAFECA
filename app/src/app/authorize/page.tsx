import { CafecaTile } from "@/components/cafeca-logo";
import { preview, uriPrefix } from "@/server/federation/grants";
import { Approval } from "./approval";

export default async function Authorize({ searchParams }: PageProps<"/authorize">) {
  const p = await searchParams;
  const id = p.client_id;
  const uri = p.request_uri;
  const ref = typeof uri === "string" && uri.startsWith(uriPrefix) ? uri.slice(uriPrefix.length) : "";
  const clientId = typeof id === "string" ? id : "";
  const details = ref && clientId && Object.keys(p).length === 2
    ? await preview(ref, clientId).catch(() => null) : null;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-5 py-10">
      <header className="flex items-center gap-2 text-lg font-semibold">
        <CafecaTile className="size-8" /> CAFECA <span className="ml-auto text-sm font-normal text-ink-2">隱私登入</span>
      </header>
      {details ? <Approval {...details} requestRef={ref} clientId={clientId} /> : (
        <section className="space-y-3 rounded-2xl border border-line bg-surface p-6">
          <h1 className="text-xl font-bold">無法使用這個登入連結</h1>
          <p className="text-sm leading-relaxed text-ink-2">請回到原網站重新發起登入。連結可能已過期、已使用，或該機構目前無法使用這項服務。</p>
        </section>
      )}
    </main>
  );
}

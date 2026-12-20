import { connection } from "next/server";
import { TermsDoc } from "@/components/terms-doc";
import { TermsVersionBanner } from "@/components/terms-banner";
import { termsDocs, upcomingInfo } from "@/server/terms";

/** Info: (20261211 - Luphia) 隱私權告知：目前版本（依 TERMS_VERSION）；?v=<新版> 顯示已排定、尚未生效的新版，並在上方標示 */
export default async function Page({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  await connection();
  const { v } = await searchParams;
  const upcoming = await upcomingInfo();
  const showUpcoming = !!upcoming && v === upcoming.version;
  const d = await termsDocs(showUpcoming ? upcoming.version : undefined);
  return (
    <TermsDoc
      md={d.privacy}
      version={d.version}
      hash={d.hash}
      banner={upcoming && <TermsVersionBanner kind="privacy" upcoming={upcoming} viewing={showUpcoming ? "upcoming" : "current"} />}
    />
  );
}

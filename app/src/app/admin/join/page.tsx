"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Enrollment } from "@/components/admin-login";
import { Panel } from "@/components/ui";

export default function JoinPage() {
  const router = useRouter();
  return (
    <main className="mx-auto max-w-md space-y-4 px-5 py-16">
      <h1 className="text-2xl font-bold">管理後台</h1>
      <Panel><Enrollment invite onDone={() => router.replace("/admin")} /></Panel>
      <Link className="block text-center text-sm underline" href="/admin">返回登入</Link>
    </main>
  );
}

import { DEPLOYMENT } from "@/lib/config";
import { registrationMode } from "@/server/activation/private";
import { guarded } from "@/server/activation/trust";
import { read } from "@/server/store";
import Onboarding from "./onboarding";

// Info: (20261225 - Luphia) 僅傳可用操作給瀏覽器。註冊時仍須再次核對目前版本、同步與指定身分。
export default async function Start() {
  const mode = !DEPLOYMENT.deployed ? "closed" : !guarded() ? "open" :
    await read().then(registrationMode).catch(() => "closed" as const);
  return <Onboarding mode={mode} />;
}

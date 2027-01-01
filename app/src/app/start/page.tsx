import { registrationForPage } from "@/server/activation/private";
import Onboarding from "./onboarding";

// Info: (20261225 - Luphia) 僅傳可用操作給瀏覽器。註冊時仍須再次核對目前版本、同步與指定身分。
export default async function Start() {
  return <Onboarding mode={await registrationForPage()} />;
}

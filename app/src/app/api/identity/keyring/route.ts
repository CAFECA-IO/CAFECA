import { getAddress, isAddress } from "viem";
import { keyringFor } from "@/server/keyring-gen";
import { handle, HttpError } from "@/server/session";

/** Info: (20261211 - Luphia) GET ?address= → { keyring }：這個身分目前使用的 KeyringValidator（第一代或 ERC-7739 的 keyring2） */
export const GET = handle(async (req: Request) => {
  const a = new URL(req.url).searchParams.get("address") ?? "";
  if (!isAddress(a)) throw new HttpError(400, "地址錯誤");
  return Response.json({ keyring: await keyringFor(getAddress(a)) }, { headers: { "cache-control": "no-store" } });
});

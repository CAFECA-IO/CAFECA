import { encodeAbiParameters, getAddress, isAddress, keccak256, type Address, type Hex } from "viem";
import { keyringFor } from "@/server/keyring-gen";
import { KeyClass } from "@/lib/config";
import { keyringValidatorAbi } from "@/lib/contracts/abis";
import { publicClient } from "@/server/chain";
import { handle, HttpError } from "@/server/session";
import { read, update } from "@/server/store";
import { activeKeysOf } from "@/server/passkey-auth/identities";

/**
 * Info: (20261207 - Luphia)
 * 既有裝置同意加入後回填身分地址。不需信任呼叫者：伺服器查資料庫的身分金鑰（其次查鏈上），
 * 只有這把公鑰確實是該身分的裝置金鑰時才接受。
 */
export const POST = handle(async (req: Request) => {
  const b = (await req.json()) as { id: string; address: Address };
  if (!isAddress(b.address)) throw new HttpError(400, "地址格式錯誤");
  const p = (await read()).pairings[b.id];
  if (!p) throw new HttpError(404, "找不到配對請求");
  const keyId = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [p.qx as Hex, p.qy as Hex]));
  // Info: (20261207 - Luphia) 資料庫為準（第 3 階段）：已由既有裝置同意加入就成立；否則才查鏈上（只走鏈上流程的身分）
  const inDb = !!(await activeKeysOf(getAddress(b.address)))[keyId.toLowerCase()];
  if (!inDb) {
    const k = await publicClient
      .readContract({ address: await keyringFor(getAddress(b.address)), abi: keyringValidatorAbi, functionName: "getKey", args: [getAddress(b.address), keyId] })
      .catch(() => null);
    if (!k) throw new HttpError(503, "暫時無法確認這把金鑰，請稍後再試");
    if (k.keyClass !== KeyClass.DAILY) throw new HttpError(409, "這把金鑰尚未加入該身分");
  }
  await update((s) => {
    s.pairings[b.id].address = getAddress(b.address);
  });
  return Response.json({ ok: true });
});

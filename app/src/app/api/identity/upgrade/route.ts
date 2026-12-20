import { zeroAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { cafecaAccountAbi, keyringValidator2Abi, keyringValidatorAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { BURN_KEY, installCalls, migrateTokens, MODULE_TYPE_VALIDATOR, type UpgradeStatus } from "@/lib/upgrade";
import { writeAudit } from "@/server/audit";
import { publicClient } from "@/server/chain";
import { authorizeGuardian, guardianAddress, revokeLegacyGuardian } from "@/server/guardian";
import { forgetKeyringCheck, markKeyring2 } from "@/server/keyring-gen";
import { handle, HttpError, requireSession } from "@/server/session";
import { read } from "@/server/store";

/** Info: (20261211 - Luphia) GET → 安全性升級（ERC-7739）的進度；鏈上狀態為準 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json(await status(me), { headers: { "cache-control": "no-store" } });
});

/**
 * Info: (20261211 - Luphia)
 * POST { action: "guardian" }：第一代已封存後，撤銷第一代的平臺備援金鑰，回傳第二代的安裝授權（使用者以 keyring2 送出 setGuardian）。
 */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  if (b.action !== "guardian") throw new HttpError(400, "action 錯誤");
  const st = await status(me);
  if (st.stage !== "sealed") throw new HttpError(409, "請先完成升級的前幾個步驟");
  const tx = await revokeLegacyGuardian(me);
  if (tx) await writeAudit({ who: `user:${me}`, action: "identity.upgrade.guardian-revoke", tx });
  const rec = (await read()).kyc[me];
  if (!rec || rec.level < 2) return Response.json({ revoked: tx, install: null });
  const cur = await publicClient.readContract({ address: DEPLOYMENT.recovery2!, abi: recoveryValidatorAbi, functionName: "guardianOf", args: [me] });
  if (cur !== zeroAddress) return Response.json({ revoked: tx, install: null });
  const address = guardianAddress(me);
  return Response.json({ revoked: tx, install: { address, authoritySig: await authorizeGuardian(me, address) } });
});

async function status(me: Address): Promise<UpgradeStatus> {
  const base: UpgradeStatus = { available: false, stage: "unavailable", readyAt: null, recoveryInstalled: false, legacyDevices: [], legacyCards: [], guardian: "none", tokens: migrateTokens() };
  if (!DEPLOYMENT.keyring2 || !DEPLOYMENT.recovery2) return base;
  const id = (await read()).identities?.[me.toLowerCase()];
  if (id?.factoryKind === "v3") return { ...base, stage: "native" };
  const code = await publicClient.getCode({ address: me });
  // Info: (20261211 - Luphia) 錢包合約還沒上鏈（第一次鏈上操作才部署）：第一步的 UserOp 會帶 initCode，由原本的工廠部署（地址不變）後一併排程
  if (!code || code === "0x") return id ? { ...base, available: true, stage: "none", undeployed: true } : base;
  const [k2, legacy, rInstalled] = await Promise.all([
    publicClient.readContract({ address: DEPLOYMENT.keyring2, abi: keyringValidator2Abi, functionName: "accountState", args: [me] }),
    publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "accountState", args: [me] }),
    publicClient.readContract({ address: me, abi: cafecaAccountAbi, functionName: "isModuleInstalled", args: [MODULE_TYPE_VALIDATOR, DEPLOYMENT.recovery2, "0x"] }),
  ]);
  if (!legacy[2]) return base;
  const out: UpgradeStatus = { ...base, available: true, stage: "none", recoveryInstalled: rInstalled };
  if (k2[2]) {
    await markKeyring2(me);
    forgetKeyringCheck(me);
    const sealedOk = await publicClient.readContract({ address: DEPLOYMENT.keyring2, abi: keyringValidator2Abi, functionName: "legacySealed", args: [me] });
    const ids = await publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "keysOf", args: [me] });
    for (const kid of ids) {
      if (kid.toLowerCase() === BURN_KEY.keyId) continue;
      const k = await publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "getKey", args: [me, kid] });
      if (k.keyClass === 1) out.legacyDevices.push(kid as Hex);
      if (k.keyClass === 2) out.legacyCards.push(kid as Hex);
    }
    out.stage = sealedOk ? "sealed" : "installed";
    const [g1, g2] = await Promise.all([
      publicClient.readContract({ address: DEPLOYMENT.recovery, abi: recoveryValidatorAbi, functionName: "guardianOf", args: [me] }),
      publicClient.readContract({ address: DEPLOYMENT.recovery2, abi: recoveryValidatorAbi, functionName: "guardianOf", args: [me] }),
    ]);
    out.guardian = g1 !== zeroAddress ? "legacy" : g2 !== zeroAddress ? "moved" : "none";
    return out;
  }
  const { hashR, hashK } = installCalls(out.tokens);
  const [rR, rK] = await Promise.all(
    [hashR, hashK].map((h) => publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "scheduledAt", args: [h, me] })),
  );
  if (rK > 0 && (rR > 0 || rInstalled)) {
    const readyAt = Math.max(Number(rK), rInstalled ? 0 : Number(rR));
    const now = Number((await publicClient.getBlock()).timestamp);
    out.readyAt = readyAt * 1000;
    out.stage = now >= readyAt ? "ready" : "scheduled";
  }
  return out;
}

import "server-only";
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEPLOYMENT } from "@/lib/config";
import { recoveryValidatorAbi } from "@/lib/contracts/abis";
import { operatorTx, publicClient, signerOf } from "./chain";
import { env } from "./env";
import { keyringValidator2Abi } from "@/lib/contracts/abis";
import { recoveryFor } from "./keyring-gen";

/**
 * Info: (20260927 - Luphia)
 * 平台備援金鑰（測試網模擬 HSM）
 * - 每個帳戶一把獨立金鑰：由種子＋帳戶地址衍生，單一金鑰外洩只影響一個帳戶
 * - 正式版：金鑰在 HSM 內產生、不可匯出；簽署需通過重新 KYC 與雙人覆核，並寫入稽核紀錄
 */
function guardianKey(account: Address, generation = 0): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
      [env.guardianSeed(), account, BigInt(generation)],
    ),
  );
}

export function guardianAddress(account: Address, generation = 0): Address {
  return privateKeyToAccount(guardianKey(account, generation)).address;
}

export function guardianSigner(account: Address, generation = 0) {
  return signerOf(guardianKey(account, generation));
}

/** Info: (20260927 - Luphia) 平台根金鑰（離線）授權：把這把備援金鑰安裝到帳戶 */
export async function authorizeGuardian(account: Address, guardian: Address) {
  const recovery = await recoveryFor(account);
  const st = await publicClient.readContract({
    address: recovery,
    abi: recoveryValidatorAbi,
    functionName: "state",
    args: [account],
  });
  const digest = await publicClient.readContract({
    address: recovery,
    abi: recoveryValidatorAbi,
    functionName: "guardianDigest",
    args: [account, guardian, st[3]],
  });
  return signerOf(env.guardianRootKey()).sign({ hash: digest });
}

export async function currentGuardian(account: Address): Promise<Address> {
  return publicClient.readContract({
    address: await recoveryFor(account),
    abi: recoveryValidatorAbi,
    functionName: "guardianOf",
    args: [account],
  });
}

/**
 * Info: (20261211 - Luphia)
 * ERC-7739 遷移：第一代已封存後，撤銷第一代 RecoveryValidator 的備援金鑰（平台根金鑰授權 rotateGuardian → 0），
 * 避免舊的恢復流程把裝置金鑰加回第一代。備援金鑰之後改裝在第二代（/api/kyc/guardian）。
 * 第一代沒有備援金鑰、或尚未封存時不做任何事。
 */
export async function revokeLegacyGuardian(account: Address): Promise<Hex | null> {
  if (!DEPLOYMENT.keyring2) return null;
  const sealedOk = await publicClient.readContract({ address: DEPLOYMENT.keyring2, abi: keyringValidator2Abi, functionName: "legacySealed", args: [account] });
  const inited = await publicClient.readContract({ address: DEPLOYMENT.keyring2, abi: keyringValidator2Abi, functionName: "accountState", args: [account] });
  if (!sealedOk || !inited[2]) return null;
  const old = await publicClient.readContract({ address: DEPLOYMENT.recovery, abi: recoveryValidatorAbi, functionName: "guardianOf", args: [account] });
  if (old === "0x0000000000000000000000000000000000000000") return null;
  const st = await publicClient.readContract({ address: DEPLOYMENT.recovery, abi: recoveryValidatorAbi, functionName: "state", args: [account] });
  const zero = "0x0000000000000000000000000000000000000000" as Address;
  const digest = await publicClient.readContract({ address: DEPLOYMENT.recovery, abi: recoveryValidatorAbi, functionName: "guardianDigest", args: [account, zero, st[3]] });
  const sig = await signerOf(env.guardianRootKey()).sign({ hash: digest });
  const rc = await operatorTx({ address: DEPLOYMENT.recovery, abi: recoveryValidatorAbi, functionName: "rotateGuardian", args: [account, zero, sig] } as never);
  return rc.transactionHash;
}

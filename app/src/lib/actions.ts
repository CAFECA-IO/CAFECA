"use client";

import { encodeFunctionData, erc20Abi, keccak256, toHex, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "./config";
import { channelManagerAbi, keyringValidatorAbi } from "./contracts/abis";
import { approveKeyChange, identityMe, publicClient, smartSigner, submitOp, type CardConfirm, type LocalWallet } from "./client";
import { execBatch, execCall } from "./userop";

/** 以權限矩陣自動選擇簽署方式並送出主帳戶 UserOp */
export async function runOp(wallet: LocalWallet, callData: Hex, confirmOnCard: CardConfirm) {
  const { signer, needs } = await smartSigner(wallet.address, callData, wallet.passkeys, confirmOnCard);
  const res = await submitOp({ sender: wallet.address, validator: DEPLOYMENT.keyring, callData, signer });
  return { ...res, needs };
}

/**
 * 新增裝置金鑰（docs/identity-continuity-plan.md 第 3 階段）：
 * 1. 資料庫為準：此裝置的 Passkey 簽署同意，伺服器鏈下驗證後立即生效（新裝置馬上能登入，不需要區塊鏈）。
 * 2. 錢包合約同步：接著送出 addDailyKey；區塊鏈異常時保留為「待同步」，之後在安全頁補送。
 * 持有實體卡的身分（或尚未在資料庫登記的舊身分）維持只走鏈上流程。
 */
export async function addDeviceKey(
  wallet: LocalWallet,
  key: { keyId: Hex; qx: Hex; qy: Hex; rpIdHash: Hex; label?: string; credentialId?: string },
  confirmOnCard: CardConfirm,
): Promise<{ db: boolean; txHash?: Hex; chainError?: string }> {
  const me = await identityMe().catch(() => null);
  let db = false;
  if (me?.registered && !me.keys.some((k) => k.keyClass === 2)) {
    await approveKeyChange(wallet, "add", key.keyId, { qx: key.qx, qy: key.qy, rpIdHash: key.rpIdHash, label: key.label, credentialId: key.credentialId });
    db = true;
  }
  try {
    return { db, txHash: await syncAddKey(wallet, key, confirmOnCard) };
  } catch (e) {
    if (!db) throw e;
    return { db, chainError: e instanceof Error ? e.message : String(e) };
  }
}

/** 移除裝置金鑰：資料庫立即失效；鏈上有這把金鑰時接著送出 removeKey（失敗則保留為待同步） */
export async function removeDeviceKey(
  wallet: LocalWallet,
  key: { keyId: Hex; onChain: boolean },
  confirmOnCard: CardConfirm,
): Promise<{ db: boolean; txHash?: Hex; chainError?: string }> {
  const me = await identityMe().catch(() => null);
  let db = false;
  if (me?.registered && !me.keys.some((k) => k.keyClass === 2)) {
    await approveKeyChange(wallet, "remove", key.keyId);
    db = true;
  }
  if (!key.onChain) return { db };
  try {
    return { db, txHash: await syncRemoveKey(wallet, key.keyId, confirmOnCard) };
  } catch (e) {
    if (!db) throw e;
    return { db, chainError: e instanceof Error ? e.message : String(e) };
  }
}

/** 把資料庫已有的裝置金鑰同步到錢包合約（鏈上已有就略過） */
export async function syncAddKey(wallet: LocalWallet, key: { keyId: Hex; qx: Hex; qy: Hex; rpIdHash: Hex }, confirmOnCard: CardConfirm): Promise<Hex | undefined> {
  if (await keyOnChain(wallet.address, key.keyId)) return undefined;
  const call = execCall(DEPLOYMENT.keyring, encodeFunctionData({ abi: keyringValidatorAbi, functionName: "addDailyKey", args: [key.qx, key.qy, key.rpIdHash] }));
  return (await runOp(wallet, call, confirmOnCard)).txHash;
}

/** 把資料庫已移除的裝置金鑰從錢包合約移除（鏈上已沒有就略過） */
export async function syncRemoveKey(wallet: LocalWallet, keyId: Hex, confirmOnCard: CardConfirm): Promise<Hex | undefined> {
  if (!(await keyOnChain(wallet.address, keyId))) return undefined;
  const call = execCall(DEPLOYMENT.keyring, encodeFunctionData({ abi: keyringValidatorAbi, functionName: "removeKey", args: [keyId] }));
  return (await runOp(wallet, call, confirmOnCard)).txHash;
}

async function keyOnChain(account: Address, keyId: Hex): Promise<boolean> {
  const code = await publicClient.getCode({ address: account });
  if (!code || code === "0x") return false;
  const k = await publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "getKey", args: [account, keyId] });
  return k.keyClass !== 0;
}

export type Policy = {
  token: Address;
  perTxLimit: bigint;
  dailyLimit: bigint;
  confirmThreshold: bigint;
  validUntil: number;
  settlement: Address;
};

/** 建立支出通道並撥款（同一筆 batch：通道地址可事先由 CREATE2 算出） */
export async function createChannelWithFunding(
  wallet: LocalWallet,
  p: { channelType: number; operator: Address; policy: Policy; salt: Hex; funding: bigint },
  confirmOnCard: CardConfirm,
) {
  const channel = await publicClient.readContract({
    address: DEPLOYMENT.channelManager,
    abi: channelManagerAbi,
    functionName: "channelAddress",
    args: [wallet.address, p.salt],
  });
  const create = encodeFunctionData({
    abi: channelManagerAbi,
    functionName: "createChannel",
    args: [p.channelType, p.operator, p.policy, p.salt],
  });
  const execs = [{ target: DEPLOYMENT.channelManager, value: 0n, data: create }];
  if (p.funding > 0n) {
    execs.push({
      target: DEPLOYMENT.twdc,
      value: 0n,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [channel, p.funding] }),
    });
  }
  const res = await runOp(wallet, execBatch(execs), confirmOnCard);
  return { ...res, channel };
}

export function transferCall(to: Address, amount: bigint): Hex {
  return execCall(DEPLOYMENT.twdc, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }));
}

export function randomSalt(tag: string): Hex {
  return keccak256(toHex(`${tag}|${Date.now()}|${Math.random()}`));
}

// ───────────────────────── 本機排程紀錄（Scheduled 事件不含 payload） ─────────────────────────

export type LocalSchedule = { hash: Hex; action: number; payload: Hex; label: string; readyAt: number; account: Address };
const SK = "cafeca.schedules.v1";

export function loadSchedules(account: Address): LocalSchedule[] {
  try {
    return (JSON.parse(localStorage.getItem(SK) ?? "[]") as LocalSchedule[]).filter((s) => s.account === account);
  } catch {
    return [];
  }
}

export function saveSchedule(s: LocalSchedule) {
  try {
    const all = JSON.parse(localStorage.getItem(SK) ?? "[]") as LocalSchedule[];
    localStorage.setItem(SK, JSON.stringify([s, ...all.filter((x) => x.hash !== s.hash)]));
  } catch {
    /* ignore */
  }
}

export function removeSchedule(hash: Hex) {
  try {
    const all = JSON.parse(localStorage.getItem(SK) ?? "[]") as LocalSchedule[];
    localStorage.setItem(SK, JSON.stringify(all.filter((x) => x.hash !== hash)));
  } catch {
    /* ignore */
  }
}

export async function scheduledReadyAt(account: Address, hash: Hex): Promise<number> {
  return publicClient.readContract({
    address: DEPLOYMENT.keyring,
    abi: keyringValidatorAbi,
    functionName: "scheduledAt",
    args: [hash, account],
  });
}

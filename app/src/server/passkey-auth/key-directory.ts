import "server-only";
import type { Address, Hex } from "viem";
import { deploymentTag } from "@/lib/config";
import { read, update, type DirectoryKey, type Store } from "../store";

/**
 * Info: (20261220 - Luphia)
 * 目錄是否屬於目前的部署。只比對 keyring 地址不夠：鏈重置後 chainId 與 CREATE3 地址都不變，
 * 所以以 deploymentTag（chainId、startBlock、創世區塊、keyring、keyring2）區分。
 */
export function isCurrentDirectory(s: Store): boolean {
  return s.keyDirectoryDeployment === deploymentTag();
}

/** Info: (20261214 - Luphia) 目前部署的金鑰目錄；目錄是另一個部署留下的（換鏈、鏈重置或重新部署）就視為空的 */
export function directoryOf(s: Store): Record<string, Record<string, DirectoryKey>> {
  return isCurrentDirectory(s) ? (s.keyDirectory ?? {}) : {};
}

/** Info: (20261214 - Luphia) 目錄屬於其他部署時清空，並作廢同步進度（由 key-sync 從 startBlock 重新同步） */
export function ensureCurrent(s: Store) {
  if (!isCurrentDirectory(s)) {
    s.keyDirectory = {};
    s.keyDirectoryDeployment = deploymentTag();
    delete s.keyDirectoryKeyring;
    delete s.keyDirectorySync;
  }
}

/**
 * Info: (20261207 - Luphia)
 * 裝置金鑰目錄（鏈下）。只讀寫本機資料，不碰區塊鏈；
 * 由 key-sync.ts 從 KeyringValidator 同步進來。
 */

export async function getDirectoryKey(account: Address, keyId: Hex): Promise<DirectoryKey | null> {
  return directoryOf(await read())[account.toLowerCase()]?.[keyId.toLowerCase()] ?? null;
}

export async function keysOfAccount(account: Address): Promise<Record<string, DirectoryKey>> {
  return directoryOf(await read())[account.toLowerCase()] ?? {};
}

export async function putDirectoryKey(account: Address, keyId: Hex, k: Omit<DirectoryKey, "syncedAt">) {
  await update((s) => {
    ensureCurrent(s);
    s.keyDirectory ??= {};
    const a = (s.keyDirectory[account.toLowerCase()] ??= {});
    a[keyId.toLowerCase()] = { ...k, syncedAt: Date.now() };
  });
}

export async function removeDirectoryKey(account: Address, keyId?: Hex) {
  await update((s) => {
    ensureCurrent(s);
    const a = s.keyDirectory?.[account.toLowerCase()];
    if (!a) return;
    if (keyId) delete a[keyId.toLowerCase()];
    else delete s.keyDirectory![account.toLowerCase()];
  });
}

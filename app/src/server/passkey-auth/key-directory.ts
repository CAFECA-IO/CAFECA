import "server-only";
import type { Address, Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { read, update, type DirectoryKey, type Store } from "../store";

const currentKeyring = () => (DEPLOYMENT.keyring ?? "").toLowerCase();

/** 目前部署的金鑰目錄；目錄是另一個 KeyringValidator 留下的（換鏈或重新部署）就視為空的 */
export function directoryOf(s: Store): Record<string, Record<string, DirectoryKey>> {
  return s.keyDirectoryKeyring === currentKeyring() ? (s.keyDirectory ?? {}) : {};
}

function ensureCurrent(s: Store) {
  if (s.keyDirectoryKeyring !== currentKeyring()) {
    s.keyDirectory = {};
    s.keyDirectoryKeyring = currentKeyring();
    delete s.keyDirectorySync;
  }
}

/**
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

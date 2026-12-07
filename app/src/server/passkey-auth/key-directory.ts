import "server-only";
import type { Address, Hex } from "viem";
import { read, update, type DirectoryKey } from "../store";

/**
 * 裝置金鑰目錄（鏈下）。只讀寫本機資料，不碰區塊鏈；
 * 由 key-sync.ts 從 KeyringValidator 同步進來。
 */

export async function getDirectoryKey(account: Address, keyId: Hex): Promise<DirectoryKey | null> {
  const s = await read();
  return s.keyDirectory?.[account.toLowerCase()]?.[keyId.toLowerCase()] ?? null;
}

export async function keysOfAccount(account: Address): Promise<Record<string, DirectoryKey>> {
  const s = await read();
  return s.keyDirectory?.[account.toLowerCase()] ?? {};
}

export async function putDirectoryKey(account: Address, keyId: Hex, k: Omit<DirectoryKey, "syncedAt">) {
  await update((s) => {
    s.keyDirectory ??= {};
    const a = (s.keyDirectory[account.toLowerCase()] ??= {});
    a[keyId.toLowerCase()] = { ...k, syncedAt: Date.now() };
  });
}

export async function removeDirectoryKey(account: Address, keyId?: Hex) {
  await update((s) => {
    const a = s.keyDirectory?.[account.toLowerCase()];
    if (!a) return;
    if (keyId) delete a[keyId.toLowerCase()];
    else delete s.keyDirectory![account.toLowerCase()];
  });
}

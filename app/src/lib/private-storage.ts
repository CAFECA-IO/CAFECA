"use client";

import type { DeviceKeys } from "./private-text";

function openVault() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("cafeca-private-v1", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("devices");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error("瀏覽器無法保存裝置金鑰"));
  });
}

export type LocalDevice = { keys: DeviceKeys; pins: Record<string, string> };
export async function localDevice(account: string, next?: LocalDevice | null) {
  const db = await openVault();
  const key = location.origin + "|" + account.toLowerCase();
  try {
    return await new Promise<LocalDevice | undefined>((resolve, reject) => {
      const tx = db.transaction("devices", next === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("devices");
      if (next === null) store.delete(key);
      else if (next) store.put(next, key);
      const request = store.get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(new Error("未能保存裝置，請確認此瀏覽器允許儲存資料"));
    });
  } finally { db.close(); }
}

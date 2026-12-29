import { type Application } from "./enrollment";
import { type Fact, ProofError, enc, ensure, random } from "./profile";
import { type Locked } from "./protection";
import { type Anchor, type Source } from "./trust";

export type TrustEntry = Anchor & Pick<Source, "pin" | "name" | "sample" | "issued" | "expires">;
export type Stock = { id: string; pin: string; fact: Fact; validUntil: number };
export type Local = {
  revision: string;
  trusted: TrustEntry[];
  wallet?: Locked;
  pending?: { application: Application; pin: string; fact: Fact; expires: number };
  stock: Stock[];
  issuer?: { sealed: Locked; bulletin: Source["bulletin"]; name: string; pin: string; issued: number };
};
type Entry = { state: Local; lastSeen: number };
const storeName = "offline";
const key = "v1";
const checkpoint = "v1-checkpoint";

export function blank(): Local {
  return { revision: "first", trusted: [], stock: [] };
}

// Info: (20261229 - Luphia) 只把整分鐘的裝置時間用作時鐘回退檢查，不儲存查驗方、請求、出示歷程或原始回應。
export function clockWatermark(previous: number, now: number) {
  ensure(now >= previous, "clock");
  return Math.floor(now / 60000) * 60000;
}
export function transition(current: Local, previous: Local, changes: Partial<Local>) {
  ensure(current.revision === previous.revision, "used");
  return { ...current, ...changes, revision: enc(random(16)) };
}

async function withStore(change?: (current: Local) => Local): Promise<Local> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("cafeca.offline.proofs", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new ProofError("storage"));
  });
  try {
    return await new Promise<Local>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite", { durability: "strict" });
      const store = tx.objectStore(storeName);
      // Info: (20261229 - Luphia) 另一筆紀錄只保留最後版本及時間，偵測單獨還原舊庫存或狀態。整個瀏覽器一併倒退仍無法偵測。
      const mark = store.get(checkpoint);
      const get = store.get(key);
      let state: Local;
      tx.oncomplete = () => resolve(state);
      tx.onabort = () => reject(new ProofError("storage"));
      get.onsuccess = () => {
        try {
          const stored: Entry | undefined = get.result;
          const previous = mark.result;
          if (stored || previous) {
            ensure(stored && previous && stored.state.revision === previous.revision &&
              stored.lastSeen === previous.lastSeen, "rollback");
          }
          const entry = stored ?? { state: blank(), lastSeen: 0 };
          const lastSeen = clockWatermark(entry.lastSeen, Date.now());
          state = change ? change(entry.state) : entry.state;
          if (change || lastSeen !== entry.lastSeen) {
            store.put({ state, lastSeen } satisfies Entry, key);
            store.put({ revision: state.revision, lastSeen }, checkpoint);
          }
        } catch (err) {
          reject(err);
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export const loadLocal = () => withStore();
export const commitLocal = (previous: Local, changes: Partial<Local>) =>
  withStore(current => transition(current, previous, changes));
export const sourceIn = (state: Local, pin: string) => state.trusted.find(row => row.pin === pin && row.allowed.length);

export async function stillCurrent(state: Local) {
  ensure((await loadLocal()).revision === state.revision, "used");
}

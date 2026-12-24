import "server-only";
import { getAddress } from "viem";
import { closing } from "./access";
import type { Store } from "./store";

// Info: (20261224 - Luphia) 只接受雙方同意的個人聯絡人。同在群組或與代理連結不構成私人通訊及文件邀請的授權。
export function directContact(s: Store, left: string, right: string) {
  const a = left.toLowerCase(), b = right.toLowerCase();
  const c = s.chatContacts?.[[a, b].sort().join("|")];
  return a !== b && !!c && c.source === "invite" && ((c.a === a && c.b === b) || (c.a === b && c.b === a)) &&
    [a, b].every(key => s.identities?.[key] && !s.identities[key].closedAt && !closing(s, key) && !s.entities?.[key]) &&
    !s.chatBlocks?.[a]?.[b] && !s.chatBlocks?.[b]?.[a];
}

export function directPeers(s: Store, account: string) {
  const key = account.toLowerCase();
  return Object.values(s.chatContacts ?? {}).filter(c => c.a === key || c.b === key)
    .map(c => c.a === key ? c.b : c.a).filter(peer => directContact(s, key, peer))
    .map(peer => ({ address: getAddress(peer), label: s.profiles[getAddress(peer)]?.handle ?? s.profiles[peer]?.handle ?? "" }));
}

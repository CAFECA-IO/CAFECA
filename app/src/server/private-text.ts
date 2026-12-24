import "server-only";
import { getAddress, isAddress, type Hex } from "viem";
import type { Proof } from "@/lib/authorization";
import {
  channelId, deviceId, trustFields, validateDevice, verifyParcel, type Delivery, type Endpoint, type PrivateIndex, type PublicDevice,
} from "@/lib/private-text";
import { checkSession, opaqueId, removePrivateDevice, usableKey, type Actor } from "./access";
import { insist, takeAction } from "./authorization";
import { directContact, directPeers } from "./contacts";
import { pairKey } from "./chat-invites";
import type { Store } from "./store";

export type PrivateDevice = { endpoint: Endpoint; keyId: Hex; at: number };
export type PrivateRoom = {
  id: string; members: string[]; channel: string; approvals: Record<string, number>; messages: Delivery[];
};
const week = 7 * 86400_000;
function active(s: Store, account: string) {
  const d = s.privateDevices?.[account.toLowerCase()];
  return d && usableKey(s, account, d.keyId) ? d : null;
}

export function privateIndex(s: Store, a: Actor): PrivateIndex {
  checkSession(s, a);
  const key = a.address.toLowerCase();
  const device = active(s, key), me = device?.endpoint ?? null;
  const local = device?.keyId === a.keyId;
  const peers = directPeers(s, key).map(peer => {
    const other = peer.address.toLowerCase();
    const endpoint = active(s, other)?.endpoint ?? null;
    const r = s.privateRooms?.[pairKey(key, other)];
    const trusted = !!(local && me && endpoint && r && r.channel === channelId(me, endpoint) && r.approvals[key]);
    return { ...peer, endpoint, trusted, room: trusted && r?.approvals[other] ? r.id : null };
  });
  return { me, local, peers };
}

export async function registerPrivateDevice(s: Store, a: Actor, origin: string, device: PublicDevice, proof: Proof) {
  checkSession(s, a);
  try { await validateDevice(device); } catch { insist(false, "通訊公鑰無效"); }
  const key = a.address.toLowerCase();
  const devices = s.privateDevices ??= {};
  insist(s.identities?.[key] && !s.entities?.[key] && !devices[key], "請先移除原通訊裝置", 409);
  insist(!Object.values(devices).some(v => deviceId(v.endpoint.device) === deviceId(device)), "這組裝置金鑰無法使用", 409);
  takeAction(s, a, origin, "private.enroll", { device: deviceId(device) }, proof);
  devices[key] = { endpoint: { ref: opaqueId(), account: a.address, device }, keyId: a.keyId, at: Date.now() };
}

export function retirePrivateDevice(s: Store, a: Actor, origin: string, proof: Proof) {
  const d = s.privateDevices?.[a.address.toLowerCase()];
  insist(d, "沒有已登記的通訊裝置", 409);
  takeAction(s, a, origin, "private.remove", { ref: d.endpoint.ref }, proof);
  removePrivateDevice(s, a.address);
}

function pair(s: Store, a: Actor, peer: string) {
  checkSession(s, a);
  insist(typeof peer === "string" && isAddress(peer) && directContact(s, a.address, peer), "請先確認雙方聯絡關係", 403);
  const key = a.address.toLowerCase(), other = peer.toLowerCase();
  const mine = active(s, key), theirs = active(s, other);
  insist(mine && mine.keyId === a.keyId && theirs, "通訊裝置未就緒或已失效", 409);
  const me = mine.endpoint, endpoint = theirs.endpoint;
  const channel = channelId(me, endpoint), id = pairKey(key, other);
  return { me, endpoint, key, other, channel, id };
}

export function trustPrivatePeer(s: Store, a: Actor, origin: string, peer: string, proof: Proof) {
  const { me, endpoint, id, key, other, channel } = pair(s, a, peer);
  const rooms = s.privateRooms ??= {};
  let r = rooms[id];
  if (!r || r.channel !== channel) r = { id: opaqueId(), members: [key, other], channel, approvals: {}, messages: [] };
  takeAction(s, a, origin, "private.trust", trustFields(me, endpoint), proof);
  r.approvals[key] = Date.now();
  rooms[id] = r;
}

export function blockPrivatePeer(s: Store, a: Actor, origin: string, peer: string, proof: Proof) {
  insist(typeof peer === "string" && isAddress(peer) && directContact(s, a.address, peer), "無法封鎖此聯絡人", 409);
  takeAction(s, a, origin, "private.block", { peer: getAddress(peer) }, proof);
  const key = a.address.toLowerCase(), other = peer.toLowerCase();
  ((s.chatBlocks ??= {})[key] ??= {})[other] = Date.now();
  if (s.privateRooms) delete s.privateRooms[pairKey(key, other)];
  for (const i of Object.values(s.chatInvites ?? {})) {
    if (i.kind === "user" && pairKey(i.from, i.to) === pairKey(key, other) && i.status === "pending") {
      i.status = "cancelled";
      i.respondedAt = Date.now();
    }
  }
}

function conversation(s: Store, a: Actor, peer: string, room: string) {
  const p = pair(s, a, peer);
  const r = s.privateRooms?.[p.id];
  insist(r && r.id === room && r.channel === p.channel && r.approvals[p.key] && r.approvals[p.other],
    "裝置或聯絡關係已變更，請重新確認雙方安全碼", 403);
  return { ...p, r };
}

export function deliveries(s: Store, a: Actor, peer: string, room: string) {
  const { r } = conversation(s, a, peer, room);
  return r.messages.filter(m => m.at > Date.now() - week);
}

export function prunePrivate(s: Store, now = Date.now()) {
  for (const row of Object.values(s.privateRooms ?? {})) row.messages = row.messages.filter(m => m.at > now - week);
}

export async function relayPrivate(s: Store, a: Actor, peer: string, room: string, signed: string) {
  const { r, me, endpoint } = conversation(s, a, peer, room);
  let payload;
  try { payload = await verifyParcel(me, endpoint, room, signed); } catch { insist(false, "無效的裝置簽章或訊息格式", 403); }
  const now = Date.now();
  checkSession(s, a, now);
  insist(Math.abs(now - payload.sent) <= 120000, "傳送已逾時，請確認裝置時間", 409);
  prunePrivate(s, now);
  insist(!r.messages.some(m => m.id === payload.id), "訊息已送達", 409);
  insist(r.messages.filter(m => m.at > now - 240_000).length < 60, "訊息太頻繁，請稍後再試", 429);
  r.messages.push({ id: payload.id, at: now, signed, sender: me.ref });
  r.messages = r.messages.slice(-100);
  return payload.id;
}

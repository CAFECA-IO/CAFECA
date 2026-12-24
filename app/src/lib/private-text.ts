import { base64url, compactVerify, CompactSign, GeneralEncrypt, generalDecrypt, type GeneralJWE } from "jose";
import { fingerprint } from "./authorization";

type PublicKey = { kty: "EC"; crv: "P-256"; x: string; y: string };
export type PublicDevice = { sign: PublicKey; encrypt: PublicKey };
export type DeviceKeys = { public: PublicDevice; sign: CryptoKey; decrypt: CryptoKey };
export type Endpoint = { device: PublicDevice; ref: string; account: string };
export type PrivatePeer = { address: string; label: string; endpoint: Endpoint | null; trusted: boolean; room: string | null };
export type PrivateIndex = { me: Endpoint | null; local: boolean; peers: PrivatePeer[] };
export type Delivery = { sender: string; signed: string; at: number; id: string };
type Parcel = { channel: string; id: string; sent: number; jwe: GeneralJWE };

const senderAlgorithm = "ES256", wrap = "ECDH-ES+A256KW", enc = "A256GCM";
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
const invalid = "無法驗證私人訊息或裝置，請重新核對安全碼";
function ensure(value: unknown): asserts value {
  if (!value) throw new Error(invalid);
}

function exact(o: unknown, keys: string) {
  return !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join(",") === keys;
}

function onlyPoint(k: JsonWebKey): PublicKey {
  ensure(k && k.kty === "EC" && k.crv === "P-256" && typeof k.x === "string" && typeof k.y === "string"
    && /^[\w-]{43}$/.test(k.x) && /^[\w-]{43}$/.test(k.y) && !k.d);
  return { kty: "EC", crv: "P-256", x: k.x, y: k.y };
}

function importPoint(k: PublicKey, use: "ECDH" | "ECDSA") {
  ensure(exact(k, "crv,kty,x,y"));
  return crypto.subtle.importKey("jwk", onlyPoint(k), { name: use, namedCurve: "P-256" }, true, use === "ECDH" ? [] : ["verify"]);
}
export async function validateDevice(device: PublicDevice) {
  ensure(exact(device, "encrypt,sign") && (device.encrypt.x !== device.sign.x || device.encrypt.y !== device.sign.y));
  await Promise.all([importPoint(device.encrypt, "ECDH"), importPoint(device.sign, "ECDSA")]);
}

export async function createPrivateDevice(): Promise<DeviceKeys> {
  const sign = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const encrypt = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const pub = { sign: onlyPoint(await crypto.subtle.exportKey("jwk", sign.publicKey)),
    encrypt: onlyPoint(await crypto.subtle.exportKey("jwk", encrypt.publicKey)) };
  return { public: pub, sign: sign.privateKey, decrypt: encrypt.privateKey };
}

export const deviceId = (v: PublicDevice) => fingerprint(["CAFECA private device v1", onlyPoint(v.sign), onlyPoint(v.encrypt)]);
export function channelId(a: Endpoint, b: Endpoint) {
  ensure(a.account.toLowerCase() !== b.account.toLowerCase() && deviceId(a.device) !== deviceId(b.device));
  const ends = [a, b].map(e => [e.account.toLowerCase(), e.ref, deviceId(e.device)]).sort(([x], [y]) => x < y ? -1 : 1);
  return fingerprint(["CAFECA private text v1", ends]);
}

export const safetyCode = (a: Endpoint, b: Endpoint) => channelId(a, b).slice(2).toUpperCase().match(/.{8}/g)!.join(" ");
export function trustFields(me: Endpoint, peer: Endpoint) {
  return { ref: me.ref, peer: peer.account, channel: channelId(me, peer) };
}

// Info: (20261224 - Luphia) 同一份 JWE 給兩台已核對的裝置，以獨立的裝置簽章保護整份收件名單及密文。
export async function sealText(keys: DeviceKeys, me: Endpoint, peer: Endpoint, room: string, text: string) {
  ensure(deviceId(keys.public) === deviceId(me.device));
  const channel = fingerprint([channelId(me, peer), room]), id = crypto.randomUUID(), sent = Date.now();
  const bytes = encoder.encode(text);
  if (!text.trim() || bytes.length > 4096 || decoder.decode(bytes) !== text) throw new Error("請輸入 4096 位元組內的文字");
  const builder = new GeneralEncrypt(bytes).setProtectedHeader({ enc, typ: "cafeca.private+jwe" });
  for (const endpoint of [me, peer]) {
    builder.addRecipient(await importPoint(endpoint.device.encrypt, "ECDH"))
      .setUnprotectedHeader({ alg: wrap, kid: deviceId(endpoint.device) });
  }
  const jwe = await builder.encrypt();
  return new CompactSign(encoder.encode(JSON.stringify({ channel, id, sent, jwe })))
    .setProtectedHeader({ alg: senderAlgorithm, kid: deviceId(me.device), typ: "cafeca.private+jws" }).sign(keys.sign);
}

export async function verifyParcel(sender: Endpoint, recipient: Endpoint, room: string, signed: string): Promise<Parcel> {
  ensure(typeof signed === "string" && signed.length <= 12000);
  const { protectedHeader: header, payload } = await compactVerify(signed, await importPoint(sender.device.sign, "ECDSA"),
    { algorithms: [senderAlgorithm] });
  ensure(exact(header, "alg,kid,typ") && header.kid === deviceId(sender.device) && header.typ === "cafeca.private+jws");
  const parcel: Parcel = JSON.parse(decoder.decode(payload));
  ensure(exact(parcel, "channel,id,jwe,sent") && parcel.channel === fingerprint([channelId(sender, recipient), room]) &&
    typeof parcel.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(parcel.id) &&
    Number.isSafeInteger(parcel.sent));
  const j = parcel.jwe;
  ensure(exact(j, "ciphertext,iv,protected,recipients,tag") && j.protected && j.iv && j.tag && Array.isArray(j.recipients) && j.recipients.length === 2);
  const h = JSON.parse(decoder.decode(base64url.decode(j.protected)));
  ensure(exact(h, "enc,typ") && h.enc === enc && h.typ === "cafeca.private+jwe");
  const binary = (v: unknown, min: number, max = min) => {
    ensure(typeof v === "string" && /^[\w-]+$/.test(v));
    const bytes = base64url.decode(v);
    ensure(bytes.length >= min && bytes.length <= max && base64url.encode(bytes) === v);
  };
  binary(j.iv, 12);
  binary(j.tag, 16);
  binary(j.ciphertext, 1, 4096);
  for (const [i, r] of j.recipients.entries()) {
    ensure(exact(r, "encrypted_key,header") && exact(r.header, "alg,epk,kid") &&
      r.header?.alg === wrap && r.header.kid === deviceId([sender, recipient][i].device) && r.header.epk);
    binary(r.encrypted_key, 40);
    await importPoint(r.header.epk as PublicKey, "ECDH");
  }
  return parcel;
}

export async function openText(keys: DeviceKeys, me: Endpoint, peer: Endpoint, room: string, m: Delivery) {
  ensure(deviceId(keys.public) === deviceId(me.device) && (m.sender === me.ref || m.sender === peer.ref));
  const mine = m.sender === me.ref;
  const { jwe, id, sent } = await verifyParcel(mine ? me : peer, mine ? peer : me, room, m.signed);
  ensure(id === m.id && Math.abs(m.at - sent) <= 120000);
  const result = await generalDecrypt(jwe, keys.decrypt, { keyManagementAlgorithms: [wrap], contentEncryptionAlgorithms: [enc] });
  return decoder.decode(result.plaintext);
}

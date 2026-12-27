import "server-only";
import { randomBytes } from "node:crypto";
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from "jose";
import { type Materials, materialNames } from "./directory-material";
import { canonicalKey, digestPattern, exact, hashOf, requireCondition, withinWindow } from "./trust";

export type Delivery = {
  action: "provision" | "recover"; anchor: string; release: string; keys: string; version: string;
};

const ttl = 8 * 60_000;
const algorithm = "ECDH-ES";
const encryption = "A256GCM";
const purpose = "CAFECA-pilot-supply-v1";
const digest = (x: unknown) => typeof x === "string" && digestPattern.test(x) && !/^0+$/.test(x);

export function materials(input: unknown): Materials {
  exact(input, materialNames.join(" "));
  const values = materialNames.map(k => input[k]);
  requireCondition(values.every(digest) && new Set(values).size === materialNames.length, "PILOT_MATERIAL_INVALID");
  return input as Materials;
}

function delivery(input: unknown): Delivery {
  exact(input, "action anchor release keys version");
  requireCondition(["provision", "recover"].includes(String(input.action)) && typeof input.action === "string" &&
    [input.anchor, input.release, input.keys].every(digest) &&
    typeof input.version === "string" && /^[\w.-]{1,80}$/.test(input.version), "PILOT_DELIVERY_INVALID");
  const { action, anchor, release, keys, version } = input as Delivery;
  return { action, anchor, release, keys, version };
}

// Info: (20261227 - Luphia) 接收端由管理者透過已驗明的 Runner 終端開啟。一次性私鑰只留在此次程序，第一個封包即消耗請求。
export async function receiveOnce(expected: Delivery) {
  const { privateKey, publicKey } = await generateKeyPair(algorithm, { crv: "X25519" });
  const { x } = await exportJWK(publicKey);
  const issued = Date.now(), expires = issued + ttl;
  const request = { delivery: delivery(expected), x, nonce: randomBytes(32).toString("hex"), issued, expires };
  const fingerprint = hashOf(request);
  let consumed = false;
  return {
    challenge: "PS1." + Buffer.from(JSON.stringify(request)).toString("base64url"),
    fingerprint,
    accept: async (packet: string) => {
      requireCondition(!consumed, "PILOT_TRANSFER_CONSUMED");
      consumed = true;
      requireCondition(withinWindow(issued, expires, ttl) && packet.length <= 2048 &&
        /^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(packet), "PILOT_TRANSFER_EXPIRED");
      const { plaintext, protectedHeader: header } = await compactDecrypt(packet, privateKey, {
        keyManagementAlgorithms: [algorithm], contentEncryptionAlgorithms: [encryption],
      });
      try {
        exact(header, "alg enc typ kid epk");
        requireCondition(header.typ === purpose && header.kid === fingerprint && withinWindow(issued, expires, ttl),
          "PILOT_TRANSFER_MISMATCH");
        return materials(JSON.parse(Buffer.from(plaintext).toString("utf8")));
      } finally { plaintext.fill(0); }
    },
  };
}

// Info: (20261227 - Luphia) 發送端由站外供應器透過受保護的管道提供原材料。接收端指紋與預期站台、授權及版本須由操作者另行核對。
export async function sealTransfer(input: unknown) {
  exact(input, "challenge fingerprint expected materials");
  const { challenge, fingerprint } = input;
  requireCondition(typeof challenge === "string" && /^PS1\.[\w-]{1,1536}$/.test(challenge) && digest(fingerprint),
    "PILOT_TRANSFER_INVALID");
  const bytes = Buffer.from(challenge.slice(4), "base64url");
  const request = JSON.parse(bytes.toString("utf8"));
  exact(request, "delivery x nonce issued expires");
  const { x, nonce, issued, expires } = request;
  canonicalKey(x);
  requireCondition(bytes.toString("base64url") === challenge.slice(4) && hashOf(request) === fingerprint &&
    hashOf(delivery(request.delivery)) === hashOf(delivery(input.expected)) && digest(nonce) &&
    typeof issued === "number" && typeof expires === "number" && withinWindow(issued, expires, ttl), "PILOT_TRANSFER_MISMATCH");
  const publicKey = await importJWK({ kty: "OKP", crv: "X25519", x }, algorithm);
  const secret = Buffer.from(JSON.stringify(materials(input.materials)));
  try {
    return await new CompactEncrypt(secret).setProtectedHeader({ alg: algorithm, enc: encryption, typ: purpose, kid: fingerprint })
      .encrypt(publicKey);
  } finally { secret.fill(0); }
}

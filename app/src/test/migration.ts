import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { p256 } from "@noble/curves/p256";
import { contractGroups, parseDeployment } from "@/lib/deployment";
import { origin, pairFor, paths, production, project, ticket } from "@/server/migration/model";
import { addr, sandbox } from "./sandbox";

export const deployment = parseDeployment(
  {
    deployed: true,
    chainId: 28222,
    startBlock: 235,
    ...Object.fromEntries(contractGroups[0].keys.map((k, i) => [k, addr(i + 1)])),
  },
  28222,
);
export const root = sandbox({
  CAFECA_MIGRATION_ROLE: "",
  CAFECA_MIGRATION_PAIR: "",
  CAFECA_MIGRATION_MOUNT: "",
  CAFECA_BORG_NODE: "",
  PUBLIC_ORIGIN: origin,
  CAFECA_DEPLOYMENT: JSON.stringify(deployment),
  CALOUD_ENV: "",
  CAFECA_MODE: "test",
});
export function folder() {
  const dir = paths(join(root, ticket()));
  mkdirSync(dir.original, { recursive: true });
  return dir;
}
export function pair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const operator = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const value = ["m1", ticket(), Date.now() + 3_600_000, operator, randomBytes(32).toString("base64url")].join(".");
  const common = { NODE_ENV: "test" as const, CAFECA_MIGRATION_PAIR: value };
  const targetEnv = {
    ...common,
    CALOUD_ENV: "production",
    CAFECA_MIGRATION_ROLE: "target",
    PUBLIC_ORIGIN: production,
    CAFECA_BORG_NODE: "1",
    CAFECA_MIGRATION_PROJECT: project,
  };
  const source = pairFor({ ...common, CAFECA_MIGRATION_ROLE: "source", PUBLIC_ORIGIN: origin });
  const target = pairFor(targetEnv);
  return { source, target, targetEnv, privateKey };
}
export function member() {
  const privateKey = p256.utils.randomPrivateKey();
  const pub = Buffer.from(p256.getPublicKey(privateKey, false)).toString("hex");
  const credentialId = randomBytes(32).toString("base64url");
  const key = { credentialId, qx: "0x" + pub.slice(2, 66), qy: "0x" + pub.slice(66), label: "test", addedAt: 1 };
  const staff = {
    id: "abc",
    name: "Test Staff",
    roles: ["admin" as const],
    passkeys: [key],
    active: true,
    createdAt: 1,
    createdBy: "test",
  };
  return { privateKey, key, staff };
}
export function dataset() {
  return {
    handles: {},
    profiles: {},
    agents: {},
    visa: [],
    visaChannels: {},
    kyc: {},
    kycChallenges: { once: { code: "test" } },
    cardOrders: {},
    pairings: {},
    tickets: {},
    staff: { abc: member().staff },
    emailCodes: { sample: { hash: "discard", exp: 42 } },
    staffInvites: { old: { token: "expired" } },
    borgPairs: { a: { status: "pending", codeHash: "discard", expiresAt: 77 } },
  };
}

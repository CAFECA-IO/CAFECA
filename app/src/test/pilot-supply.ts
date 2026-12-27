import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { verifyAudit } from "@/server/audit";
import { keyVersion } from "@/server/activation/directory";
import { clearDirectoryMaterial, materialNames, type Materials } from "@/server/activation/directory-material";
import { readSupply } from "@/server/activation/pilot-file";
import { provisionPilot } from "@/server/activation/pilot-provision";
import { startPilotSupply } from "@/server/activation/pilot-supply";
import { sealTransfer, type Delivery } from "@/server/activation/pilot-transfer";
import { hashOf } from "@/server/activation/trust";
import { read } from "@/server/store";
import { soloFixture } from "./pilot";
import { encode } from "./station";

export const randomWrapper = () => randomBytes(16).toString("hex");
export const previous = () => readSupply().previous;

// Info: (20261227 - Luphia) 所有材料都由本次測試產生。模擬容器重建只保留原資料卷、公開設定與平台專屬的包裝金鑰。
export async function sealedFixture() {
  const f = await soloFixture();
  const e = process.env;
  delete e.DISCLOSURE_SIGNING_KEY;
  const values = Object.fromEntries(materialNames.map(k => [k, e[k]!])) as Materials;
  const keys = await keyVersion(), version = e.CAFECA_KEY_VERSION!;
  const wrapper = randomWrapper();
  const policy = { ...f.body, pilot: { ...f.body.pilot!, callbacks: [] as string[] } };
  const certify = (body: unknown) => encode(f.site.certificate("pilot-release", body));
  const release = certify(policy);
  const reset = (key = wrapper) => {
    clearDirectoryMaterial();
    for (const name of [...materialNames, "CAFECA_RELEASE", "CAFECA_KEY_VERSION", "CAFECA_STORAGE_LOCKED", "CAFECA_FEDERATION"])
      delete e[name];
    e.CAFECA_PILOT_SUPPLY = "sealed-v1";
    e.CAFECA_PILOT_WRAP_KEY = key;
  };
  reset();
  const grant = () => provisionPilot("grant", { release, previous: previous() });
  const approve = async () => {
    await grant();
    assert.equal(await startPilotSupply(), "waiting");
    const operation = await f.approve("directory", { keys });
    reset();
    return operation;
  };
  const delivery = (action: Delivery["action"]): Delivery => ({
    action, anchor: f.site.anchor, release: hashOf(policy), keys, version,
  });
  const exchange = (action: Delivery["action"], materials = values) =>
    (challenge: string, fingerprint: string) => sealTransfer({ expected: delivery(action), challenge, fingerprint, materials });
  const request = () => ({ previous: previous(), release, version, keys });
  const provision = () => provisionPilot("provision", request(), exchange("provision"));
  const ticket = async (overrides = {}) => {
    const s = await read();
    const time = Date.now();
    return encode(f.site.certificate("directory", { anchor: f.site.anchor, operation: s.activation!.directory!.decision.id,
      snapshot: hashOf(s), audit: (await verifyAudit()).head, restore: hashOf("synthesized-stopped-and-restored"), keys,
      issued: time, expires: time + 60_000, verified: "stopped-and-restored", ...overrides }));
  };
  const arm = async () => {
    const value = await ticket();
    await provisionPilot("arm", { previous: previous(), ticket: value });
    return value;
  };
  const install = async () => {
    await approve();
    await provision();
    await arm();
    assert.equal(await startPilotSupply(), "ready");
  };
  return { f, values, keys, version, wrapper, policy, release, certify, reset, grant, approve, request, delivery,
    exchange, provision, ticket, arm, install };
}

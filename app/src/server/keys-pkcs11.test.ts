import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { pkcs11Extractable, pkcs11Generate, pkcs11Reset } from "./keys-pkcs11";

test("HSM 查詢故障、同名物件及不完整的金鑰對均中止，僅明確查無物件才能建立", async (t) => {
  // Info: (20261224 - Luphia) 只在此測試程序載入模擬模組。裝置錯誤不得觸發建立、列印標籤或遺留查詢。
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "pkcs11js") return { url: new URL("../test/pkcs11-device.mjs", import.meta.url).href, shortCircuit: true };
      return next(specifier, context);
    },
  });
  const settings = { PKCS11_MODULE: "synthetic-only", PKCS11_TOKEN_LABEL: "test-token", PKCS11_PIN: "test" };
  const prior = Object.keys(settings).map(k => [k, process.env[k]] as const);
  t.after(() => {
    hook.deregister();
    pkcs11Reset();
    for (const [k, v] of prior) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const { device } = await import("pkcs11js") as unknown as typeof import("../test/pkcs11-device.mjs");
  Object.assign(process.env, settings);
  const prepare = () => pkcs11Generate("secp256k1", "synthetic");
  device.slots = 2;
  await assert.rejects(prepare(), /必須唯一/);
  device.slots = 1;
  device.fault = true;
  await assert.rejects(prepare(), /DEVICE_ERROR/);
  assert.equal(device.finished, 1);
  device.fault = false;
  device.privateKeys = 2;
  await assert.rejects(prepare(), /不唯一/);
  device.privateKeys = 1;
  await assert.rejects(prepare(), /金鑰對不完整/);
  device.publicKeys = 1;
  device.privateKeys = 0;
  await assert.rejects(prepare(), /金鑰對不完整/);
  device.privateKeys = 1;
  await assert.rejects(pkcs11Generate("p256", "synthetic"), /用途不符/);
  assert.equal(await prepare(), "exists");
  device.secrets = 1;
  await assert.rejects(prepare(), /用途不符/);
  device.privateKeys = device.publicKeys = 0;
  await assert.rejects(prepare(), /用途不符/);
  assert.equal(await pkcs11Generate("hmac", "synthetic"), "exists");
  assert.equal(device.generated, 0);
  device.secrets = 0;
  assert.equal(await prepare(), "created");
  assert.equal(await prepare(), "exists");
  assert.equal(device.generated, 1);
  assert.equal(await pkcs11Extractable("ec", "synthetic"), false);
  device.flag = Buffer.of(1);
  assert.equal(await pkcs11Extractable("ec", "synthetic"), true);
  for (const flag of [Buffer.from([]), Buffer.of(2), Buffer.of(0, 1)]) {
    device.flag = flag;
    await assert.rejects(pkcs11Extractable("ec", "synthetic"), /無法核對/);
  }
  assert.equal(device.searches, device.finished);
});

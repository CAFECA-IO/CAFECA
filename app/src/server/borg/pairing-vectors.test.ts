import { before, test } from "node:test";
import assert from "node:assert/strict";
import { bytesToHex, concat, keccak256, numberToHex, serializeSignature, type Address, type Hex } from "viem";
import { sign } from "viem/accounts";
import { sandbox } from "../../test/sandbox";

// Info: (20261211 - Luphia) 測試向量取自 Borg 配對規格第 2 版 §7（以 Borg 實作算出，並以獨立的 Python 驗證）
sandbox();
let approveDigest!: typeof import("./pairing").approveDigest;
let base32Decode!: typeof import("./pairing").base32Decode;
let credentialDigest!: typeof import("./issuer").credentialDigest;
before(async () => {
  ({ approveDigest, base32Decode } = await import("./pairing"));
  ({ credentialDigest } = await import("./issuer"));
});

const drone = "0x58f1f31b2aced3c6934fafcb68980cf7563895af" as Address;
const owner = "0x7f8b12baeb21702d3cab6cb271641f8252a180f6" as Address;
const nullifier = "0x050903daadd59a6433b58873efb158d676cfb2f0dc3088c88e5bbf10d3207a95" as Hex;
// Info: (20261211 - Luphia) 開發鏈公開的測試金鑰（只能用於開發鏈）
const devIssuerKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const signRaw = async (hash: Hex) => serializeSignature(await sign({ hash, privateKey: devIssuerKey }));

test("配對碼：base32 解碼與 code_hash", () => {
  const bytes = base32Decode("aaaqeayeaudaocajbifqydiob4");
  assert.ok(bytes);
  assert.equal(bytesToHex(bytes), "0x000102030405060708090a0b0c0d0e0f");
  assert.equal(keccak256(bytes), "0x01aec967ba5d2a807edd3fd8942c6f72c0c62961bfeb10c1f79c756f7294b0e3");
  // Info: (20261211 - Luphia) 規格只用小寫；大寫由呼叫端（openPair）先轉小寫
  assert.equal(base32Decode("AAAQEAYEAUDAOCAJBIFQYDIOB4"), null);
  assert.equal(base32Decode("aaaqeayeaudaocajbifqydiob1"), null);
});

test("第 1 版主人身分憑證", async () => {
  const d = credentialDigest(28221, drone, owner, nullifier);
  assert.equal(d, "0x988dbb94487f8926bb30717e77bfb0bab7d6ad255f1711234864c378e2e697b9");
  assert.equal(await signRaw(d), "0xdabf43ff026e7d0c25ed41c0f465fc873b723fbaf52f3037a753d8ae02758e3875e1c58f097e1f6c7e88090a78c626645b9055b207dbca764a99e6c5b2d1703a1b");
});

test("第 2 版主人身分憑證（expiresBlock = 70000）", async () => {
  const d = credentialDigest(28221, drone, owner, nullifier, 70000n);
  assert.equal(d, "0x2d2d4adfbf4b37cca023ff39eed651163a528498e257bf4f6c556650fd4a3ada");
  const credential = concat([await signRaw(d), numberToHex(70000n, { size: 8 })]);
  assert.equal(credential, "0x4deda639fdc644b02eb9867eed8d91ca54526eacbd7a040a3f2894ae29b672db755ef923e1be336c04c98da51be0c24e7a4c1bb0fc5796db776c648dfbbb55fc1b0000000000011170");
});

test("會員同意配對的摘要", () => {
  assert.equal(approveDigest(28222, "Zx81kQ2mP4", drone, owner), "0x390eaf02a40c6e72c6cbb8753b67bb91d2af87e1fae397ff4cc119fa27cc5936");
});

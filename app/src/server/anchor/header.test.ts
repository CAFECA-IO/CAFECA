import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, keccak256, toBytes } from "viem";
import { headerHashOf, ZERO32 } from "./header";

// Info: (20261207 - Luphia) 期望值由 contracts/src/anchor/CafecaAnchor.sol 的 anchor() 以相同輸入算出（forge test），確保鏈下與合約一致
test("header 雜湊與 CafecaAnchor 合約一致", () => {
  const h1 = headerHashOf("audit", 1, keccak256(toBytes("r1")), ZERO32, encodeAbiParameters([{ type: "uint64" }], [42n]));
  assert.equal(h1, "0x0d7d6059bc8f0b9027037faa33a1c2dfb0bb1f879b7ede255c6d139b8c9dceba");
  const h2 = headerHashOf("audit", 2, keccak256(toBytes("r2")), h1, "0x");
  assert.equal(h2, "0x51cb6b52d814ef7c42180e9665874362a12ef28e31a78092a2f00192096c3b3b");
});

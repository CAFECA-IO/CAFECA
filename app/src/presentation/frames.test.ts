import { strict as assert } from "node:assert";
import { test } from "node:test";
import { collect, frames } from "./frames";

test("分幀 QR 允許逆序與重讀，拒絕截斷、混入其他會話、超限和改寫", async () => {
  const value = "CFP1." + "a".repeat(2000);
  const parts = await frames(value);
  const other = await frames(value + "b");
  const accept = collect("CFP1.");
  assert.equal((await accept(parts[1])).have, 1);
  assert.equal((await accept(parts[1])).have, 1);
  await assert.rejects(accept(other[0]));
  await assert.rejects(accept(parts[0].slice(1)));
  await assert.rejects(collect("CFR1.")(parts[0]));
  await assert.rejects(frames("CFE1." + "a".repeat(5400)));
  for (let i = parts.length - 1; i > 0; i--) assert.equal((await accept(parts[i])).value, undefined);
  assert.equal((await accept(parts[0])).value, value);
  await assert.rejects(accept(parts[0]));
  const tampered = collect("CFP1.");
  for (const part of parts.slice(1)) await tampered(part);
  await assert.rejects(tampered(parts[0].slice(0, -1) + "z"));
});

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { encodeFunctionData, getAddress, type Hex } from "viem";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { permitPurpose, recipientGas, type BorgCertificate, type BorgPermit,
  type PublicRequest, type RecipientDraft } from "../src/lib/borg-operations";
import { PILOT_CHAIN } from "../src/lib/config";
import { canonicalKey, digestPattern, exact, hashOf, signedBytes, requireCondition as check } from "../src/server/activation/trust";
import { staking } from "../src/server/activation/funding";
import { recipientAbi } from "../src/server/borg/ledger";
import { checkRecipientSignature } from "../src/server/borg/dispatch";
import { canonicalAddress, day, seatId, validatePermit, verifyPermit, wei } from "../src/server/borg/permit";
import { packBorgKeys, type Material } from "../src/server/borg/provision";

// Info: (20270102 - Luphia) 只讀公開檔案及標準輸入，由離線保管人操作。金鑰不得出現在命令列、日誌或網站匯入欄。
process.umask(0o077);
globalThis.fetch = async () => { throw Error("BORG_OFFLINE"); };

function load<T>(name: string): T {
  const fd = openSync(name, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const meta = fstatSync(fd);
    check(meta.isFile() && meta.size > 0 && meta.size <= 24_576, "BORG_FILE_INVALID");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
}

function secret<T>(): T {
  check(!process.stdin.isTTY, "BORG_PRIVATE_INPUT_REQUIRED");
  const info = fstatSync(0);
  check(info.isFIFO() || (info.isFile() && info.uid === process.getuid?.() && !(info.mode & 0o077)
    && info.size <= 4096), "BORG_PRIVATE_INPUT_REQUIRED");
  const bytes = readFileSync(0);
  try {
    check(bytes.length > 0 && bytes.length <= 4096, "BORG_PRIVATE_INPUT_REQUIRED");
    return JSON.parse(bytes.toString("utf8"));
  } finally { bytes.fill(0); }
}

function write(path: string, payload: unknown) {
  writeFileSync(path, JSON.stringify(payload) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ status: "SAVED", digest: hashOf(payload) }));
}

function checkRequest(r: PublicRequest, pin: string) {
  exact(r, "v binding previous custodians key expires nonce payer issuer");
  const b = r.binding;
  exact(b, "site origin chainId genesis factory validatorOwner deployer website evidence");
  check(r.v === 1 && digestPattern.test(pin) && hashOf(r) === pin && digestPattern.test(r.nonce) &&
    Number.isSafeInteger(r.expires) && r.expires > Date.now() && r.expires <= Date.now() + 1_800_000 &&
    b.chainId === PILOT_CHAIN && /^https:\/\/[a-z0-9-]+\.caloud\.tw$/.test(b.origin) &&
    /^0x[a-f0-9]{64}$/.test(b.genesis) && BigInt(b.genesis) > 0n &&
    [b.site,b.website,b.evidence].every(x => digestPattern.test(x)) &&
    [b.factory,b.validatorOwner,b.deployer].every(canonicalAddress) &&
    [r.issuer,r.payer].every(x => x === null || canonicalAddress(x)) &&
    Array.isArray(r.custodians) && r.custodians.length === 2 && new Set(r.custodians).size === 2, "BORG_REQUEST_INVALID");
  canonicalKey(r.key);
  r.custodians.forEach(canonicalKey);
}

function checkBody(request: PublicRequest, body: BorgPermit, pin: string) {
  check(digestPattern.test(pin) && hashOf(body) === pin &&
    (!request.payer || request.payer === body.payer) &&
    (!body.issuer || !request.issuer || request.issuer === body.issuer), "BORG_PERMIT_CHANGED");
  return validatePermit(body, request.binding, request.previous);
}

function checkDraft(d: RecipientDraft, pin: string) {
  exact(d, "chainId genesis seat previous recipient from to nonce data value gas maxFeePerGasWei priorityWei");
  check(hashOf(d) === pin && d.chainId === PILOT_CHAIN && /^0x[a-f0-9]{64}$/.test(d.genesis) && BigInt(d.genesis) > 0n &&
    seatId(d.seat) && d.to === staking && [d.previous, d.from, d.recipient].every(canonicalAddress) && d.previous !== d.recipient &&
    d.recipient !== d.to && d.value === "0" && d.gas === String(recipientGas) && wei(d.maxFeePerGasWei) &&
    BigInt(d.maxFeePerGasWei) <= 1_000_000_000n && (d.priorityWei === "0" || wei(d.priorityWei)) &&
    BigInt(d.priorityWei) <= BigInt(d.maxFeePerGasWei) && Number.isSafeInteger(d.nonce) && d.nonce >= 0 &&
    d.data === encodeFunctionData({ abi: recipientAbi, functionName: "setFeeRecipient", args: [d.seat,d.recipient] }),
  "BORG_RECIPIENT_CHANGED");
  return d;
}

async function main() {
  const [action, file, pin, ...args] = process.argv.slice(2);
  const count = (n: number) => check(args.length === n, "BORG_USAGE");
  if (action === "review-recipient" || action === "sign-recipient") {
    const d = load<RecipientDraft>(file);
    if (action === "review-recipient") {
      count(0);
      check(pin === undefined, "BORG_USAGE");
      checkDraft(d, hashOf(d));
      console.log(JSON.stringify({ draft: d, maxWei: String(recipientGas * BigInt(d.maxFeePerGasWei)), digest: hashOf(d) }));
      return;
    }
    count(1);
    checkDraft(d, pin);
    const { proposer } = secret<{ proposer: Hex }>();
    const account = privateKeyToAccount(proposer);
    check(account.address === d.from, "BORG_OWNER_MISMATCH");
    const raw = await account.signTransaction({ chainId: d.chainId, type: "eip1559", to: d.to, data: d.data, nonce: d.nonce,
      value: 0n, gas: recipientGas, maxFeePerGas: BigInt(d.maxFeePerGasWei), maxPriorityFeePerGas: BigInt(d.priorityWei) });
    await checkRecipientSignature(d, raw);
    writeFileSync(args[0], raw + "\n", { flag: "wx", mode: 0o600 });
    console.log("BORG_SIGNED_OFFLINE");
    return;
  }
  check(["prepare", "approve", "pack"].includes(action) && file && pin, "BORG_USAGE");
  const request = load<PublicRequest>(file);
  checkRequest(request, pin);
  if (action === "prepare") {
    count(2);
    const config = load<Omit<BorgPermit, "v" | "binding" | "previous" | "issued" | "expires"> & { days: number }>(args[0]);
    exact(config, "agents issuer payer seats recipients maxFeePerGasWei maxDailyWei maxTotalWei days");
    const { days, ...plan } = config;
    check(Number.isSafeInteger(days) && days > 0 && days <= 30, "BORG_INTERVAL_INVALID");
    const issued = Date.now();
    const body: BorgPermit = { v: 1, binding: request.binding, previous: request.previous, issued,
      expires: issued + days * day, ...plan, issuer: plan.issuer === null ? null : getAddress(plan.issuer), payer: getAddress(plan.payer),
      recipients: plan.recipients.map(a => getAddress(a)) };
    write(args[1], checkBody(request, body, hashOf(body)));
    return;
  }
  count(action === "approve" ? 3 : 5);
  const body = checkBody(request, load<BorgPermit>(args[0]), args[1]);
  if (action === "approve") {
    const privateKey = createPrivateKey({ key: secret<import("node:crypto").JsonWebKey>(), format: "jwk" });
    const pub = createPublicKey(privateKey).export({ format: "jwk" });
    check(privateKey.asymmetricKeyType === "ed25519" && pub.x && request.custodians.includes(pub.x), "BORG_WRONG_CUSTODIAN");
    const signature = sign(null, signedBytes(permitPurpose, body), privateKey);
    write(args[2], signature.toString("base64url"));
    return;
  }
  const certificate: BorgCertificate = { body, proofs: [load<string>(args[2]), load<string>(args[3])] };
  verifyPermit(certificate, request.custodians, request.binding, request.previous);
  const needKeys = !request.payer || (body.issuer && !request.issuer);
  const material = needKeys ? secret<Material>() : { issuer: null, relayer: null };
  for (const k of ["relayer", "issuer"] as const) {
    const key = material[k];
    if (key === null) continue;
    check(typeof key === "string" && /^0x[0-9a-f]{64}$/.test(key) &&
      privateKeyToAddress(key as Hex) === (k === "issuer" ? body.issuer : body.payer), "BORG_KEY_MISMATCH");
  }
  write(args[4], await packBorgKeys(request, pin, certificate, material));
}

main().catch(e => {
  const code = e instanceof Error && /^BORG_[A-Z_]+$/.test(e.message) ? e.message : "BORG_APPROVAL_FAILED";
  console.error(code, "已停止，請核對公開資料、核准摘要及輸出檔名。用法見 docs/borg-operations.md。");
  process.exitCode = 1;
});

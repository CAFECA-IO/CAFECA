// Info: (20261228 - Luphia) 一次性離線發布。只讀經核對的公開設定。治理簽章與單一授權人 JWK 只接受記憶體管道。
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { fstatSync, lstatSync, readFileSync } from "node:fs";
import { webJob } from "../../deploy/caloud/dedicated/web-runner.mjs";

const check = x => { if (!x) throw new Error("WEB_COMMISSION_CHECK"); };
function publicFile(path) {
  const st = lstatSync(path);
  check(st.isFile() && st.nlink === 1 && st.size > 0 && st.size <= 131_072);
  const bytes = readFileSync(path);
  check(!/"(?:d|k|secret|password|private[_-]?key|rawTransaction|signed|mnemonic|keystore)"\s*:|PRIVATE KEY/i.test(bytes.toString("utf8")));
  return bytes;
}

async function input() {
  const stream = fstatSync(0);
  check(stream.isSocket() || stream.isFIFO());
  let size = 0;
  const parts = [];
  for await (const bytes of process.stdin) {
    size += bytes.length;
    check(size <= 32_768);
    parts.push(bytes);
  }
  const value = Buffer.concat(parts);
  try { return JSON.parse(value.toString("utf8")); }
  finally { value.fill(0); for (const part of parts) part.fill(0); }
}

async function run() {
  process.umask(0o077);
  check(!Object.keys(process.env).some(k => /^(CALOUD_|CAFECA_|BORG_|RPC_|DEPLOYER_|PKCS11_|SESSION_SECRET|NEXT_PUBLIC_CAFECA_)/.test(k)));
  const [action, file, pin, request, ...proofs] = process.argv.slice(2);
  check(proofs.length === (action === "combine" ? 4 : 0));
  const job = webJob(publicFile(file), pin, "provision");
  Object.assign(process.env, job.env);
  const { signedRelease } = await import("../src/server/activation/approval.ts");
  const { checkMandate, verifyMandate, grantAuthorities, signingPurpose } = await import("../src/server/activation/web-mandate.ts");
  const { prepareCommission } = await import("../src/server/activation/web-commission.ts");
  const { signedBytes, exact, hashOf } = await import("../src/server/activation/trust.ts");
  const r = signedRelease(job.env.CAFECA_WORKER_ANCHOR);
  const source = JSON.parse(publicFile(request).toString("utf8"));
  if (action === "prepare") return prepareCommission(r, source, await input());
  if (action === "agenda") {
    const { plans } = await import("../src/server/activation/pilot.ts");
    const { wallet, owner } = plans(source.plan);
    checkMandate({ v: 1, anchor: r.anchor, release: hashOf(r), devices: source.devices, operator: source.operator,
      signer: source.recipient.signer, recipient: source.recipient.recipient, governance: hashOf("pending"),
      envelope: hashOf("pending"), issued: Date.now(), expires: source.expires, plan: source.plan }, r);
    check(hashOf(source.recipient.publicKey) === source.recipient.recipient);
    return { release: hashOf(r), signer: source.recipient.signer, recipient: source.recipient.recipient,
      maximumWei: String(wallet.ceiling + owner.ceiling), deployer: wallet.plan.roles.deployer, members: wallet.plan.roles.members,
      chain: source.plan.chainId, genesis: source.plan.genesis, batches: [wallet.digest, owner.digest],
      calls: wallet.steps.filter(s => s.council).map(({ name, council }) => ({ name, ...council })) };
  }
  exact(source, "body sealed");
  const { body, sealed } = source;
  checkMandate(body, r);
  check(typeof sealed === "string" && hashOf(sealed) === body.envelope);
  if (action === "sign") {
    const key = createPrivateKey({ format: "jwk", key: await input() });
    check(key.asymmetricKeyType === "ed25519" && grantAuthorities().includes(createPublicKey(key).export({ format: "jwk" }).x));
    return { digest: hashOf(body), proof: sign(null, signedBytes(signingPurpose, body), key).toString("base64url") };
  }
  check(action === "combine");
  const certificate = { body, proofs: proofs.map(path => {
    const proof = JSON.parse(publicFile(path).toString("utf8"));
    exact(proof, "digest proof");
    check(proof.digest === hashOf(body));
    return proof.proof;
  }) };
  verifyMandate(certificate, r);
  return { certificate, sealed };
}

run().then(result => console.log(JSON.stringify(result, (_, v) => typeof v === "bigint" ? String(v) : v))).catch(() => {
  console.error("WEB_COMMISSION_STOPPED");
  process.exitCode = 1;
});

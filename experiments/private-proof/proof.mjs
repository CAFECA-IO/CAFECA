import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { p256 } from "@noble/curves/p256";
import { compile, createFileManager } from "@noir-lang/noir_wasm";
import { Noir } from "@noir-lang/noir_js";
import { BackendType, Barretenberg, UltraHonkBackend, UltraHonkVerifierBackend } from "@aztec/bb.js";

const sha = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const bytes = (hex) => Buffer.from(hex.slice(2), "hex");
const json = (data) => Buffer.from(JSON.stringify(data));
const domain = (n) => Buffer.of(n);
const text = (buf) => "0x" + buf.toString("hex");
const origin = "https://cafeca.io";
const rp = sha(Buffer.from(new URL(origin).hostname));
export const rpIdHash = text(rp);
const policy = "CAFECA/B/pilot/v1/v3/natural/production-l2/one-daily";
const options = { verifierTarget: "evm" };

function check(condition, code) {
  if (!condition) throw new Error(code);
}

export function testKey() {
  const secret = p256.utils.randomPrivateKey();
  const point = Buffer.from(p256.getPublicKey(secret, false));
  return {
    x: text(point.subarray(1, 33)),
    y: text(point.subarray(33)),
    sign: (digest) => p256.sign(digest, secret, { lowS: true }).toCompactRawBytes(),
  };
}

// Info: (20261222 - Luphia) 只支援固定深度的合成清單，禁止截斷、重複帳戶、共用裝置或個人化候選集。
export function snapshot(header, records) {
  const users = [...records].sort((a, b) => a.account < b.account ? -1 : a.account > b.account ? 1 : 0);
  check(users.length >= 4 && users.length <= 8, "COHORT_SIZE");
  check(new Set(users.map((u) => u.account)).size === users.length &&
    new Set(users.map((u) => u.qx + u.qy)).size === users.length, "DUPLICATE");
  const nodes = users.map(({ account, qx, qy }) => {
    check(/^0x[a-f0-9]{40}$/.test(account) && [qx, qy].every((v) => /^0x[a-f0-9]{64}$/.test(v)), "BAD_RECORD");
    return sha(domain(0), bytes(account), bytes(qx), bytes(qy), rp);
  });
  while (nodes.length < 8) nodes.push(sha(domain(3)));
  const tree = [nodes];
  for (let level = 0; level < 3; level++) {
    const row = tree[level];
    tree.push(Array.from({ length: row.length / 2 }, (_, i) => sha(domain(1), row[2 * i], row[2 * i + 1])));
  }
  const root = text(tree[3][0]);
  const { chainId, genesis, block, hash, timestamp, deployment } = header;
  const validUntil = Math.min(...users.map((u) => u.expiry));
  check(Number.isSafeInteger(validUntil) && validUntil > timestamp, "EXPIRED");
  const id = text(sha(json([policy, chainId, genesis, block, hash, timestamp, deployment, root, validUntil])));
  return {
    id, root, timestamp, validUntil, size: users.length,
    witness(account) {
      const i = users.findIndex((u) => u.account === account);
      check(i >= 0, "NOT_QUALIFIED");
      const indexes = [i, i >> 1, i >> 2];
      return {
        ...users[i],
        path: indexes.map((index, level) => [...tree[level][index ^ 1]]),
        right: indexes.map((index) => !!(index & 1)),
      };
    },
  };
}

function scopeHash(scope) {
  const { client, audience, sub, pairwise, revision, until } = scope;
  check(new URL(audience).origin === audience && audience.startsWith("https://") &&
    /^cl_[\w-]{43}$/.test(client) && /^[\w-]{43}$/.test(sub) &&
    (pairwise === undefined || /^0x[a-f0-9]{64}$/.test(pairwise)) &&
    Number.isSafeInteger(revision) && revision > 0 && Number.isSafeInteger(until), "INVALID_SCOPE");
  return sha(json([policy, origin, client, audience, sub, pairwise ?? null, revision, until]));
}

// Info: (20261222 - Luphia) 綁定簽章僅存錢包。此試驗由獨立測試簽發者模擬已完成的既有關係核對。
export function bind(signer, scope, account) {
  return signer.sign(sha(domain(2), scopeHash(scope), bytes(account)));
}

function inputs(issuer, scope, request, state) {
  const scoped = scopeHash(scope);
  const { action, nonce, time } = request;
  const challenge = sha(json([policy, text(scoped), issuer.x, issuer.y, state.id, action, nonce, time])).toString("base64url");
  const client = sha(json({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
  return {
    root: [...bytes(state.root)], issuer_x: [...bytes(issuer.x)], issuer_y: [...bytes(issuer.y)],
    scope_hash: [...scoped], rp_id_hash: [...rp], client_hash: [...client],
  };
}

export function syntheticAssertion(issuer, scope, request, state, device, flags = 5) {
  const client = inputs(issuer, scope, request, state).client_hash;
  const auth = Buffer.concat([rp, Buffer.of(flags, 0, 0, 0, 1)]);
  return { authenticator_data: [...auth], signature: [...device.sign(sha(auth, Buffer.from(client)))] };
}

export function walletInput(issuer, scope, request, state, member, binding, assertion) {
  const { account, qx, qy, path, right } = state.witness(member);
  return {
    ...inputs(issuer, scope, request, state),
    account: [...bytes(account)], qx: [...bytes(qx)], qy: [...bytes(qy)],
    binding: [...binding], path, right, ...assertion,
  };
}

// Info: (20261222 - Luphia) 驗證者自行持有授權、可信公鑰、請求與兩份狀態。錢包只提交證明位元組。
export function verifier(engine, issuer, scope, action, a, b, now) {
  check(a.id === b.id, "INCONSISTENT");
  const request = Object.freeze({ action, nonce: randomBytes(32).toString("base64url"), time: now });
  const publicInputs = Object.values(inputs(issuer, scope, request, a)).flat()
    .map((v) => "0x" + v.toString(16).padStart(64, "0"));
  const approved = text(scopeHash(scope));
  let consumed = false;
  return {
    request,
    async accept(proof, current, x, y, clock) {
      check(!consumed, "REPLAY");
      consumed = true;
      check(x.id === a.id && x.id === y.id, "CHANGED_SNAPSHOT");
      check(clock >= now && clock - now <= 30 && clock >= x.timestamp && clock - x.timestamp <= 30 &&
        clock < x.validUntil, "STALE");
      check(current && text(scopeHash(current)) === approved && clock < current.until, "REVOKED");
      check(proof instanceof Uint8Array && proof.byteLength > 0 && proof.byteLength <= 100000, "INVALID_PROOF");
      check(await engine.verify({ publicInputs, proof }), "INVALID_PROOF");
    },
  };
}

export async function setup() {
  const manifest = await readFile("dependencies.sha256", "utf8");
  for (const line of manifest.trim().split("\n")) {
    const [digest, file] = line.split("  ");
    check(sha(await readFile(file)).toString("hex") === digest, "DEPENDENCY_CHANGED");
  }
  const { program } = await compile(createFileManager(process.cwd()), undefined, () => {});
  const circuit = new Noir(program);
  const api = await Barretenberg.new({ backend: BackendType.Wasm, threads: 2, crsPath: process.cwd() + "/crs" });
  const prover = new UltraHonkBackend(program.bytecode, api);
  const validator = new UltraHonkVerifierBackend(api);
  const verificationKey = await prover.getVerificationKey(options).catch(async (error) => {
    await api.destroy();
    throw error;
  });
  return {
    engine: {
      verify: ({ publicInputs, proof }) => validator.verifyProof({ publicInputs, proof, verificationKey }, options),
      keyHash: text(sha(verificationKey)),
    },
    execute: (input) => circuit.execute(input),
    async prove(input) {
      const { witness } = await circuit.execute(input);
      return (await prover.generateProof(witness, options)).proof;
    },
    close: () => api.destroy(),
  };
}

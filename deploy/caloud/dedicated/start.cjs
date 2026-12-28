"use strict";
// Info: (20261228 - Luphia) 專用鏈只由 Runner 的一次性授權初始化。映像不包含帳戶、私鑰或可重複使用的創世檔。
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawnSync, spawn } = require("node:child_process");
const { lookup } = require("node:dns/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");

const chain = 0xcafeca;
const binary = "/engine/borg-chain";
const allocation = "/engine/allocation.json";
const genesis = "/boot/genesis.json";
const record = "/boot/chain.json";
const protocol = "0x000000000000000000000000000000000000b046";
const peerFile = "/dev/shm/cafeca-identity";
const password = "/dev/shm/cafeca-validator";
const seatFiles = [1, 2, 3, 4].map(n => "/seats/seat-" + n + ".json");
const roles = ["platform", "proposer", "deployer", "council1", "council2", "council3",
  "anchor", "kyc", "card", "guardian", "relay", "policySigner", "issuer", "relayer"];
const hash = data => crypto.createHash("sha256").update(data).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { reason: code }); };
const need = (ok, code) => { if (!ok) fail(code); };
const status = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const regular = file => {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  return st?.isFile() && st.nlink === 1 && st.size > 0;
};
function syncParent(path) {
  const fd = fs.openSync(path.slice(0, path.lastIndexOf("/")), "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function save(path, value) {
  const bytes = Buffer.isBuffer(value) ? value : JSON.stringify(value) + "\n";
  fs.writeFileSync(path, bytes, { flag: "wx", flush: true, mode: 0o600 });
  syncParent(path);
}
function consume(path, pin) {
  need(regular(path) && fs.readFileSync(path, "utf8").trim() === pin, "INIT_AUTHORIZATION");
  need(!fs.existsSync(path + ".used"), "ALREADY_INITIALIZED");
  fs.renameSync(path, path + ".used");
  syncParent(path);
}
// Info: (20261228 - Luphia) 只有新創世可指定第一席的獎勵收款人。首筆領款由另一帳戶代付，部署者從零開始。
const bootstrapWei = 120000n * 30000000n;
// Info: (20261228 - Luphia) 全新零餘額試辦鏈每十分鐘結算。舊創世仍依原本的一天核對，不能原地修改週期。
const epochSlots = plan => plan.mining ? 300 : 43200;
function managedAllocation(base, anchor, deploy, claim) {
  need(/^[0-9a-f]{64}$/.test(anchor) && [deploy, claim].every((v, i) =>
    v && Object.keys(v).sort().join() === "address,anchor,chainId,role" && v.chainId === chain &&
    v.anchor === anchor && v.role === (i ? "claim" : "deploy")), "WALLET_IDENTITY");
  need(!Object.hasOwn(base, "mining") && !Object.hasOwn(base.accounts, "deployer") &&
    !Object.hasOwn(base.amounts, "deployer"), "PRESERVE_EXISTING_ACCOUNT");
  checkFresh(base);
  const plan = { ...base, accounts: { ...base.accounts, deployer: deploy.address }, amounts: { ...base.amounts, deployer: 0 },
    mining: { seat: 1, sponsor: claim.address, feeWei: String(bootstrapWei) } };
  checkPlan(plan);
  return plan;
}
function configureMining(g, plan) {
  checkPlan(plan);
  if (!plan.mining) return;
  const id = plan.mining.sponsor.toLowerCase();
  need(!Object.hasOwn(g.alloc, id) && g.devValidators[0].feeRecipient === plan.accounts.proposer.toLowerCase(), "CLAIM_SETUP");
  g.devValidators[0].feeRecipient = plan.accounts.deployer.toLowerCase();
  g.alloc[id] = { nonce: 0, balance: "0x" + bootstrapWei.toString(16), code: "0x", storage: {} };
}
function checkAccounts(plan, expected) {
  const { accounts, amounts } = plan;
  need(plan.chain === chain && /^[0-9a-f]{40}$/.test(plan.source) && /^[0-9a-f]{64}$/.test(plan.sha256), "SOURCE");
  need(Object.keys(accounts).length === expected.length && Object.keys(amounts).length === expected.length &&
    new Set(Object.values(accounts).map(a => a.toLowerCase())).size === expected.length, "DUPLICATE_ROLE");
  for (const k of expected) {
    const value = ({ platform: 10000, proposer: 1000, deployer: plan.mining ? 0 : 1 })[k] ?? 10;
    need(Object.hasOwn(accounts, k) && Object.hasOwn(amounts, k) &&
      /^0x[0-9a-f]{40}$/i.test(accounts[k]) && BigInt(accounts[k]) > 65535n && amounts[k] === value, "ALLOCATION");
  }
}
function checkFresh(plan) {
  need(plan && Object.keys(plan).sort().join() === "accounts,amounts,chain,sha256,source" &&
    !Object.hasOwn(plan.accounts, "deployer") && !Object.hasOwn(plan.amounts, "deployer"), "FRESH_CHAIN_ONLY");
  checkAccounts(plan, roles.filter(k => k !== "deployer"));
}
function checkPlan(plan) {
  checkAccounts(plan, roles);
  if (Object.hasOwn(plan, "mining")) {
    const m = plan.mining;
    need(m && Object.keys(m).sort().join() === "feeWei,seat,sponsor" && m.seat === 1 &&
      /^0x[0-9a-f]{40}$/i.test(m.sponsor) && BigInt(m.sponsor) > 65535n && m.feeWei === String(bootstrapWei) &&
      !Object.values(plan.accounts).some(a => a.toLowerCase() === m.sponsor.toLowerCase()), "CLAIM_SETUP");
  }
}
function checkGenesis(g, plan) {
  checkPlan(plan);
  const c = g.config, a = plan.accounts;
  need(c.chainId === chain && c.committeeSize === 4 && c.slotSeconds === 2 && c.epochSlots === epochSlots(plan) &&
    c.minBaseFeeWei === 10000000 && c.gasLimit === 30000000 && g.dev === true &&
    !Object.hasOwn(g, "devTeeRoot") && g.extraData === "0x" + Buffer.from("CAFECA pilot 0xCAFECA").toString("hex") &&
    Number.isSafeInteger(g.timestamp) && g.timestamp > 0 && g.timestamp <= Math.floor(Date.now() / 1000), "NETWORK");
  const validators = g.devValidators;
  need(validators.length === 4 && new Set(validators.map(v => v.blsPubkey)).size === 4 &&
    validators.every((v, i) => v.name === "cafeca" + (i + 1) && v.owner === a.proposer.toLowerCase() &&
      v.feeRecipient === (plan.mining && i === 0 ? a.deployer.toLowerCase() : v.owner) && v.stakeNanite === 1000 && /^0x[0-9a-f]{96}$/.test(v.blsPubkey) &&
      /^0x[0-9a-f]{192}$/.test(v.proofOfPossession)), "VALIDATORS");
  const p = g.alloc[protocol];
  if (plan.mining) {
    const sponsor = g.alloc[plan.mining.sponsor.toLowerCase()];
    need(sponsor?.code === "0x" && sponsor.nonce === 0 && !Object.keys(sponsor.storage).length &&
      BigInt(sponsor.balance) === bootstrapWei, "CLAIM_GAS");
  }
  need(Object.keys(g.alloc).length === roles.length + (plan.mining ? 2 : 1) && p?.nonce === 1 && p.code === "0xfe" &&
    BigInt(p.balance) === 0n, "PROTOCOL");
  for (const k of ["platform", "proposer", "issuer"]) {
    need(Object.values(p.storage).some(v => v.includes(a[k].slice(2).toLowerCase())), "GENESIS_ROLE");
  }
  for (const k of roles) {
    const account = g.alloc[a[k].toLowerCase()];
    need(account?.code === "0x" && account.nonce === 0 && !Object.keys(account.storage).length &&
      BigInt(account.balance) === BigInt(plan.amounts[k]) * 10n ** 18n, "GENESIS_BALANCE");
  }
}
function run(env, ...args) {
  const r = spawnSync(binary, args, { env, encoding: "utf8", timeout: 120000, maxBuffer: 1048576 });
  need(!r.error && r.status === 0, "ENGINE_" + args[0].replaceAll("-", "_").toUpperCase());
  return r.stdout.trim();
}
function key(env, file) {
  need(regular(file) && !(fs.statSync(file).mode & 0o077) && read(file).crypto, "ENCRYPTED_SEAT");
  const info = run(env, "keys", "show", "--key", file);
  const pub = info.match(/^BLS public key\s+(0x[0-9a-f]{96})$/im)?.[1];
  const pop = info.match(/^proof of possession\s+(0x[0-9a-f]{192})$/im)?.[1];
  need(pub && pop, "SEAT_PUBLIC");
  return [pub.toLowerCase(), pop.toLowerCase()];
}
// Info: (20261228 - Luphia) 節點的 P2P 身分也不以明文寫入持久卷。讀回時同時綁定網路、用途及公開分配清單。
function transport(env, vault, role, pin, secret, fresh) {
  const path = vault + "/transport.sealed";
  const aad = Buffer.from(["CAFECA/Borg/transport/1", chain, role, pin].join("/"));
  const wrapping = Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(pin), aad, 32));
  if (fresh) {
    run(env, "node-id", "--node-key", peerFile);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", wrapping, iv);
    cipher.setAAD(aad);
    const raw = fs.readFileSync(peerFile);
    const body = Buffer.concat([iv, cipher.update(raw), cipher.final(), cipher.getAuthTag()]);
    raw.fill(0);
    save(path, body);
    fs.unlinkSync(peerFile);
  }
  need(regular(path), "PEER_MISSING");
  const bytes = fs.readFileSync(path);
  const open = crypto.createDecipheriv("aes-256-gcm", wrapping, bytes.subarray(0, 12));
  open.setAAD(aad);
  open.setAuthTag(bytes.subarray(-16));
  const plain = Buffer.concat([open.update(bytes.subarray(12, -16)), open.final()]);
  save(peerFile, plain);
  plain.fill(0);
  wrapping.fill(0);
  const peer = run(env, "node-id", "--node-key", peerFile);
  need(/^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/.test(peer), "PEER_ID");
  return peer;
}
function initProducer(env, plan, pin, peer) {
  const a = plan.accounts;
  const out = "/dev/shm/pending.json";
  const args = ["genesis", "--out", out, "--chain-id", String(chain), "--platform", a.platform, "--issuer", a.issuer,
    "--platform-nanite", "10000", "--no-dev-accounts", "--no-free-locutus", "--epoch-slots", String(epochSlots(plan)), "--slot-seconds", "2"];
  for (const k of roles) {
    if (!["platform", "proposer"].includes(k)) args.push("--fund", a[k] + "=" + plan.amounts[k]);
  }
  for (const [i, file] of seatFiles.entries()) {
    run(env, "keys", "new", "--out", file);
    syncParent(file);
    args.push("--validator", ["cafeca" + (i + 1), ...key(env, file), a.proposer].join(","));
  }
  run(env, ...args);
  const g = read(out);
  g.extraData = "0x" + Buffer.from("CAFECA pilot 0xCAFECA").toString("hex");
  delete g.devTeeRoot;
  g.timestamp = Math.floor(Date.now() / 1000) - 2;
  g.config.committeeSize = 4;
  configureMining(g, plan);
  checkGenesis(g, plan);
  save(genesis, g);
  fs.unlinkSync(out);
  save(record, { chain, pin, peer, genesisFile: hash(fs.readFileSync(genesis)), source: plan.source, binary: plan.sha256 });
}
function checkedRecord(plan, pin) {
  need(regular(record) && regular(genesis), "MISSING_GENESIS");
  const boot = read(record);
  need(boot.chain === chain && boot.source === plan.source && boot.binary === plan.sha256 && boot.pin === pin &&
    boot.genesisFile === hash(fs.readFileSync(genesis)) && /^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/.test(boot.peer), "BOOT_MISMATCH");
  const g = read(genesis);
  checkGenesis(g, plan);
  return { boot, g };
}
async function get(host, method, params) {
  const response = await fetch("http://" + host + (method ? ":8555/" : ":9017/health"), {
    redirect: "error", signal: AbortSignal.timeout(3000),
    ...(method ? { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }) } : {}),
  });
  need(response.ok, "RPC_STATUS");
  const data = await response.json();
  if (method) {
    need(data.id === 1 && !data.error && data.result, "RPC_RESULT");
    return data.result;
  }
  need(data.chain_id === chain && data.base === 0 && Number.isSafeInteger(data.head) && data.head >= 0 &&
    data.head === data.finalized && Number.isSafeInteger(data.peers) && data.peers >= 0, "RPC_NETWORK");
  return data;
}
async function blockZero(host) {
  const [id, block] = await Promise.all([get(host, "eth_chainId", []), get(host, "eth_getBlockByNumber", ["0x0", false])]);
  need(id === "0xcafeca" && block.number === "0x0" && /^0x(?!0{64}$)[a-f0-9]{64}$/.test(block.hash), "BLOCK_ZERO");
  return block.hash;
}
function guard(last, local, remote, now) {
  if (!local || !remote || local.peers !== 0 || remote.head <= local.head ||
      remote.head_age_secs > 30 || !Number.isSafeInteger(remote.head_age_secs)) return null;
  if (!last || last.height !== local.head || last.tip > remote.head || last.at > now || now - last.at > 30000)
    return { height: local.head, tip: remote.head, at: now, since: now, start: remote.head, redial: false };
  return { ...last, at: now, tip: remote.head, redial: now - last.since >= 90000 && remote.head > last.start };
}
let stopping = false;
let child;
let result;
const local = "127.0.0.1";
async function launch(producer, env, boot) {
  const argv = ["validator", "--genesis", genesis, "--archive", "--datadir", "/history/chain",
    "--node-key", peerFile, "--p2p-host", "0.0.0.0", "--p2p-port", "4720", "--rpc", "0.0.0.0:8555",
    "--metrics", "0.0.0.0:9017"];
  if (producer) {
    for (const file of seatFiles) argv.push("--key", file);
  } else {
    // Info: (20261228 - Luphia) 第一次撥號可能早於出塊端載入四席金鑰。等到實際出塊、RPC 及創世查核都完成才開始跟隨。
    let ready = false;
    for (let n = 0; !ready && n < 240 && !stopping; n++) {
      const state = await get("borg-producer").catch(() => null);
      if (state?.head > 0 && state.head_age_secs < 30) {
        const zero = await blockZero("borg-producer");
        if (regular("/history/witness.json")) need(read("/history/witness.json").zero === zero, "GENESIS_CHANGED");
        ready = true;
      } else await delay(2000);
    }
    if (stopping) return;
    need(ready, "WAIT_PRODUCER");
    const { address } = await lookup("borg-producer", { family: 4 });
    need(/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address), "PRODUCER_ADDRESS");
    argv.push("--bootnode", "/ip4/" + address + "/tcp/4720/p2p/" + boot.peer);
  }
  if (stopping) return;
  child = spawn(binary, argv, { env, stdio: ["ignore", "ignore", "ignore"] });
  result = once(child, "close").then(([code, signal]) => ({ code, signal }), () => ({ code: -1 }));
  status(producer ? "PRODUCER_STARTED" : "FOLLOWER_STARTED", { chain, source: boot.source.slice(0, 12) });
}
async function stop() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
  const exit = await result;
  child = null;
  return exit;
}
async function supervise(producer, env, boot, fresh) {
  let gap, next = 0, attempts = 0, healthy;
  let started = false, lastGood = performance.now();
  const bound = "/history/witness.json";
  const identity = { peer: boot.peer, chain, genesisFile: boot.genesisFile };
  if (!fresh) {
    const state = read(bound);
    need(Object.entries(identity).every(([k, v]) => state[k] === v) &&
      regular("/history/chain/mdbx.dat") && (!producer || regular("/history/chain/consensus/consensus-state.json")),
    "HISTORY_MISSING");
  }
  while (!stopping) {
    await launch(producer, env, boot);
    const since = performance.now();
    let rejoin = false;
    while (!stopping) {
      await delay(started ? 5000 : 1500);
      const ended = child.exitCode !== null || child.signalCode !== null;
      if (stopping) break;
      need(!ended, "ENGINE_EXIT");
      const now = performance.now();
      const m = await get(local).catch(() => null);
      if (!m || (producer && m.head < 1)) {
        gap = null;
        need(now - since < 1800000 || now - lastGood < 300000, "ENGINE_NOT_READY");
        continue;
      }
      lastGood = now;
      if (!started && m.head >= 1) {
        const zero = await blockZero(local);
        if (!producer) need(zero === await blockZero("borg-producer"), "NETWORK_MISMATCH");
        if (!fs.existsSync(bound)) {
          need(fresh, "BOOT_WITNESS_MISSING");
          save(bound, { ...identity, zero });
        }
        need(read(bound).zero === zero, "GENESIS_CHANGED");
        started = true;
        status("CHAIN_READY", { chain, blockZero: zero, head: m.head });
      }
      if (producer) continue;
      if (m.peers > 0 && m.head_age_secs < 30) {
        healthy ??= now;
        if (now - healthy >= 300000) attempts = 0;
      } else healthy = undefined;
      const source = m.peers ? null : await get("borg-producer").catch(() => null);
      gap = guard(gap, m, source, now);
      if (gap?.redial && now >= next && (!regular(bound) || await blockZero("borg-producer") === read(bound).zero)) {
        rejoin = true;
        break;
      }
    }
    if (stopping || !rejoin) return;
    const exit = await stop();
    need(exit.code === 0 || exit.signal === "SIGINT", "FOLLOWER_STOP");
    next = performance.now() + Math.min(3600000, 120000 * 2 ** Math.min(5, attempts++));
    status("FOLLOWER_REDIAL", { attempt: attempts });
    started = false;
    gap = null;
  }
}
async function main(role) {
  process.umask(0o077);
  const producer = role === "producer";
  const e = process.env;
  need(process.platform === "linux" && process.arch === "x64" && process.getuid() === 1000 &&
    e.CALOUD_ENV === "production" && (producer || role === "reader") && process.argv.length === 3, "EXECUTION");
  const secret = e.CAFECA_NODE_WRAP;
  delete e.CAFECA_NODE_WRAP;
  need(/^[a-zA-Z0-9]{32}$/.test(secret ?? "") && !/^(.)\1+$/.test(secret) &&
    !Object.values(e).includes(secret) && !e.SESSION_SECRET && !e.CAFECA_PILOT_WRAP_KEY && !e.DEPLOYER_PRIVATE_KEY, "NODE_WRAP");
  const plan = read(allocation);
  const pin = hash(fs.readFileSync(allocation));
  checkPlan(plan);
  need(e.CAFECA_ALLOCATION === pin && hash(fs.readFileSync(binary)) === plan.sha256, "ENGINE_PIN");
  const env = { PATH: "/usr/bin:/bin", HOME: "/dev/shm", TMPDIR: "/dev/shm", RUST_LOG: "warn", TOKIO_WORKER_THREADS: "2" };
  const vault = producer ? "/seats" : "/history";
  const permit = vault + "/initialize";
  const fresh = fs.existsSync(permit);
  if (fresh) {
    need(fs.readdirSync(vault).join() === "initialize" && (!producer ||
      (fs.readdirSync("/boot").join() === "initialize" && fs.readdirSync("/history").join() === "initialize")), "NONEMPTY");
    consume(permit, pin);
    if (producer) {
      consume("/boot/initialize", pin);
      consume("/history/initialize", pin);
    }
  } else {
    need(regular(permit + ".used") && fs.readFileSync(permit + ".used", "utf8").trim() === pin &&
      regular("/history/witness.json") && regular(vault + "/transport.sealed"), "REPAIR_REQUIRED");
  }
  const peer = transport(env, vault, role, pin, secret, fresh);
  if (producer) {
    const pass = crypto.hkdfSync("sha256", secret, Buffer.from(pin), Buffer.from("CAFECA/Borg/validators/1"), 32);
    save(password, Buffer.from(Buffer.from(pass).toString("hex") + "\n"));
    env.BORGCHAIN_PASSWORD_FILE = password;
    if (fresh) initProducer(env, plan, pin, peer);
  } else {
    for (let n = 0; !regular(record) && n < 180 && !stopping; n++) await delay(2000);
    if (stopping) return;
  }
  const { boot, g } = checkedRecord(plan, pin);
  need((peer === boot.peer) === producer, "PEER_MISMATCH");
  if (producer) {
    for (const [i, file] of seatFiles.entries()) {
      const [pub, pop] = key(env, file);
      need(pub === g.devValidators[i].blsPubkey && pop === g.devValidators[i].proofOfPossession, "SEAT_MISMATCH");
    }
  }
  await supervise(producer, env, boot, fresh);
}
if (require.main === module) {
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {
    stopping = true;
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
  });
  main(process.argv[2]).catch(error => {
    status("CHAIN_STOPPED", { reason: error.reason ?? "CHECK_FAILED" });
    process.exitCode = 1;
  }).finally(async () => {
    if (child) await stop();
    for (const tmp of [peerFile, password]) {
      if (regular(tmp)) fs.unlinkSync(tmp);
    }
  });
}
module.exports = { guard, checkPlan, checkFresh, checkGenesis, configureMining, managedAllocation };

// Info: (20261228 - Luphia) 僅供測試。在暫存目錄對照 Runner 的掛載表，分開啟動實際的網站、無網路簽署及派送程序。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pair, webJob } from "../../deploy/caloud/dedicated/web-runner.mjs";

const offline = { PATH: "/bin:/usr/bin", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" };
const digest = v => createHash("sha256").update(v).digest("hex");
function execute(cwd, env, args, input, exe = process.execPath) {
  const run = spawnSync(exe, args, { env, cwd, input: input ? JSON.stringify(input) + "\n" : "",
    timeout: 30000, encoding: "utf8", stdio: ["pipe","pipe","pipe"] });
  if (run.status !== 0) throw Error("BUNDLE_" + (args.at(-1)?.endsWith("json") ? args[5] : args.at(-1)) +
    "_" + (run.stderr?.match(/^[A-Z_]{3,60}/)?.[0] ?? "UNAVAILABLE"));
  return JSON.parse(run.stdout);
}

function mapping(cwd, mode, shared, routes) {
  const mount = join(cwd, "local-" + mode + ".cjs");
  writeFileSync(mount, `
const table = Object.entries(${JSON.stringify(shared)});
const map = path => {
  if (typeof path !== "string") return path;
  const hit = table.find(([from]) => path === from || path.startsWith(from + "/"));
  if (hit) return hit[1] + path.slice(hit[0].length);
  if (path === "/var/run/docker.sock" || path.startsWith("/app/") || path.startsWith("/run/secrets/")) return __dirname + "/absent";
  return path;
};
const fs = require("node:fs");
for(const name of ["openSync", "readFileSync", "writeFileSync", "existsSync", "lstatSync", "statSync", "readdirSync", "rmSync"]) {
  const fn = fs[name];
  fs[name] = (p, ...rest) => fn(map(p), ...rest);
}
const rename = fs.renameSync;
fs.renameSync = (a,b) => rename(map(a),map(b));
require("node:module").syncBuiltinESMExports();
const routes = ${JSON.stringify(routes)};
const fetch = globalThis.fetch;
globalThis.fetch = (address, init) => {
  const dest = routes[new URL(address.url ?? address).href];
  if (!dest || new URL(dest).hostname !== "127.0.0.1") throw Error("TEST_LOOPBACK_ONLY");
  return fetch(dest, { ...init, redirect: "error" });
};`, { flag: "wx", mode: 0o600 });
  return mount;
}

// Info: (20261228 - Luphia) 可選的 Linux 實測。僅掛載這次合成金鑰、測試卷及編譯檔。Linux 端沒有網路、權限或 Docker 連線。
function linuxJob({ job, cwd, scratch, root, wrap, common, name }) {
  const exe = "/usr/local/bin/docker";
  const image = process.env.WEB_SIGNER_TEST_IMAGE;
  assert(/^sha256:[0-9a-f]{64}$/.test(image) && job.network === "none" && process.getuid() !== 0);
  const args = ["-H", "unix:///var/run/docker.sock", "run", "--rm", "--interactive", "--init", "--pull", "never",
    "--network", "none", "--read-only", "--log-driver", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--user", process.getuid() + ":" + process.getgid(), "--ulimit", "core=0:0", "--workdir", "/app", "--entrypoint", "node"];
  const bind = (src, dest, rw = false) => {
    assert(src.startsWith(scratch + "/") && !src.includes(","));
    args.push("--mount", "type=bind,source=" + src + ",target=" + dest + (rw ? "" : ",readonly"));
  };
  bind(join(root, "scripts/web-deployment.cjs"), "/app/scripts/web-deployment.cjs");
  bind(wrap, "/run/secrets/cafeca-deploy-wrap");
  for (const v of job.volumes) {
    const source = common[v.name.slice(job.namespace.length + 1)] ?? join(cwd, v.path.slice(5));
    bind(source, v.path, v.rw);
  }
  for (const [key, value] of Object.entries(job.env)) args.push("--env", key + "=" + value);
  args.push(image, "scripts/web-deployment.cjs", name);
  return { exe, args, env: { ...offline, HOME: scratch }, cwd };
}

export function runtime({ app, root, scratch, deploy, ledger, port, producer, reader, release, site, fixture }) {
  const { image, compose, commit, anchor } = release.body;
  const payload = Buffer.from(JSON.stringify({ namespace: "testsite-production", station: site, anchor, commit, image, compose, release,
    signers: { contract: fixture.CAFECA_CONTRACT_SIGNER, worker: fixture.CAFECA_WORKER_SIGNER, acceptance: fixture.CAFECA_ACCEPTANCE_SIGNER } }));
  const pin = digest(payload);
  const file = join(scratch, "job.json");
  writeFileSync(file, payload, { flag: "wx" });
  const common = { "cafeca-order-requests": join(root, "deployment-outbox"), "cafeca-orders": join(root, "deployment-inbox"),
    "borg-cafeca-evidence": join(root, "borg-evidence"), "cafeca-reward-status": ledger };
  const routes = { "http://borg-reader:8555/": "http://127.0.0.1:" + reader.rpc,
    "http://borg-reader:9017/health": "http://127.0.0.1:" + reader.metrics + "/health" };
  const local = mapping(root, "app", { "/app/borg-evidence": common["borg-cafeca-evidence"], [join(root, "funding-ledger")]: ledger },
    { ...routes, "http://127.0.0.1:10002/api/rpc/health": "http://127.0.0.1:" + port + "/api/rpc/health",
      "http://borg-producer:8555/": "http://127.0.0.1:" + producer.rpc,
      "http://borg-producer:9017/health": "http://127.0.0.1:" + producer.metrics + "/health" });
  const wrap = join(scratch, "wrap");
  writeFileSync(wrap, deploy.wrap.toString("hex"), { flag: "wx", mode: 0o400 });
  mkdirSync(join(scratch, "relay/deployment-ledger"), { recursive: true, mode: 0o700 });
  const roles = new Map();
  const role = name => {
    if (roles.has(name)) return roles.get(name);
    if (name === "provision") mkdirSync(join(scratch, "deploy/deployment-authority"), { mode: 0o700 });
    const job = webJob(payload, pin, name);
    const relay = name === "relay";
    assert.equal(job.network === "none", !relay);
    assert.equal(!!job.secret, !relay);
    const cwd = join(scratch, relay ? "relay" : "deploy");
    if (!relay && process.env.WEB_SIGNER_TEST_IMAGE) {
      const run = linuxJob({ job, cwd, scratch, root, wrap, common, name });
      roles.set(name, run);
      return run;
    }
    const mounts = relay ? {} : { "/run/secrets/cafeca-deploy-wrap": wrap };
    for (const resource of job.volumes) {
      const path = common[resource.name.slice(job.namespace.length + 1)];
      if (path) mounts[resource.path.startsWith("/app/borg-evidence") ? resource.path : join(cwd, resource.path.slice(5))] = path;
    }
    const preload = mapping(cwd, name, mounts, relay ? routes : {});
    const args = ["--require", preload, join(root, "scripts/web-deployment.cjs"), name];
    const env = { ...offline, ...job.env };
    roles.set(name, { cwd, args, env });
    return roles.get(name);
  };
  const bootstrap = (name, input) => {
    const { cwd, args, env, exe } = role(name);
    return execute(cwd, env, args, input, exe);
  };
  const cli = (cmd, path, input, proofs = []) => execute(app, offline, ["--conditions", "react-server", "--import", "tsx",
    "scripts/web-commission.mjs", cmd, file, pin, path, ...proofs], input);
  return { local, bootstrap, cli, role };
}

async function commission({ scratch, output, keys, council, release, device }, { bootstrap, cli }) {
  const write = (name, v) => {
    const file = join(scratch, name + ".json");
    writeFileSync(file, JSON.stringify(v), { flag: "wx" });
    return file;
  };
  const { wallet, owner, chainId, genesis, mining } = release.body.pilot;
  const { recipient } = bootstrap("provision");
  const request = write("request", { ...device, recipient, expires: release.body.expires,
    plan: { chainId, genesis, mining, wallet, owner } });
  const agenda = cli("agenda", request);
  assert.equal(agenda.calls.length, 6);
  assert.equal(agenda.maximumWei, "22055820050000000");
  const signatures = {};
  for (const { digest } of agenda.calls)
    signatures[digest] = await Promise.all(council.slice(0, 2).map(k => k.signMessage({ message: { raw: digest } })));
  const drafted = cli("prepare", request, signatures);
  const proposal = write("sealed", drafted);
  const proofs = keys.slice(0, 4).map((key, i) =>
    write("proof-" + i, cli("sign", proposal, key.privateKey.export({ format: "jwk" }))));
  const pkg = cli("combine", proposal, null, proofs);
  const checked = bootstrap("commission", pkg);
  assert.equal(checked.status, "WEB_PROVISIONED");
  assert.equal(checked.signedTransactions, 0);
  output({ stage: checked.status, governance: 6, approvals: proofs.length, transactions: 0, linux: !!process.env.WEB_SIGNER_TEST_IMAGE });
}

export async function supervised(cfg, test) {
  const { root, app, settings, output } = cfg;
  const supplied = runtime(cfg);
  const live = [], make = (role, args, cwd, env, stream, exe = process.execPath) => {
    const proc = spawn(exe, args, { env, cwd, stdio: ["pipe", stream ? "pipe" : "ignore", "pipe"] });
    proc.stderr.on("data", part => {
      const diagnostic = String(part).match(/\b[A-Z_]{6,58}\b/);
      if (diagnostic) output({ process: role, code: diagnostic[0] });
    });
    live.push(proc);
    return proc;
  };
  const server = make("app", [join(app, "scripts/serve.mjs")], root, { ...settings, ...offline,
    NODE_OPTIONS: "--require " + supplied.local, CAFECA_PROOF_VOLUME: "1", CAFECA_BACKGROUND_JOBS: "on" }, false);
  let jobs;
  const arm = async () => {
    assert(!jobs);
    await commission(cfg, supplied);
    jobs = pair(role => {
      const { args, cwd, env, exe } = supplied.role(role);
      return make(role, args, cwd, env, true, exe);
    });
  };
  try {
    const alive = () => {
      assert(server.exitCode === null && !server.signalCode, "WEB_APP_EXITED");
      if (!live.some(child => child.exitCode === 0))
        for (const child of live) assert(child.exitCode === null && !child.signalCode, "WEB_CHILD_EXITED");
    };
    let online = false;
    for (let i = 0; i < 100 && !online; i++) {
      alive();
      online = await fetch("http://127.0.0.1:" + settings.PORT + "/api/rpc/health", { redirect: "error" })
        .then(r => r.ok, () => false);
      if (!online) await delay(200);
    }
    assert(online);
    await test(alive, arm);
    assert(jobs);
    assert.equal(await Promise.race([jobs, delay(20000, "timeout", { ref: false })]), 0);
    for (const fn of ["propose.json", "confirm.json"]) assert(!existsSync(join(root, "deployment-outbox", fn)));
    assert.equal(server.exitCode, null);
    output({ stage: "WEB_RELEASED", closed: 2, temporaryVotes: 0, website: true });
  } finally {
    for (const child of live.reverse()) {
      if (child.exitCode === null && !child.signalCode) {
        const exit = once(child, "exit");
        child.kill("SIGTERM");
        await exit;
      }
    }
    await jobs;
    assert(server.killed || server.exitCode !== null);
  }
}

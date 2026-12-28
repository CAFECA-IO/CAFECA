// Info: (20261228 - Luphia) Runner 在發布時取得固定公開清單。管理介面無法指定命令、Docker、RPC、環境變數或私鑰來源。
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, fchownSync, fstatSync, lstatSync, openSync, readFileSync, statfsSync,
  unlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const digest = v => typeof v === "string" && /^(?!0{64}$)[0-9a-f]{64}$/.test(v);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const encode = v => Buffer.from(JSON.stringify(v)).toString("base64url");
const need = value => { if (!value) throw new Error("WEB_JOB_INVALID"); };
const fields = (o, names) => {
  const keys = names.split(" ");
  need(o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length &&
    keys.every(key => Object.hasOwn(o, key)));
};
const local = { cwd: "/", env: { HOME: "/nonexistent", PATH: "/usr/local/bin:/usr/bin:/bin", DOCKER_HOST: "unix:///var/run/docker.sock" } };
const modes = ["create-wallet", "provision", "commission", "signer", "relay"];

const runtimeDirectory = pin => "/run/cafeca-web-" + pin;
const credential = "cafeca-deploy-wrap";

export function webJob(bytes, pin, mode, supervised = false) {
  need(modes.includes(mode) && bytes.length <= 65536 && digest(pin) && sha(bytes) === pin);
  const spec = JSON.parse(bytes.toString("utf8"));
  fields(spec, "namespace station anchor commit image compose release signers");
  const { namespace, station, anchor, commit, image, compose, release, signers } = spec;
  fields(station, "v project environment purpose origin rpId volume generation custodians");
  fields(signers, "contract worker acceptance");
  fields(release, "body proofs");
  const r = release.body;
  const pilot = station.purpose === "pilot";
  need(typeof namespace === "string" && /^[a-z0-9][a-z0-9_-]{2,62}$/.test(namespace) && station.v === 2 && station.environment === "production" &&
    (pilot || station.purpose === "service") && typeof station.rpId === "string" &&
    (pilot ? /^[a-z0-9-]{1,63}\.caloud\.tw$/.test(station.rpId) : /^[a-z0-9.-]+\.[a-z]+$/.test(station.rpId) &&
      !station.rpId.endsWith(".caloud.tw")) && station.origin === "https://" + station.rpId &&
    [station.volume, station.project].every(v => typeof v === "string" && /^[a-z0-9][a-z0-9_-]{2,63}$/.test(v)) &&
    Number.isSafeInteger(station.generation) && station.generation > 0 && Array.isArray(station.custodians) && station.custodians.length === 2);
  const keys = [...Object.values(signers), ...station.custodians];
  need(keys.every(s => typeof s === "string" && /^[\w-]{43}$/.test(s)) && new Set(keys).size === 5 &&
    typeof commit === "string" && /^[a-f0-9]{40}$/.test(commit) && [anchor, image, compose].every(digest) &&
    r.anchor === anchor && r.commit === commit && r.image === image && r.compose === compose &&
    Array.isArray(release.proofs) && release.proofs.length === 2 && new Set(release.proofs).size === 2 && release.proofs.every(s => /^[\w-]{86}$/.test(s)));
  if (pilot) need(r.isolation === "synthetic-only" && r.pilot?.origin === station.origin && r.pilot?.project === station.project &&
    r.pilot?.chainId === 13303498 && /^0x[0-9a-f]{64}$/.test(r.pilot.genesis) && !r.operatorKeys);
  else need(!r.pilot && r.isolation === "production-only" && r.operatorKeys);
  const online = mode === "relay", fresh = mode === "create-wallet";
  need(!fresh || !pilot);
  const env = {
    CAFECA_STATION: encode(station), CALOUD_ENV: "production", CALOUD_COMMIT: commit,
    CALOUD_ORIGIN: station.origin, PUBLIC_ORIGIN: station.origin, CAFECA_WORKER_ANCHOR: anchor,
    CAFECA_DEPLOY_WORKER: "1", CAFECA_DEPLOYMENT_MODE: "web-v1", CAFECA_WEB_ROLE: mode,
    CAFECA_RELEASE: encode(release), CAFECA_BORG_NODE: "1", CAFECA_CONTRACT_SIGNER: signers.contract,
    CAFECA_WORKER_SIGNER: signers.worker, CAFECA_ACCEPTANCE_SIGNER: signers.acceptance,
    ...(pilot ? { CAFECA_BORG_PROFILE: "dedicated-v1", BORG_CHAIN_ID: "13303498", CAFECA_BORG_GENESIS: r.pilot.genesis }
      : { CAFECA_MODE: "production", BORG_CHAIN_ID: "28222" }),
    ...(online ? { CAFECA_PEER_PROOF: "/app/borg-evidence/peer" } : {}),
  };
  const volumes = [];
  function mount(name, target, rw = false) {
    volumes.push({ name: namespace + "_" + name, path: "/app/" + target, rw });
  }
  if (online) {
    mount("cafeca-order-ledger", "deployment-ledger", true);
    mount("borg-cafeca-evidence", "borg-evidence");
    if (pilot) mount("cafeca-reward-status", "funding-ledger");
  } else {
    mount("cafeca-vault-deploy", "wallet-vault", fresh);
    if (!fresh) mount("cafeca-order-authority", "deployment-authority", true);
  }
  if (!fresh && mode !== "provision") mount("cafeca-orders", "deployment-inbox", mode !== "signer");
  if (mode === "signer" || online) mount("cafeca-order-requests", "deployment-outbox");
  const secret = online ? null : (supervised ? runtimeDirectory(pin) : "/run/cafeca/" + namespace + "/" + anchor) + "/" + credential;
  const network = online ? namespace + "_default" : "none";
  const args = ["run", "--rm", "--interactive", "--init", "--name", namespace + "-web-" + mode, "--pull", "never",
    "--runtime", "runsc", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
    "--log-driver", "none", "--ulimit", "core=0:0", "--no-healthcheck", "--network", network,
    "--user", "1000:1000", "--workdir", "/app", "--entrypoint", "node"];
  for (const v of volumes) args.push("--mount", "type=volume,source=" + v.name + ",target=" + v.path + ",volume-nocopy" + (v.rw ? "" : ",readonly"));
  if (secret) args.push("--mount", "type=bind,source=" + secret + ",target=/run/secrets/cafeca-deploy-wrap,readonly");
  for (const [name, value] of Object.entries(env)) args.push("--env", name + "=" + value);
  args.push("sha256:" + image, "scripts/web-deployment.cjs", mode);
  return { args, network, volumes, secret, env, image, namespace };
}

// Info: (20261228 - Luphia) systemd 只提供主機已解封的部署包裝鑰。Docker 只能掛載主機可見的路徑，故在專用記憶體目錄排他建立唯讀副本。
export function stageCredential(pin) {
  const dir = runtimeDirectory(pin);
  const source = process.env.CREDENTIALS_DIRECTORY;
  need(digest(pin) && process.getuid() === 0 && source === "/run/credentials/cafeca-web@" + pin + ".service" &&
    process.env.RUNTIME_DIRECTORY === dir);
  const runtime = lstatSync(dir);
  need(runtime.isDirectory() && runtime.uid === 0 && (runtime.mode & 0o7777) === 0o700 &&
    statfsSync(dir).type === 0x01021994);
  const target = dir + "/" + credential;
  const fd = openSync(source + "/" + credential, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes, original;
  const clean = () => {
    if (!original) return;
    const current = lstatSync(target, { throwIfNoEntry: false });
    if (current && original.dev === current.dev && original.ino === current.ino) unlinkSync(target);
  };
  try {
    const st = fstatSync(fd);
    need(st.isFile() && st.uid === 0 && !(st.mode & 0o077) && [32, 33, 64, 65].includes(st.size));
    bytes = readFileSync(fd);
    need(bytes.length === st.size);
    const key = bytes.at(-1) === 10 ? bytes.subarray(0, -1) : bytes;
    need((key.length === 32 || key.length === 64) && new Set(key).size >= 10 &&
      key.every(c => c >= 48 && c <= 57 || c >= 97 && c <= (key.length === 64 ? 102 : 122) ||
        key.length === 32 && c >= 65 && c <= 90));
    const dst = openSync(target, "wx", 0o400);
    try {
      original = fstatSync(dst);
      writeFileSync(dst, key);
      fchownSync(dst, 1000, 1000);
    } finally { closeSync(dst); }
    return clean;
  } catch (error) {
    clean();
    throw error;
  } finally {
    bytes?.fill(0);
    closeSync(fd);
  }
}

function checkDocker(job) {
  const inspect = (kind, name, format) => {
    const result = spawnSync("docker", [kind, "inspect", "--format", format, name],
      { ...local, timeout: 10_000, encoding: "utf8", maxBuffer: 1024 });
    need(result.status === 0);
    return result.stdout.trim();
  };
  need(inspect("image", "sha256:" + job.image, "{{.Id}}") === "sha256:" + job.image);
  for (const v of job.volumes) need(inspect("volume", v.name, "{{.Name}}") === v.name);
  if (job.network !== "none") need(inspect("network", job.network, "{{.Name}}") === job.network);
  if (job.secret) {
    const st = lstatSync(job.secret);
    need(st.isFile() && st.nlink === 1 && st.uid === 1000 && (st.mode & 0o7777) === 0o400 &&
      statfsSync(job.secret).type === 0x01021994);
  }
}

// Info: (20261228 - Luphia) 短期授權只在啟動階段載入。若通道任一側退出，一併關閉另一側，不把已簽內容轉印或落地。
export async function pair(start) {
  const live = [];
  const stop = () => {
    for (const child of live) {
      child.stdin.destroy();
      child.stdout.destroy();
      if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const children = ["signer", "relay"].map(role => {
      const proc = start(role);
      live.push(proc);
      proc.stdin.on("error", stop);
      proc.stdout.on("error", stop);
      return proc;
    });
    const [signer, relay] = children;
    const finish = children.map(proc => once(proc, "close").then(([code]) => code));
    signer.stdout.pipe(relay.stdin);
    relay.stdout.pipe(signer.stdin);
    const code = await Promise.race(finish);
    stop();
    await Promise.allSettled(finish);
    return code;
  } finally {
    stop();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function main() {
  const [, , mode, path, pin] = process.argv;
  need(process.platform === "linux" && process.argv.length === 5 && digest(pin) &&
    ["create-wallet", "provision", "commission", "run", "service"].includes(mode));
  process.umask(0o077);
  const supervised = mode === "service";
  const file = lstatSync(path);
  need(file.isFile() && file.nlink === 1 && file.size <= 65536 && !(file.mode & 0o022));
  if (supervised) need(file.uid === 0 && path === "/etc/cafeca/web/" + pin + ".json");
  const bytes = readFileSync(path);
  const daemon = mode === "run" || supervised;
  const jobs = new Map((daemon ? ["signer", "relay"] : [mode]).map(key => [key, webJob(bytes, pin, key, supervised)]));
  const cleanup = supervised ? stageCredential(pin) : null;
  try { await run(mode, jobs, daemon); }
  finally { cleanup?.(); }
}

async function run(mode, jobs, daemon) {
  for (const job of jobs.values()) checkDocker(job);
  const start = role => spawn("docker", jobs.get(role).args, { ...local, stdio: ["pipe", "pipe", "ignore"] });
  if (daemon) {
    need(await pair(start) === 0);
    return;
  }
  let packet = "";
  if (mode === "commission") {
    need(!process.stdin.isTTY);
    for await (const part of process.stdin) {
      packet += part.toString("latin1");
      need(packet.length <= 131072);
    }
    const value = JSON.parse(Buffer.from(packet, "latin1").toString("utf8"));
    fields(value, "certificate sealed");
    packet = JSON.stringify(value) + "\n";
  }
  const child = start(mode);
  const result = once(child, "close");
  let out = "";
  child.stdout.on("data", part => { if (out.length <= 4096) out += part.toString("ascii"); });
  child.stdin.on("error", () => child.kill());
  child.stdin.end(packet);
  need((await result)[0] === 0 && out.length < 4096);
  const report = JSON.parse(out);
  if (mode === "commission") {
    fields(report, "status release digest signedTransactions");
    need(report.status === "WEB_PROVISIONED" && report.signedTransactions === 0 && digest(report.digest));
  } else if (mode === "create-wallet") {
    fields(report, "release address chainId signedTransactions");
    need(report.chainId === 28222 && report.signedTransactions === 0 && /^0x[0-9a-fA-F]{40}$/.test(report.address));
  } else {
    fields(report, "release recipient");
    fields(report.recipient, "signer recipient publicKey");
    need(digest(report.recipient.recipient) && /^[\w-]{43}$/.test(report.recipient.signer) &&
      /^[\w-]{400,800}$/.test(report.recipient.publicKey));
  }
  need(digest(report.release));
  console.log(JSON.stringify(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("WEB_RUNNER_STOPPED"); process.exitCode = 1; });
}

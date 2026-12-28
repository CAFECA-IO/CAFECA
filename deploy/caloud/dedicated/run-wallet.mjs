// Info: (20261228 - Luphia) 只供已核准的 Linux Runner。協調程式只讀經釘選的公開資料，不查詢容器環境、不讀取包裝鑰。
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { fundWallet, prepareWallets } from "./wallet-jobs.mjs";

const need = (ok, code = "WALLET_INPUT") => { if (!ok) throw new Error(code); };
const sha = b => createHash("sha256").update(b).digest("hex");
const digest = v => typeof v === "string" && /^(?!0{64}$)[a-f0-9]{64}$/.test(v);
const fields = (o, spec) => need(o && Object.keys(o).sort().join() === spec.split(" ").sort().join());
const encoded = value => Buffer.from(JSON.stringify(value)).toString("base64url");

// Info: (20261228 - Luphia) 兩個工作共用原專案的公開站台識別，所有卷均必須已存在。只允許領獎工作加入專案內網。
function manifest(input, job) {
  const { namespace, station, commit, image, anchor } = input;
  const [, , mode, role] = job.command;
  const mine = mode === "mine";
  const key = "cafeca-" + role + "-wrap";
  const environment = {
    ...job.env, CAFECA_STATION: encoded(station), CALOUD_ENV: "production", CALOUD_COMMIT: commit,
    CALOUD_ORIGIN: station.origin, PUBLIC_ORIGIN: station.origin, CAFECA_WORKER_ANCHOR: anchor,
    CAFECA_DEPLOY_WORKER: "1", CAFECA_BORG_PROFILE: "dedicated-v1", CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: "13303498",
  };
  if (mine) {
    const { release, signers } = input;
    Object.assign(environment, {
      CAFECA_RELEASE: encoded(release), CAFECA_BORG_GENESIS: release.body.pilot.genesis,
      CAFECA_CONTRACT_SIGNER: signers.contract, CAFECA_WORKER_SIGNER: signers.worker, CAFECA_ACCEPTANCE_SIGNER: signers.acceptance,
    });
  }
  const external = name => ({ external: true, name: namespace + "_" + name });
  const volumes = Object.fromEntries(job.volumes.map(v => v.split(":")[0]).map(k => [k, external(k)]));
  return {
    services: { wallet: {
      image: "sha256:" + image, pull_policy: "never", entrypoint: ["node"], command: job.command.slice(1),
      working_dir: "/app", user: "1000:1000", runtime: "runsc", read_only: true, restart: "no",
      cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"], healthcheck: { disable: true },
      logging: { driver: "none" }, environment, secrets: [key], volumes: job.volumes,
      ...(mine ? { networks: ["project"] } : { network_mode: "none" }),
    } },
    secrets: { [key]: { file: "/run/cafeca/" + namespace + "/" + anchor + "/" + key } },
    volumes, ...(mine ? { networks: { project: external("default") } } : {}),
  };
}

export async function runWalletStage(action, bytes, pin, invoke) {
  const mine = action === "fund";
  need((mine || action === "prepare") && digest(pin) && bytes.length <= 65536 && sha(bytes) === pin, "WALLET_JOB_PIN");
  const input = JSON.parse(bytes.toString("utf8"));
  fields(input, "namespace station commit image anchor " + (mine ? "allocation allocationDigest release signers" : "base"));
  const { namespace, station, commit, image, anchor } = input;
  fields(station, "v project environment purpose origin rpId volume generation custodians");
  need(/^[a-z0-9][a-z0-9_-]{2,62}$/.test(namespace) && station.v === 2 && station.purpose === "pilot" &&
    typeof station.project === "string" && /^[a-z0-9][a-z0-9_-]{2,63}$/.test(station.project) &&
    typeof station.volume === "string" && /^[a-z0-9][a-z0-9_-]{2,63}$/.test(station.volume) &&
    Number.isSafeInteger(station.generation) && station.generation > 0 &&
    Array.isArray(station.custodians) && new Set(station.custodians).size === 2 && station.custodians.length === 2 &&
    station.custodians.every(x => typeof x === "string" && /^[\w-]{43}$/.test(x)) &&
    station.environment === "production" && /^[a-z0-9]{8}\.caloud\.tw$/.test(station.rpId) &&
    station.origin === "https://" + station.rpId && /^[0-9a-f]{40}$/.test(commit) && digest(image) && digest(anchor));
  const run = job => invoke(manifest(input, job));
  if (!mine) return prepareWallets(input.base, anchor, run);
  fields(input.signers, "contract worker acceptance");
  fields(input.release, "body proofs");
  const { body } = input.release;
  need(Array.isArray(input.release.proofs) && input.release.proofs.length === 2 && new Set(input.release.proofs).size === 2 &&
    input.release.proofs.every(x => typeof x === "string" && /^[\w-]{86}$/.test(x)) &&
    Object.values(input.signers).every(x => typeof x === "string" && /^[\w-]{43}$/.test(x)) &&
    body?.anchor === anchor && body.commit === commit && body.image === image &&
    body.pilot?.origin === station.origin && body.pilot.project === station.project &&
    /^0x[0-9a-f]{64}$/.test(body.pilot.genesis), "WALLET_RELEASE");
  return fundWallet(input.allocation, input.allocationDigest, body, run);
}

// Info: (20261228 - Luphia) 不查找遠端 Docker、不代為提權、不讀工作目錄的 .env。遇到工作中斷或輸出不明永不自動重送。
const local = { cwd: "/", env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/nonexistent", DOCKER_HOST: "unix:///var/run/docker.sock" } };
function installedCompose() {
  for (const [binary, ...prefix] of [["docker", "compose"], ["docker-compose"]]) {
    const version = spawnSync(binary, [...prefix, "version"], { ...local, stdio: "ignore", timeout: 5000 });
    if (version.status === 0) return [binary, ...prefix];
  }
  throw new Error("COMPOSE_REQUIRED");
}
function execute(spec, [binary, ...prefix]) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...prefix, "--env-file", "/dev/null", "-p", "cafeca-wallet-job", "-f", "-",
      "run", "--rm", "--no-deps", "--pull", "never", "-T", "wallet"], {
      ...local, stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    const fail = () => reject(new Error("CHECK_WALLET_JOB"));
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", buf => { if (out.length <= 4096) out += buf.toString("utf8"); });
    child.once("close", code => {
      if (code !== 0 || out.length > 4096) return fail();
      try { resolve(JSON.parse(out)); } catch { fail(); }
    });
    child.stdin.end(JSON.stringify(spec));
  });
}

async function main() {
  const [, , action, pin] = process.argv;
  need(process.platform === "linux" && process.argv.length === 4 && !process.stdin.isTTY);
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    need(size <= 65536);
    parts.push(part);
  }
  const command = installedCompose();
  console.log(JSON.stringify(await runWalletStage(action, Buffer.concat(parts), pin, spec => execute(spec, command))));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => { console.error("HOLD CHECK_WALLET_JOB"); process.exitCode = 1; });

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { parseDeployment } from "../src/lib/deployment";
import { atomic, regular } from "../src/server/migration/control";
import { inspect, readJson } from "../src/server/migration/inventory";
import { check, issue, origin, pairFor, production, project, ticket } from "../src/server/migration/model";
import { deliver, descriptor, fingerprint } from "../src/server/migration/receiver";
import { bounded, envelope, message } from "../src/server/migration/transport";

const usage = [
  "npm run migration -- inventory <來源 data 目錄> [--deployment=<公開部署檔>]",
  "npm run migration -- pair <全新私有目錄> [--hours=48]",
  "npm run migration -- pin <私有目錄> target",
  "npm run migration -- enroll <私有目錄> target|source",
  "npm run migration -- status <私有目錄> source|target",
  "npm run migration -- <操作> <私有目錄> source|target --revision=N --digest=SHA256或none --confirm=cafeca.io [核對旗標]",
  "source  seal --drained --backup | retry | abort --originalRoute | release",
  "target  preserve-audit（限演練，--digest 指定已核對的匿名失敗稽核摘要）",
  "target  route --tls --dns --oauth | activate --traffic | halt | finish --reconciled --restored | retire",
].join("\n");
const commands = {
  source: ["enroll", "status", "seal", "retry", "abort", "release"],
  target: ["pin", "enroll", "status", "preserve-audit", "route", "activate", "halt", "finish", "retire"],
};

async function run() {
  const {
    values,
    positionals: [action, folder, side, ...extra],
  } = parseArgs({
    allowPositionals: true,
    options: {
      hours: { type: "string" },
      revision: { type: "string" },
      digest: { type: "string" },
      confirm: { type: "string" },
      deployment: { type: "string" },
      drained: { type: "boolean" },
      backup: { type: "boolean" },
      originalRoute: { type: "boolean" },
      tls: { type: "boolean" },
      oauth: { type: "boolean" },
      dns: { type: "boolean" },
      traffic: { type: "boolean" },
      restored: { type: "boolean" },
      reconciled: { type: "boolean" },
    },
  });
  if (!action || action === "help") {
    console.info(usage);
    return;
  }
  check(folder && !extra.length, "INVALID_ARGUMENT");
  const root = resolve(folder);
  if (action === "inventory") {
    const fallback = values.deployment ? parseDeployment(readJson(resolve(values.deployment)), 28222) : undefined;
    const inv = inspect(root, Date.now(), fallback);
    console.info(
      JSON.stringify(
        {
          summary: inv.summary,
          auditVerified: inv.proof.ok,
          chainId: inv.deployment.chainId,
          startBlock: inv.deployment.startBlock,
        },
        null,
        2,
      ),
    );
    return;
  }
  // Info: (20261221 - Luphia) 操作人私鑰只留在專案外的私有目錄。只將 pair 檔放進兩端的機密設定，不能當作 Web 表單內容。
  const repo = realpathSync(resolve(".."));
  const actual = realpathSync(dirname(root));
  check(actual !== repo && !actual.startsWith(repo + sep), "DIRECTORY_OUTSIDE_REPO_REQUIRED");
  const pairFile = join(root, "pair");
  const keyFile = join(root, "operator.pem");
  const grantFile = join(root, "release.jwe");
  const routeFile = join(root, "route.jwe");
  const abortFile = join(root, "abort.jwe");
  if (action === "pair") {
    const hours = Number(values.hours ?? 48);
    check(Number.isSafeInteger(hours) && hours > 0 && hours <= 168, "INVALID_EXPIRY");
    const id = ticket();
    const expires = Date.now() + hours * 3_600_000;
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const operator = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    mkdirSync(root, { mode: 0o700 });
    atomic(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
    atomic(pairFile, ["m1", id, expires, operator, secret].join("."));
    console.info(JSON.stringify({ id, project, expires: new Date(expires).toISOString(), target: production }));
    return;
  }
  check((side === "source" || side === "target") && commands[side].includes(action), "INVALID_ACTION");
  check(lstatSync(root).isDirectory() && !(lstatSync(root).mode & 0o077), "PRIVATE_DIRECTORY_REQUIRED");
  const readPrivate = (path: string) => {
    check(regular(path) && !(lstatSync(path).mode & 0o077), "PRIVATE_FILE_REQUIRED");
    return readFileSync(path, "utf8");
  };
  const raw = readPrivate(pairFile);
  const p = pairFor({
    NODE_ENV: "production",
    CAFECA_MIGRATION_ROLE: "source",
    PUBLIC_ORIGIN: origin,
    CAFECA_MIGRATION_PAIR: raw,
  });
  const op = createPrivateKey(readPrivate(keyFile));
  check(
    createPublicKey(op).export({ type: "spki", format: "der" }).toString("base64url") === p.operator,
    "OPERATOR_MISMATCH",
  );
  if (action === "pin" || action === "enroll") {
    const d = descriptor(p);
    const pin = fingerprint(d);
    if (action === "pin") {
      console.info(JSON.stringify({ project, target: production, id: p.id, expires: p.expires, pin }));
      return;
    }
    const post = async (command: string, payload = "") => {
      const data = JSON.stringify(envelope({ id: p.id, side }, command, 0, payload));
      const auth = sign(null, Buffer.from(data), op).toString("base64url");
      const res = await fetch((side === "target" ? production : origin) + "/api/migration/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data, auth, descriptor: d }),
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      const body = message(await bounded(res.body, 8192));
      check(res.ok, typeof body.error === "string" && /^[A-Z_]+$/.test(body.error) ? body.error : "REMOTE_FAILED");
      check(body.id === p.id && body.pin === pin && body.side === side, "PAIR_MISMATCH");
      return body;
    };
    const to = await post("recipient");
    const result = await post("install", JSON.stringify(await deliver(to, raw)));
    check(result.installed === true && result.expires === p.expires && result.rehearsalOnly === true, "PAIR_MISMATCH");
    console.info(JSON.stringify({ id: p.id, side, installed: true, rehearsalOnly: true, expires: p.expires }));
    return;
  }
  const revision = Number(values.revision ?? 0);
  let payload = "";
  if (action !== "status") {
    check(
      values.revision &&
        Number.isSafeInteger(revision) &&
        revision >= 0 &&
        values.confirm === "cafeca.io" &&
        values.digest &&
        /^(none|[a-f0-9]{64})$/.test(values.digest),
      "CONFIRMATION_REQUIRED",
    );
    const grant = action === "activate" ? readPrivate(grantFile) : undefined;
    const abort = action === "retire" ? readPrivate(abortFile) : undefined;
    const route = action === "release" && regular(routeFile) ? readPrivate(routeFile) : undefined;
    payload = JSON.stringify({
      hostname: values.confirm,
      confirm: action,
      digest: values.digest === "none" ? null : values.digest,
      drained: values.drained,
      backup: values.backup,
      originalRoute: values.originalRoute,
      tls: values.tls,
      dns: values.dns,
      oauth: values.oauth,
      traffic: values.traffic,
      restored: values.restored,
      reconciled: values.reconciled,
      grant,
      route,
      abort,
    });
  }
  const data = JSON.stringify(envelope({ id: p.id, side }, action, revision, payload));
  const auth = sign(null, Buffer.from(data), op).toString("base64url");
  const result = await fetch((side === "source" ? origin : production) + "/api/migration/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data, auth }),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(120_000),
  });
  const body = message(await bounded(result.body, 32_768));
  check(result.ok, typeof body.error === "string" && /^[A-Z_]+$/.test(body.error) ? body.error : "REMOTE_FAILED");
  check(body.id === p.id && body.side === side, "JOB_CONFLICT");
  if (action === "abort") {
    check(body.phase === "ABORTED" && typeof body.abort === "string", "CANCELLATION_REQUIRED");
    atomic(abortFile, body.abort);
  }
  if (action === "route") {
    check(body.phase === "ROUTED" && typeof body.route === "string", "ROUTING_REQUIRED");
    atomic(routeFile, body.route);
  }
  if (action === "release") {
    check(body.phase === "RELEASED" && typeof body.grant === "string", "RELEASE_REQUIRED");
    if (regular(grantFile)) check(readPrivate(grantFile) === body.grant, "GRANT_CONFLICT");
    else atomic(grantFile, body.grant);
  }
  delete body.grant;
  delete body.route;
  delete body.abort;
  console.info(JSON.stringify(body, null, 2));
}

run().catch((e) => {
  console.error(issue(e));
  console.error(usage);
  process.exitCode = 1;
});

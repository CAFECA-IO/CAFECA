import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkOperatorKeys } from "../src/server/activation/operator-policy";
import { grantDigest } from "../src/server/activation/control";
import { certified, digestPattern, exact, hashOf, parseStation, requireCondition, signedBytes } from "../src/server/activation/trust";

// Info: (20261225 - Luphia) 每位保管人分開執行。密鑰及原碼僅落在儲存庫外的私有目錄，命令列只接受檔名與公開參數。
const [cmd, ...args] = process.argv.slice(2);
const json = (file: string) => {
  const st = lstatSync(file);
  requireCondition(st.isFile() && st.nlink === 1 && st.size <= 524_288);
  return JSON.parse(readFileSync(file, "utf8"));
};
const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const two = ["claim", "recovery", "release", "pilot-release", "directory"];
const one = ["contracts", "owner", "deployment", "pilot", "private"];
const binding = "anchor release revision block blockHash issued expires";
const privacy = "epoch anchor release issuer keys scope parties testers contracts issued expires target pilot report";
const formats: Record<string, string> = {
  claim: "anchor serial previous issued expires restore verified digest",
  recovery: "anchor snapshot target serial restore verified issued expires digest",
  release: "anchor commit image compose runner restore isolation trust operators issued expires",
  "pilot-release": "anchor commit image compose runner restore isolation trust operators issued expires pilot",
  directory: "anchor operation snapshot audit restore keys issued expires verified",
  contracts: binding + " deployment roles code events walletVector",
  owner: binding + " factory code protocol previous",
  deployment: "anchor release revision chainId genesis issued expires plan digest completed",
  "managed-sign": "order anchor release issued expires",
  pilot: privacy, private: privacy, dispatch: "order anchor release issued expires hashes",
};
function requestBody(purpose: string, path: string) {
  const body = json(path);
  requireCondition(Object.hasOwn(formats, purpose));
  const personal = purpose === "release" && Object.hasOwn(body, "operatorKeys");
  exact(body, formats[purpose] + (personal ? " operatorKeys" :
    ["contracts", "owner"].includes(purpose) && Object.hasOwn(body, "receipts") ? " receipts" : ""));
  if (personal) {
    requireCondition(body.isolation === "production-only", "OPERATOR_POLICY_INVALID");
    checkOperatorKeys(body.operators, body.operatorKeys);
  }
  const lifetime = ["managed-sign", "dispatch"].includes(purpose) ? 300_000 : purpose === "recovery" ? 900_000 :
    purpose === "directory" ? 3_600_000 : ["release", "pilot-release"].includes(purpose) ? 30 * 86_400_000 : 86_400_000;
  const { anchor, issued, expires } = body;
  if (purpose === "managed-sign") {
    requireCondition([body.order, body.release].every(x => typeof x === "string" && digestPattern.test(x)));
  }
  requireCondition(typeof anchor === "string" && digestPattern.test(anchor) && typeof issued === "number" &&
    typeof expires === "number" && Number.isSafeInteger(issued) && Number.isSafeInteger(expires) &&
    issued <= Date.now() && expires > Date.now() && expires - issued <= lifetime);
  requireCondition(!/"(?:d|k|seed|password|token|private[_-]?key|secret|mnemonic|rawTransaction|accessToken)"\s*:|BEGIN [\w ]*PRIVATE KEY/i.test(JSON.stringify(body)));
  return body;
}
const checkRoot = (folder: string) => {
  const path = realpathSync(folder);
  requireCondition(path !== resolve("..") && !path.startsWith(resolve("..") + "/"));
  return path;
};
function directory() {
  process.umask(0o077);
  return mkdtempSync(join(checkRoot(homedir()), ".cafeca-station-"));
}
function save(dir: string, name: string, content: string) {
  writeFileSync(join(dir, name), content + "\n", { mode: 0o600, flag: "wx", flush: true });
}
async function run() {
  if (process.env.CALOUD_ENV) throw new Error();
  if (cmd === "keygen" && !args.length) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const dir = directory();
    save(dir, "custodian.station-private.json", JSON.stringify(privateKey.export({ format: "jwk" })));
    console.log("私鑰已在本機建立", dir);
    console.log("保管人公鑰", publicKey.export({ format: "jwk" }).x);
    return;
  }
  if (cmd === "profile" && args.length === 1) {
    const profile = parseStation(json(args[0]));
    console.log("CAFECA_STATION=" + encode(profile));
    return;
  }
  if (cmd === "claim" || cmd === "recovery") {
    const [anchor, restore, previousOrSnapshot, target] = args;
    requireCondition([anchor, restore].every(x => digestPattern.test(x)) &&
      (cmd === "claim" ? args.length === 3 && /^(?:first|[a-f0-9]{32})$/.test(previousOrSnapshot) :
        args.length === 4 && digestPattern.test(previousOrSnapshot) && /^st[\w-]{8,32}$/.test(target)));
    const code = randomBytes(24).toString("base64url");
    const serial = randomBytes(16).toString("hex"), issued = Date.now();
    const grant = { anchor, serial, previous: previousOrSnapshot === "first" ? "" : previousOrSnapshot,
      issued, expires: issued + 86_400_000, restore, verified: "empty-site-restored" as const };
    const body = cmd === "claim" ? { ...grant, digest: grantDigest(grant, code) } : {
      anchor, snapshot: previousOrSnapshot, target, serial, restore, verified: "restore-and-replace-staff-key",
      issued, expires: issued + 900_000, digest: hashOf(code),
    };
    const dir = directory();
    save(dir, "one-time-code.txt", code);
    save(dir, "request.json", JSON.stringify(body, null, 2));
    console.log("驗證要求與原碼已分檔保存，僅可交付 request.json 給保管人", dir);
    return;
  }
  if (cmd === "sign" && args.length === (args[0] === "pilot-release" ? 4 : 3) && Object.hasOwn(formats, args[0])) {
    const [purpose, request, keyFile] = args;
    const body = requestBody(purpose, request);
    if (purpose === "pilot-release") {
      const { checkPilotRequest } = await import("../src/server/activation/pilot-tools");
      checkPilotRequest(body, parseStation(json(args[3])));
    }
    const stat = lstatSync(keyFile);
    const dir = checkRoot(dirname(keyFile));
    requireCondition((stat.mode & 0o077) === 0 && (lstatSync(dir).mode & 0o077) === 0 &&
      stat.uid === process.getuid?.());
    const privateKey = createPrivateKey({ key: json(keyFile), format: "jwk" });
    requireCondition(privateKey.asymmetricKeyType === "ed25519");
    console.log(sign(null, signedBytes(purpose, body), privateKey).toString("base64url"));
    return;
  }
  if (cmd === "proof" && args.length === 4 && one.includes(args[0])) {
    const [purpose, file, key, proof] = args;
    const envelope = { body: requestBody(purpose, file), proofs: [proof] };
    certified(purpose, envelope, [key]);
    console.log(JSON.stringify(envelope));
    return;
  }
  if (cmd === "combine" && args.length === 7 && ["managed-sign", "dispatch"].includes(args[0])) {
    const [purpose, file, profile, worker, ...proofs] = args;
    const envelope = { body: requestBody(purpose, file), proofs };
    certified(purpose, envelope, [worker, ...parseStation(json(profile)).custodians]);
    console.log(JSON.stringify(envelope));
    return;
  }
  if (cmd === "combine" && args.length === 5 && two.includes(args[0])) {
    const [purpose, file, profile, ...proofs] = args;
    const envelope = { body: requestBody(purpose, file), proofs };
    const site = parseStation(json(profile));
    if (purpose === "pilot-release") {
      const { checkPilotRequest } = await import("../src/server/activation/pilot-tools");
      checkPilotRequest(envelope.body, site);
    }
    certified(purpose, envelope, site.custodians);
    const payload = encode(envelope);
    requireCondition(payload.length <= 32768);
    const prefix: Record<string, string> = { claim: "CAFECA_ADMIN_SETUP=v2.", recovery: "CAFECA_ADMIN_RECOVERY=",
      release: "CAFECA_RELEASE=", "pilot-release": "CAFECA_RELEASE=", directory: "CAFECA_INSTALL_DIRECTORY=" };
    console.log((prefix[purpose] ?? "") + payload);
    return;
  }
  console.error([
    "npm run station -- keygen",
    "profile station.json",
    "claim anchor restoreDigest first|previousSerial",
    "recovery anchor restoreDigest snapshotDigest staffId",
    "sign purpose request.json custodian.station-private.json",
    "sign pilot-release request.json custodian.station-private.json station.json",
    "combine purpose request.json station.json signatureA signatureB",
    "proof purpose request.json publicKey signature",
    "combine managed-sign request.json station.json workerPublicKey workerSignature signatureA signatureB",
    "combine dispatch request.json station.json workerPublicKey workerSignature signatureA signatureB",
  ].join("\n"));
  process.exitCode = 2;
}
run().catch(() => { console.error("STATION_REQUEST_INVALID 請核對用途、權限、欄位及兩個獨立簽章"); process.exitCode = 1; });

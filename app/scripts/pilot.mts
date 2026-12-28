import { lstatSync, readFileSync } from "node:fs";
import { mergeInstitutions } from "../sdk/acceptance";
import { checkPilotRequest, managedPilot, prepareAcceptance, preparePilot, webPilot } from "../src/server/activation/pilot-tools";
import { pilotLimits } from "../src/server/activation/pilot";
import { hashOf, parseStation, requireCondition } from "../src/server/activation/trust";

// Info: (20261226 - Luphia) 離線組裝公開申請，不接觸錢包、憑證或網路。含站內驗收標記的檔案必須由本人保管。
function file(path: string, sensitive = false): unknown {
  const st = lstatSync(path);
  requireCondition(st.isFile() && st.nlink === 1 && st.size <= 524_288 &&
    (!sensitive || (st.uid === process.getuid?.() && (st.mode & 0o077) === 0)), "PILOT_FILE_REQUIRED");
  const value = JSON.parse(readFileSync(path, "utf8"));
  requireCondition(!/"(?:d|k|seed|password|token|private[_-]?key|secret|mnemonic|rawTransaction|accessToken)"\s*:|BEGIN [\w ]*PRIVATE KEY/i.test(JSON.stringify(value)),
    "PUBLIC_INPUT_ONLY");
  return value;
}

function run() {
  const [cmd, ...args] = process.argv.slice(2);
  requireCondition(!process.env.CALOUD_ENV && !process.env.DEPLOYER_PRIVATE_KEY, "OFFLINE_ONLY");
  if (cmd === "web" && args.length === 4) {
    const [profile, prior, roster, evidence] = args;
    return webPilot(parseStation(file(profile)), file(prior), file(roster), file(evidence));
  }
  if (cmd === "managed" && args.length === 5) {
    const [profile, roster, evidence, allocation, limits] = args;
    return managedPilot(parseStation(file(profile)), file(roster), file(evidence), file(allocation), file(limits));
  }
  if (cmd === "release" && args.length === 5) {
    const [profile, roster, evidence, wallet, owner] = args;
    return preparePilot(parseStation(file(profile)), file(roster), file(evidence), file(wallet), file(owner));
  }
  if (cmd === "review" && args.length === 2) {
    const body = checkPilotRequest(file(args[1]), parseStation(file(args[0])));
    const p = body.pilot!;
    return { origin: p.origin, project: p.project, chainId: p.chainId, commit: body.commit, release: hashOf(body),
      expires: body.expires, callbacks: p.callbacks, scopes: p.scopes, mining: p.mining, limits: pilotLimits(p), roles: p.wallet.roles };
  }
  if (cmd === "merge" && args.length === 3) {
    const reference = file(args[0]) as Parameters<typeof mergeInstitutions>[0];
    const reports = args.slice(1).map(path => file(path, true)) as Parameters<typeof mergeInstitutions>[1];
    return mergeInstitutions(reference, reports);
  }
  if (cmd === "sdk" && args.length === 1) return { sdkDigest: hashOf(file(args[0])) };
  if (cmd === "trial" && args.length === 2) return prepareAcceptance(file(args[0]), file(args[1], true));
  if (cmd === "result" && args.length === 4) return prepareAcceptance(file(args[0]), file(args[1], true),
    { sdk: file(args[2]), manual: file(args[3]) });
  console.error([
    "npm run --silent pilot -- release station.json roster.json evidence.json wallet.draft.json owner.draft.json",
    "web station.json previous-certificate.json roster.json web-evidence.json",
    "managed station.json roster.json evidence.json allocation.json limits.json",
    "review station.json request.json", "trial trial.json tags.json",
    "merge result.json station-a.json station-b.json", "sdk sdk.json",
    "result result.json tags.json sdk.json checks.json",
  ].join("\n"));
  process.exitCode = 2;
}

try {
  const value = run();
  if (value) console.log(JSON.stringify(value, null, 2));
} catch (e) {
  const message = e instanceof Error && /^[A-Z_]{3,64}$/.test(e.message) ? e.message : "CHECK_INPUT";
  console.error("PILOT_UNAVAILABLE", message);
  process.exitCode = 1;
}

import { fstatSync } from "node:fs";
import { HttpError } from "../src/server/http-error";
import { checkPilotCopy, offlineDigest, provisionPilot, sealedTesters, supplyRoster, supplyStatus } from "../src/server/activation/pilot-provision";
import { sealTransfer } from "../src/server/activation/pilot-transfer";
import { requireCondition } from "../src/server/activation/trust";

// Info: (20261227 - Luphia) 命令列只接受動作名稱。逐行限長，接收端用專屬挑戰取第二行，站外明文僅能從私有管道輸入。
async function* lines() {
  let rest = "";
  for await (const chunk of process.stdin) {
    rest += chunk.toString("utf8");
    let end: number;
    while ((end = rest.indexOf("\n")) !== -1) {
      requireCondition(end <= 49_152, "PILOT_INPUT_TOO_LARGE");
      const line = rest.slice(0, end).replace(/\r$/, "");
      rest = rest.slice(end + 1);
      yield line;
    }
    requireCondition(rest.length <= 49_152, "PILOT_INPUT_TOO_LARGE");
  }
  if (rest) yield rest;
}

const source = lines();
async function line() {
  const input = await source.next();
  requireCondition(!input.done && input.value, "PILOT_INPUT_REQUIRED");
  return input.value;
}

async function main() {
  const action = process.argv[2];
  requireCondition(process.argv.length === 3, "PILOT_COMMAND_INVALID");
  if (action === "status") return supplyStatus();
  if (action === "roster") return supplyRoster();
  if (action === "web-devices") return supplyRoster(true);
  if (action === "check") return checkPilotCopy();
  if (action === "testers") return sealedTesters(JSON.parse(await line()));
  if (action === "seal" || action === "digest") {
    const stdin = fstatSync(0);
    requireCondition((stdin.isFIFO() || stdin.isSocket()) && !Object.keys(process.env).some(k =>
      /^(CALOUD_|CAFECA_|BORG_|PKCS11_|KEY_BACKEND|DEPLOYER_|DISCLOSURE_|(?:NEXT_)?LOGIN_SIGNING_KEY|SESSION_SECRET)/.test(k)),
    "PILOT_OFFLINE_ONLY");
    const input: unknown = JSON.parse(await line());
    return action === "seal" ? sealTransfer(input) : offlineDigest(input);
  }
  requireCondition(action === "grant" || action === "provision" || action === "recover" || action === "arm",
    "PILOT_COMMAND_INVALID");
  const input: unknown = JSON.parse(await line());
  return provisionPilot(action, input, async (challenge, fingerprint) => {
    console.log(JSON.stringify({ challenge, fingerprint }));
    return line();
  });
}

const timeout = setTimeout(() => {
  console.error("HOLD PILOT_INPUT_TIMEOUT");
  process.exit(2);
}, 8 * 60_000);
process.umask(0o077);
main().then(result => {
  console.log(typeof result === "string" ? result : JSON.stringify(result));
}).catch(error => {
  const code = error instanceof HttpError && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.message) ?
    error.message : "PILOT_INPUT_OR_VERIFICATION_FAILED";
  console.error("HOLD " + code);
  process.exitCode = 2;
}).finally(() => {
  delete process.env.CAFECA_PILOT_WRAP_KEY;
  clearTimeout(timeout);
  process.stdin.destroy();
});

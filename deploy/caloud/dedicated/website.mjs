// Convert an installed web-v1 project or replace its signed website policy. No Docker, network or private keys.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const sha = data => createHash("sha256").update(data).digest("hex");
const hash = value => sha(JSON.stringify(value));
function check(ok) { if (!ok) throw new Error("WEBSITE_TEMPLATE_MISMATCH"); }

function certificate(value, purpose, custodians) {
  check(value && Object.keys(value).sort().join() === "body,proofs" &&
    Array.isArray(value.proofs) && value.proofs.length === 2 && new Set(value.proofs).size === 2);
  const message = Buffer.from(JSON.stringify(["CAFECA/activation/2", purpose, value.body]));
  for (const x of custodians) {
    const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x } });
    check(value.proofs.some(sig => typeof sig === "string" && /^[\w-]{86}$/.test(sig) &&
      verify(null, message, key, Buffer.from(sig, "base64url"))));
  }
  return value.body;
}

export function websiteTemplate(base, reviewed, source, signed) {
  check(sha(base) === reviewed && !/docker\.sock|wallet-vault|deployment-authority|CAFECA_(REWARD_WRAP|DEPLOY_WALLET_WRAP)/.test(base));
  const app = base.split("\n  borg-node:\n")[0];
  check(app !== base && app.includes("build: ./app\n") && app.includes("CAFECA_DEPLOYMENT_MODE: web-v1\n") &&
    app.includes("CAFECA_PILOT_SUPPLY: sealed-v1\n") && app.includes("CAFECA_BORG_PROFILE: dedicated-v1\n") &&
    app.includes("VOLUME_PROOF_OK") && app.includes("cafeca-orders:/app/deployment-inbox:ro\n") &&
    app.includes("cafeca-reward-status:/app/funding-ledger:ro\n") && app.includes("cafeca-order-requests:/app/deployment-outbox\n"));
  const unique = re => {
    const matches = [...app.matchAll(re)];
    check(matches.length === 1);
    return matches[0];
  };
  const site = JSON.parse(Buffer.from(unique(/ export CAFECA_STATION=([\w-]+)\n/g)[1], "base64url"));
  const keys = site.custodians;
  check(site.environment === "production" && site.purpose === "pilot" && /^[a-z0-9]{8}\.caloud\.tw$/.test(site.rpId) &&
    site.origin === "https://" + site.rpId && Array.isArray(keys) && keys.length === 2);
  const signers = ["CONTRACT", "WORKER", "ACCEPTANCE"].map(role =>
    unique(new RegExp(" export CAFECA_" + role + "_SIGNER=([\\w-]{43})\\n", "g"))[1]);
  check(new Set([...keys, ...signers]).size === 5);
  const legacy = certificate(source, "pilot-release", keys);
  const policy = certificate(signed, "caloud-website-v1", keys);
  const trust = hash(["trust", ...signers, null, null, null, "1", "13303498", "dedicated-v1", "web-v1"]);
  const now = Date.now();
  check(Object.keys(policy).sort().join() === "anchor,branch,expires,genesis,issued,scope,source,station,supply,trust,v" &&
    policy.v === 1 && ["existing-directory", "pilot-registration"].includes(policy.scope) &&
    policy.branch === "main" && policy.station === hash(site) &&
    policy.anchor === legacy.anchor && policy.source === hash(legacy) && policy.trust === trust && legacy.trust === trust &&
    /^[a-f0-9]{64}$/.test(policy.supply) && /^0x[a-f0-9]{64}$/.test(policy.genesis) &&
    policy.genesis === legacy.pilot?.genesis && legacy.pilot.chainId === 13303498 && legacy.pilot.origin === site.origin &&
    legacy.pilot.project === site.project && legacy.pilot.scopes.join(" ") === "openid" &&
    Number.isSafeInteger(policy.issued) && policy.issued >= legacy.issued && policy.issued <= now &&
    (policy.expires === null || (Number.isSafeInteger(policy.expires) && policy.expires > now &&
      policy.expires - policy.issued <= 30 * 86400000)));
  const encoded = Buffer.from(JSON.stringify(signed)).toString("base64url");
  check(encoded.length <= 32768);
  // Info: (20261231 - Luphia) 已採用網站發布政策的五服務範本只更換一行。範圍與效期須重新雙簽，原站與原封裝完全不變。
  if (base.includes("CAFECA_WEBSITE_POLICY")) {
    const old = unique(/^ +export CAFECA_WEBSITE_POLICY=([\w-]{1,32768})\n/gm);
    check(base.match(/CAFECA_WEBSITE_POLICY/g).length === 2 &&
      !/CAFECA_PREVIOUS_|CALOUD_COMMIT|CAFECA_PIN/.test(app) &&
      app.includes("unset CAFECA_WEBSITE_POLICY CAFECA_PILOT_WRAP_KEY ") &&
      app.includes("exec node scripts/serve.mjs"));
    const previous = certificate(JSON.parse(Buffer.from(old[1], "base64url")), "caloud-website-v1", keys);
    check(Object.keys(previous).sort().join() === Object.keys(policy).sort().join() &&
      ["existing-directory", "pilot-registration"].includes(previous.scope) &&
      Number.isSafeInteger(previous.issued) && previous.issued < policy.issued &&
      Object.keys(previous).every(key => ["scope", "issued", "expires"].includes(key) || previous[key] === policy[key]));
    const yaml = app.replace(old[0], () => old[0].replace(old[1], encoded)) + base.slice(app.length);
    return { yaml, template: sha(yaml) };
  }
  const pins = unique(/^      CAFECA_PREVIOUS_SUPPLY: '([a-f0-9]{64})'\n      CAFECA_PREVIOUS_COMMIT: '([a-f0-9]{40})'\n      CAFECA_PREVIOUS_GENESIS: '(0x[a-f0-9]{64})'\n/gm);
  check(policy.supply === pins[1] && legacy.commit === pins[2] && policy.genesis === pins[3]);
  const guard = unique(/^ +if \[ "\$\$CALOUD_COMMIT" = ([0-9a-f]{40}) \] && \[ "\$\$CALOUD_ORIGIN" = (https:\/\/[a-z0-9]+\.caloud\.tw) \]; then\n(?: +export CAFECA_[A-Z]+_SIGNER=[\w-]+\n){3} +if ! node --input-type=commonjs - <<'CAFECA_PIN'\n[^\n]+\n +CAFECA_PIN\n +then\n +unset [^\n]+\n +echo [^\n]+\n +fi\n +fi\n/gm);
  check(guard[2] === site.origin && guard[0].includes(trust) && guard[0].includes('process.env.CALOUD_COMMIT!=="' + guard[1] + '"'));
  const replacement = ["CONTRACT", "WORKER", "ACCEPTANCE"].map((role, i) =>
    "            export CAFECA_" + role + "_SIGNER=" + signers[i] + "\n").join("") +
    "            export CAFECA_WEBSITE_POLICY=" + encoded + "\n";
  // Retain the project's existing station and volume proof. The application checks the branch, commit and signatures.
  const result = app.replace(pins[0], "").replace(guard[0], () => replacement)
    .replace(/ CAFECA_PREVIOUS_(SUPPLY|COMMIT|GENESIS)\b/g, "")
    .replace("unset CAFECA_PILOT_WRAP_KEY ", "unset CAFECA_WEBSITE_POLICY CAFECA_PILOT_WRAP_KEY ");
  check(!/CAFECA_PREVIOUS_|CALOUD_COMMIT|CAFECA_PIN/.test(result) &&
    result.includes("unset CAFECA_WEBSITE_POLICY CAFECA_PILOT_WRAP_KEY ") && result.includes("exec node scripts/serve.mjs"));
  const yaml = result + base.slice(app.length);
  return { yaml, template: sha(yaml) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, digest, source, policy, out] = process.argv.slice(2);
  const read = file => readFileSync(file, "utf8");
  const { yaml, template } = websiteTemplate(read(base), digest, JSON.parse(read(source)), JSON.parse(read(policy)));
  writeFileSync(out, yaml, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ template }));
}

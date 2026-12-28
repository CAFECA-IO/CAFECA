// Info: (20261228 - Luphia) 只處理已查核的站台模板與公開摘要。原有工作站的認領證明、角色和資料卷不進入儲存庫。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const image = "node:24.22.1-bookworm-slim@sha256:e1582112fb9f152ed38eefcd712efc93fee1becb519fdfa57574d5e07eaa5e7d";
const sha = data => createHash("sha256").update(data).digest("hex");
const need = ok => { if (!ok) throw new Error("TEMPLATE_MISMATCH"); };
const digest = x => typeof x === "string" && /^(?!0{64}$)[a-f0-9]{64}$/.test(x);
const commit = x => typeof x === "string" && /^(?!0{40}$)[a-f0-9]{40}$/.test(x);

// Info: (20261228 - Luphia) 網站只讀已簽署的公開工單與領款狀態。兩個錢包卷及包裝鑰不出現在應用服務內。
export function attachDelivery(base, pin) {
  need(sha(base) === pin && base.includes("  borg-reader:\n") && base.includes("  borg-producer:\n") &&
    !/wallet-vault|funding-ledger|deployment-inbox|CAFECA_(?:REWARD|DEPLOY_WALLET)_WRAP/.test(base));
  const marker = "      - borg-cafeca-evidence:/app/borg-evidence";
  const prefix = base.split(marker);
  need(prefix.length === 2 && prefix[0].match(/^  [a-z0-9-]+:$/gm)?.at(-1) === "  app:" &&
    prefix[1].startsWith("\n") && base.split("\nvolumes:\n").length === 2);
  const yaml = base.replace(marker, marker + "\n      - cafeca-orders:/app/deployment-inbox:ro" +
    "\n      - cafeca-reward-status:/app/funding-ledger:ro").trimEnd() +
    "\n  cafeca-orders: null\n  cafeca-reward-status: null\n";
  return { yaml, template: sha(yaml) };
}

export function nodeServices({ allocation, launcher, origin }) {
  need(digest(allocation) && digest(launcher) && /^https:\/\/[a-z0-9]{8}\.caloud\.tw$/.test(origin));
  // Info: (20261228 - Luphia) 兩個節點在不同機密下啟動。跟隨節點只有公開創世檔和自己的歷史卷。
  const make = role => {
    const producer = role === "producer";
    return `  borg-${role}:
    image: ${image}
    user: '1000:1000'
    restart: unless-stopped
    stop_grace_period: 45s
    read_only: true
    cap_drop: [ALL]
    environment:
      CALOUD_ENV: \${CALOUD_ENV:-verify}
      CALOUD_ORIGIN: \${CALOUD_ORIGIN:-}
      CAFECA_ALLOCATION: '${allocation}'
      CAFECA_NODE_WRAP: \${CALOUD_GEN_CAFECA_${producer ? "SEAT" : "READER"}_WRAP}
    entrypoint: [/bin/sh, '-ec']
    command:
      - |
        if [ "$$CALOUD_ENV" != production ]; then unset CAFECA_NODE_WRAP; exec sleep infinity; fi
        test "$$CALOUD_ORIGIN" = '${origin}'
        echo '${launcher}  /engine/start.cjs' | sha256sum -c -
        exec node /engine/start.cjs ${role}
    volumes:
      - borg-cafeca-1-engine:/engine:ro
      - borg-cafeca-1-boot:/boot${producer ? "\n      - borg-cafeca-1-seats:/seats" : ":ro"}
      - borg-cafeca-1-${role}:/history
`;
  };
  const volumes = ["engine","boot","seats","producer","reader"].map(v => "  borg-cafeca-1-" + v + ": null\n").join("");
  return { services: make("producer") + make("reader"), volumes: volumes + "  borg-cafeca-evidence: null\n" };
}

function signerDomain(base) {
  const keys = ["CONTRACT", "WORKER", "ACCEPTANCE"].map(name =>
    base.match(new RegExp("export CAFECA_" + name + "_SIGNER=([a-zA-Z0-9_-]{43})\\n"))?.[1]);
  need(keys.every(Boolean) && new Set(keys).size === 3);
  return ["trust", ...keys, null, null, null, "1"];
}

// Info: (20261228 - Luphia) 第一代專用試辦站尚未開放才可做此轉換。舊出塊、歷史和包裝鑰全部離線保留。
function replaceUnopened(base, spec, trust) {
  const { origin, previousCommit, previousGenesis, previousSupply, revision } = spec;
  const old = nodeServices({ allocation: spec.previousAllocation, launcher: spec.previousLauncher, origin });
  const fresh = nodeServices(spec);
  const unique = value => base.split(value).length === 2;
  const reference = /      CAFECA_PREVIOUS_SUPPLY: '([0-9a-f]{64})'\n/g;
  const from = [...base.matchAll(reference)];
  const unset = "CAFECA_BORG_PROFILE CAFECA_PREVIOUS_SUPPLY CAFECA_PROOF_VOLUME";
  need(/^0x(?!0{64}$)[a-f0-9]{64}$/.test(previousGenesis) && from.length === 1 &&
    from[0][1] !== previousSupply && spec.allocation !== spec.previousAllocation &&
    unique(old.services) && base.endsWith(old.volumes) && unique(unset) && unique(trust) &&
    base.split(previousCommit).length === 3 && unique("      BORG_CHAIN_ID: '13303498'\n") &&
    !/CAFECA_PREVIOUS_(COMMIT|GENESIS)|borg-cafeca-2-|CAFECA_(SEAT|READER)2_WRAP/.test(base));
  const next = fresh.services.replaceAll("borg-cafeca-1-", "borg-cafeca-2-")
    .replace("_SEAT_WRAP", "_SEAT2_WRAP").replace("_READER_WRAP", "_READER2_WRAP");
  const yaml = base.slice(0, -old.volumes.length).replace(old.services, () => next)
    .replaceAll(previousCommit, () => revision)
    .replace(reference, () => "      CAFECA_PREVIOUS_SUPPLY: '" + previousSupply + "'\n" +
      "      CAFECA_PREVIOUS_COMMIT: '" + previousCommit + "'\n      CAFECA_PREVIOUS_GENESIS: '" + previousGenesis + "'\n")
    .replace(unset, unset + " CAFECA_PREVIOUS_COMMIT CAFECA_PREVIOUS_GENESIS") +
      fresh.volumes.replaceAll("borg-cafeca-1-", "borg-cafeca-2-");
  need(!/borg-cafeca-1-|CAFECA_(SEAT|READER)_WRAP/.test(yaml));
  return { ...attachDelivery(yaml, sha(yaml)), trust };
}

// Info: (20261228 - Luphia) 此轉換只適用於 sealed-v1 試辦站。任何舊設定、來源摘要或核准金鑰不一致都必須先重新查核。
export function render(base, spec) {
  const { previousCompose, previousCommit, previousSupply, revision, origin } = spec;
  need(sha(base) === previousCompose && digest(previousSupply) &&
    commit(previousCommit) && commit(revision) && revision !== previousCommit);
  const { services, volumes } = nodeServices(spec);
  const domain = signerDomain(base);
  const prior = sha(JSON.stringify([...domain, "28222"]));
  const trust = sha(JSON.stringify([...domain, "13303498", "dedicated-v1"]));
  if (Object.hasOwn(spec, "previousGenesis")) return replaceUnopened(base, spec, trust);
  need(base.includes('"$$CALOUD_ORIGIN" = ' + origin + " ]") && base.split(previousCommit).length === 3 &&
    !base.includes("borg-cafeca-") && !base.includes("CAFECA_NODE_WRAP"));
  let yaml = base.replaceAll(previousCommit, () => revision);
  const once = (a, b) => {
    need(yaml.split(a).length === 2);
    yaml = yaml.replace(a, () => b);
  };
  once(prior, trust);
  once("e.CAFECA_BORG_NODE,e.BORG_CHAIN_ID])", "e.CAFECA_BORG_NODE,e.BORG_CHAIN_ID,e.CAFECA_BORG_PROFILE])");
  once("      CAFECA_BORG_WATCH: '1'", `      CAFECA_BORG_WATCH: '0'
      CAFECA_BORG_PROFILE: dedicated-v1
      CAFECA_PREVIOUS_SUPPLY: '${previousSupply}'
      CAFECA_PROOF_VOLUME: '1'`);
  once("      RPC_URL: http://borg-node:8555\n      BORG_RPC_URL: http://borg-node:8555\n      BORG_CHAIN_ID: '28222'",
    "      RPC_URL: http://borg-reader:8555\n      BORG_RPC_URL: http://borg-reader:8555\n      BORG_CHAIN_ID: '13303498'");
  once("      - app-data-v2:/app/data", "      - app-data-v2:/app/data\n      - borg-cafeca-evidence:/app/borg-evidence");
  once('        if [ "$$CALOUD_ENV" != production ]; then unset CAFECA_PILOT_WRAP_KEY CAFECA_PILOT_SUPPLY; fi',
    `        if [ "$$CALOUD_ENV" != production ]; then
          unset CAFECA_PILOT_WRAP_KEY CAFECA_PILOT_SUPPLY CAFECA_BORG_PROFILE CAFECA_PREVIOUS_SUPPLY CAFECA_PROOF_VOLUME
          export BORG_CHAIN_ID=28222 RPC_URL=http://borg-node:8555 BORG_RPC_URL=http://borg-node:8555 CAFECA_BORG_WATCH=1
        fi`);
  once('        if [ "$$CALOUD_ENV" = verify ]; then exec sleep infinity; fi',
    '        if [ "$$CALOUD_ENV" != staging ]; then exec sleep infinity; fi');
  once("\nvolumes:\n", "\n" + services + "volumes:\n");
  yaml = yaml.trimEnd() + "\n" + volumes;
  return { ...attachDelivery(yaml, sha(yaml)), trust };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, description, output] = process.argv;
  const spec = JSON.parse(readFileSync(description, "utf8"));
  need(spec.launcher === sha(readFileSync(new URL("./start.cjs", import.meta.url))));
  const { yaml, trust, template } = render(readFileSync(input, "utf8"), spec);
  writeFileSync(output, yaml, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ trust, template }));
}

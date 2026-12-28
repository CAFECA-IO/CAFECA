// Info: (20261228 - Luphia) 只處理已查核的站台模板與公開摘要。原有工作站的認領證明、角色和資料卷不進入儲存庫。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const image = "node:24.22.1-bookworm-slim@sha256:e1582112fb9f152ed38eefcd712efc93fee1becb519fdfa57574d5e07eaa5e7d";
const sha = data => createHash("sha256").update(data).digest("hex");
const need = ok => { if (!ok) throw new Error("TEMPLATE_MISMATCH"); };
const digest = x => typeof x === "string" && /^(?!0{64}$)[a-f0-9]{64}$/.test(x);
const commit = x => typeof x === "string" && /^(?!0{40}$)[a-f0-9]{40}$/.test(x);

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

// Info: (20261228 - Luphia) 此轉換只適用於 sealed-v1 試辦站。任何舊設定、來源摘要或核准金鑰不一致都必須先重新查核。
export function render(base, spec) {
  const { previousCompose, previousCommit, previousSupply, revision, origin } = spec;
  need(sha(base) === previousCompose && digest(previousSupply) &&
    commit(previousCommit) && commit(revision) && revision !== previousCommit);
  const { services, volumes } = nodeServices(spec);
  const keys = ["CONTRACT", "WORKER", "ACCEPTANCE"].map(name =>
    base.match(new RegExp("export CAFECA_" + name + "_SIGNER=([a-zA-Z0-9_-]{43})\\n"))?.[1]);
  need(keys.every(Boolean) && new Set(keys).size === 3);
  const domain = ["trust", ...keys, null, null, null, "1"];
  const prior = sha(JSON.stringify([...domain, "28222"]));
  const trust = sha(JSON.stringify([...domain, "13303498", "dedicated-v1"]));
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
  return { yaml, trust, template: sha(yaml) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, description, output] = process.argv;
  const spec = JSON.parse(readFileSync(description, "utf8"));
  need(spec.launcher === sha(readFileSync(new URL("./start.cjs", import.meta.url))));
  const { yaml, trust, template } = render(readFileSync(input, "utf8"), spec);
  writeFileSync(output, yaml, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ trust, template }));
}

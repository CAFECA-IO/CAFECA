import { readFileSync } from "node:fs";

// Info: (20261220 - Luphia) 只轉換已建立鏈的 c054 設定，拒絕重複套用或修改其他服務，輸出供管理者審查。
const input = readFileSync(0, "utf8");
const peer = readFileSync(new URL("./peer.py", import.meta.url), "utf8").trimEnd();
function once(s, old, replacement) {
  if (s.split(old).length !== 2) throw new Error(`不支援的 borg-testnet 設定：${old.slice(0, 50)}`);
  return s.replace(old, () => replacement);
}
if (!input.includes("image: ghcr.io/cafeca-io/borg-node:c054") ||
    !input.includes('VALIDATOR_SEATS: "4"') || input.includes("join-public")) {
  throw new Error("僅限已存在的四席測試網");
}

const guard = `        # Info: (20261220 - Luphia) 不允許在空卷上重新產生創世或金鑰。僅複製既有公開檔。
        for f in genesis.json node.key keys/account.key keys/bls-1.json keys/bls-2.json keys/bls-3.json keys/bls-4.json chain/mdbx.dat; do
          [ -s "$$D/$$f" ] && [ ! -L "$$D/$$f" ] || { echo "existing testnet volume required" >&2; exit 1; }
        done
        cp "$$D/genesis.json" /join/genesis.tmp
        chmod 644 /join/genesis.tmp
        mv /join/genesis.tmp /join/genesis.json`;
let yaml = once(input, '        mkdir -p "$$D"', guard);
yaml = once(yaml, "      - chain3:/data", "      - chain3:/data\n      - join-public:/join");
yaml = once(yaml, "\nvolumes:\n", "\nvolumes:\n  join-public:\n");

// Info: (20261220 - Luphia) 原始共用命令移至 explorer-filter，維持瀏覽器和 drone 入口原本的容器命令。
const anchor = "    command: &filter\n";
const original = yaml.split(anchor)[1].split("\n  explorer-filter:")[0];
let command = once(original, "        class H(BaseHTTPRequestHandler):",
  peer.split("\n").map((line) => line ? "        " + line : "").join("\n") + "\n\n        class H(BaseHTTPRequestHandler):");
command = once(command, "            def do_GET(self):", `            def do_GET(self):
                if MODE == "rpc" and self.path == "/.well-known/borgchain-genesis.json":
                    return genesis(self)
                if MODE == "rpc" and self.path == "/p2p/28222":
                    return join(self)`);
yaml = once(yaml, anchor + original, "    volumes:\n      - join-public:/join:ro\n    command:\n" + command);
yaml = once(yaml, "    command: *filter\n  cafeca-entry:", anchor + original + "\n  cafeca-entry:");
process.stdout.write(yaml);

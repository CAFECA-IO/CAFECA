// Info: (20261228 - Luphia) Runner 只交換公開工作描述及識別。金鑰由各隔離工作環境個別提供，不經過站台或這支協調程式。
import { createHash } from "node:crypto";
import { checkFresh, checkPlan, managedAllocation } from "./start.cjs";

const need = (ok, code) => { if (!ok) throw new Error(code); };
const digest = x => typeof x === "string" && /^(?!0{64}$)[a-f0-9]{64}$/.test(x);
const sha = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const chainId = 0xcafeca;
const identity = (v, anchor, role) => v && Object.keys(v).sort().join() === "address,anchor,chainId,role" &&
  v.chainId === chainId && v.role === role && v.anchor === anchor && /^0x[0-9a-fA-F]{40}$/.test(v.address) &&
  BigInt(v.address) > 65535n;

// Info: (20261228 - Luphia) 上層只接收經核實的 Runner 執行函式。工作不可繼承 app 的環境、機密、工作目錄或 Docker 權限。
function job(mode, role, expected) {
  const mine = mode === "mine";
  const fresh = mode === "provision";
  return {
    command: ["node", "scripts/deployment-wallet.cjs", mode, role, ...(expected ? [expected] : [])],
    key: role === "deploy" ? "CAFECA_DEPLOY_WALLET_WRAP" : "CAFECA_REWARD_WRAP",
    env: fresh ? { CAFECA_FIRST_GENESIS: "1" } : mine ? { CAFECA_PEER_PROOF: "/app/borg-evidence/peer" } : {},
    volumes: ["cafeca-vault-" + role + ":/app/wallet-vault:" + (fresh ? "rw" : "ro"),
      ...(mine ? ["borg-cafeca-evidence:/app/borg-evidence:ro", "cafeca-reward-status:/app/funding-ledger:rw"] : [])],
    network: mine ? "project" : "none", restart: "no", readOnly: true, ports: [],
  };
}

export async function prepareWallets(base, anchor, execute) {
  need(digest(anchor) && typeof execute === "function", "FRESH_CHAIN_ONLY");
  const initial = structuredClone(base);
  checkFresh(initial);
  const roles = ["deploy", "claim"];
  const keys = [];
  for (const role of roles) {
    const created = await execute(job("provision", role));
    need(identity(created, anchor, role), "WALLET_IDENTITY");
    const expected = created.address;
    const verified = await execute(job("verify", role, expected));
    need(identity(verified, anchor, role) && verified.address === expected, "WALLET_READBACK");
    keys.push(structuredClone(verified));
  }
  const allocation = managedAllocation(initial, anchor, ...keys);
  return { allocation, digest: sha(allocation) };
}

// Info: (20261228 - Luphia) 收到已查核的雙簽發布後只啟動領獎工作。真正簽章前，隔離程序仍會重新驗章、查核創世與交易序號。
export async function fundWallet(allocation, pin, release, execute) {
  checkPlan(allocation);
  const p = release?.pilot;
  need(digest(pin) && sha(allocation) === pin && digest(release?.anchor) && p?.chainId === chainId &&
    !!allocation.mining && allocation.chain === chainId && p.wallet?.roles?.deployer?.toLowerCase() === allocation.accounts.deployer.toLowerCase() &&
    p.mining?.seat === 1 && p.mining.feeWei === allocation.mining.feeWei &&
    p.mining.sponsor.toLowerCase() === allocation.mining.sponsor.toLowerCase() &&
    p.mining.owner.toLowerCase() === allocation.accounts.proposer.toLowerCase(), "MINING_RELEASE_CHANGED");
  const result = await execute(job("mine", "claim"));
  need(["FUNDED", "CLAIM_CONFIRMED", "TRANSFER_ONLY"].includes(result?.status), "CHECK_FUNDING");
  return { status: result.status };
}

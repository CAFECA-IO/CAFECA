import "server-only";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { deploymentSnapshot, initializeDeployment, NETWORK, type Deployment } from "@/lib/config";
import { changedFields, parseDeployment } from "@/lib/deployment";
import { writeAudit } from "./audit";
import { checkContracts, type ContractReader } from "./contract-checks";
import { env } from "./env";
import { guarded, requireCondition } from "./activation/trust";
import { read } from "./store";
import { HttpError } from "./session";
import { dataRoot, requireWritable } from "./data-root";

type Version = { revision: number; deployment: Deployment; who: string; at: number; reason: string };
type RecordFile = { current: Version; previous: Version[] };
const file = () => path.join(dataRoot(), `contracts-${NETWORK.key}.json`);
const revision = () => Number(process.env.CAFECA_ACTIVE_REVISION ?? 0);
const automatic = () => process.env.CAFECA_SUPERVISED === "1" && !!process.send && process.connected;
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

async function readVersions(): Promise<RecordFile | null> {
  if (guarded()) {
    const versions = (await read()).activation?.contracts;
    if (!versions) return null;
    const view = ({ revision, who, at, reason, deployment }: Version): Version =>
      ({ revision, who, at, reason, deployment: parseDeployment(deployment, NETWORK.chainId) });
    return { current: view(versions.current), previous: versions.previous.map(view) };
  }
  let text: string;
  try {
    text = await fs.readFile(file(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("無法讀取合約設定，請檢查 data 目錄權限");
  }
  // Info: (20261220 - Luphia) 已由後台接管後，如檔案損壞必須中止，不能默默切回環境變數。
  try {
    const { data, checksum } = JSON.parse(text) as { data: RecordFile; checksum: string };
    if (checksum !== digest(data) || !Number.isSafeInteger(data.current.revision) || data.current.revision < 1) throw new Error();
    for (const entry of [data.current, ...data.previous]) entry.deployment = parseDeployment(entry.deployment, NETWORK.chainId);
    if (!data.current.deployment.genesisHash) throw new Error();
    return data;
  } catch {
    throw new Error("合約設定檔損壞或網路不符，請還原已驗證的備份");
  }
}

/** Info: (20261220 - Luphia) 只在 Node 啟動時載入，讓同一程序的請求、事件索引與背景工作都使用同一版。 */
export async function loadContractSettings() {
  const saved = await readVersions();
  if (guarded() && !saved) delete process.env.CAFECA_DEPLOYMENT;
  if (saved) process.env.CAFECA_DEPLOYMENT = JSON.stringify(saved.current.deployment);
  process.env.CAFECA_ACTIVE_REVISION = String(saved?.current.revision ?? 0);
  if (process.env.CAFECA_DEPLOYMENT_MODE === "web-v1") initializeDeployment();
}

export async function contractSettings() {
  const saved = await readVersions();
  return {
    managed: guarded(),
    active: deploymentSnapshot(),
    revision: revision(),
    automatic: automatic(),
    current: saved?.current ?? null,
    previous: saved?.previous ?? [],
  };
}
export type ContractSettings = Awaited<ReturnType<typeof contractSettings>>;

function normalize(input: unknown) {
  try {
    return parseDeployment(input, NETWORK.chainId);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}

function ensureCurrent(expected: unknown, saved: RecordFile | null) {
  if (expected !== revision() || expected !== (saved?.current.revision ?? 0))
    throw new HttpError(409, "版本已變更或等待重新啟動，請重新整理並再次驗證");
}

// Info: (20261220 - Luphia) 驗證結果綁定操作者、原始版本、內容與所有合約的程式碼。鏈持續出塊不影響有效性。
function sign(who: string, checked: Awaited<ReturnType<typeof checkContracts>>, expires: number) {
  return createHmac("sha256", env.sessionSecret())
    .update(JSON.stringify(["contracts-v1", NETWORK.key, who, revision(), deploymentSnapshot(), checked.deployment, checked.codes, expires]))
    .digest("hex");
}

type RequestBody = { revision?: unknown; deployment?: unknown; expires?: unknown; token?: unknown; reason?: unknown };
export async function previewContracts(who: string, body: RequestBody, reader?: ContractReader) {
  requireCondition(!guarded(), "請從開站檢查核准並匯入清單", 403);
  ensureCurrent(body.revision, await readVersions());
  const input = normalize(body.deployment);
  const active = deploymentSnapshot();
  if (active.deployed && !input.deployed) throw new HttpError(400, "不可用獨立部署覆蓋已啟用的錢包。請在目前設定中修改個別地址");
  if ((active.keyring2 || active.recovery2) && !input.keyring2)
    throw new HttpError(400, "既有身分需要第二代驗證合約。欲停止建立第三版身分，請只移除 factory3");
  const checked = await checkContracts(input, reader);
  const expires = Date.now() + 5 * 60_000;
  return {
    deployment: checked.deployment, block: checked.block, count: checked.codes.length, links: checked.links,
    expires, token: sign(who, checked, expires),
  };
}
export type ContractPreview = Awaited<ReturnType<typeof previewContracts>>;

let saving = false;

export async function applyContracts(who: string, body: RequestBody, reader?: ContractReader) {
  requireWritable();
  requireCondition(!guarded(), "請從開站檢查核准並匯入清單", 403);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 200 || /(?:0x)?[a-f\d]{64}/i.test(reason)) throw new HttpError(400, "請填寫 1 至 200 字的變更原因，避免含有金鑰或雜湊");
  const { token, expires } = body;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) || typeof expires !== "number" || expires <= Date.now())
    throw new HttpError(409, "驗證已失效，請重新驗證");
  ensureCurrent(body.revision, await readVersions());
  const checked = await checkContracts(normalize(body.deployment), reader);
  if (expires <= Date.now() || !timingSafeEqual(Buffer.from(token), Buffer.from(sign(who, checked, expires))))
    throw new HttpError(409, "驗證已失效或合約已變更，請重新驗證");
  const active = deploymentSnapshot();
  const fields = changedFields(active, checked.deployment);
  if (!fields.length && revision() > 0) throw new HttpError(400, "與目前設定相同，不需要套用");

  // Info: (20261220 - Luphia) Caloud 單實例。RPC 在鎖外，寫入前再核對磁碟版本，避免兩個分頁互相覆蓋。
  if (saving) throw new HttpError(409, "另一筆變更正在儲存，請重新整理");
  saving = true;
    requireWritable();
    const temp = file() + "." + randomUUID();
  try {
    const saved = await readVersions();
    ensureCurrent(body.revision, saved);
    const previous = saved ? [saved.current, ...saved.previous].slice(0, 10) : [];
    if (!saved) {
      try {
        const deployment = parseDeployment(active, NETWORK.chainId);
        previous.push({ revision: 0, who, at: Date.now(), reason: "首次套用前的環境設定", deployment });
      } catch { /* Info: (20261220 - Luphia) 尚未部署或原始設定不完整，不能將它當成可回復的版本。 */ }
    }
    const current = { revision: revision() + 1, deployment: checked.deployment, who, at: Date.now(), reason };
    const data = { current, previous };
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(temp, JSON.stringify({ data, checksum: digest(data) }) + "\n", { mode: 0o600, flag: "wx" });
    // Info: (20261220 - Luphia) 稽核不可用時不得發布。核准紀錄與磁碟上的版本、摘要可交叉核對。
    await writeAudit({ who, action: "contracts.approve", revision: current.revision, fields, reason,
      before: digest(active), after: digest(current.deployment), chainId: NETWORK.chainId, block: checked.block });
    await fs.rename(temp, file());
    return { revision: current.revision, automatic: automatic() };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(500, "合約設定或稽核紀錄無法儲存，請檢查資料卷及權限");
  } finally {
    saving = false;
    await fs.unlink(temp).catch(() => undefined);
  }
}

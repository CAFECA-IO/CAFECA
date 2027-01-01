import "server-only";
import type { Store } from "../store";
import { websiteOnly } from "../activation/website-policy";
import { requirePermit } from "./authority";
import { guarded, requireCondition } from "../activation/trust";
import { projectNodeEnabled } from "@/server/borg-node";
import { encodeAbiParameters, formatEther, getAddress, isAddress, parseAbi, zeroAddress, zeroHash, type Hex } from "viem";
import factoryArtifact from "../../../scripts/artifacts/CafecaBorgOwnerFactory.json";
import { writeAudit } from "../audit";
import { backendName, pairwiseMac } from "../keys";
import { directory, localDemo } from "../federation/vault";
import { productionMode } from "../mode";
import { HttpError } from "../session";
import { read, update, type BorgSettings } from "../store";
import { chainError, borgPublic, borgRelayer } from "./chain";
import { borgConfig, borgConfigDetail, type Source } from "./config";
import { generateKey, issuerSigner, keySource, relayerAccount, saltMac, type BorgKey } from "./keys";
import { predictOwner } from "./owner";

/**
 * Info: (20261210 - Luphia)
 * 管理後台的 Borg 設定（ADR-15）：檢查、設定、產生金鑰、部署工廠、開關。
 * 只回傳公開資訊（地址、餘額、來源、是否已設定），任何金鑰的值都不離開伺服器。
 */

export type Step = {
  key: string;
  title: string;
  ok: boolean | null; // Info: (20261210 - Luphia) null＝無法檢查
  value?: string;
  detail?: string;
  source?: string;
  /** Info: (20261210 - Luphia) 可在後台執行的操作 */
  actions?: ("generate" | "rotate" | "edit" | "deploy" | "import" | "enable" | "disable")[];
  /** Info: (20261210 - Luphia) 已有會員使用、不能再更換 */
  locked?: string;
  how: string[];
};

const ISSUER_ABI = [{ type: "function", name: "isIssuer", stateMutability: "view", inputs: [{ name: "issuer", type: "address" }], outputs: [{ type: "bool" }] }] as const;
const SRC: Record<string, string> = {
  env: "環境變數",
  "hsm-env": "HSM（環境變數指定標籤）",
  "admin-hsm": "HSM（後台產生）",
  "admin-sealed": "伺服器產生、加密保存（非正式模式）",
  admin: "後台設定",
  default: "預設值",
  none: "尚未設定",
};

export async function borgSetup() {
  const d = await borgConfigDetail();
  const cfg = await borgConfig();
  const s = await read();
  const ownersExist = Object.keys(s.borgOwners ?? {}).length > 0;
  const pub = await borgPublic();
  const prod = productionMode();
  const hsm = backendName() === "pkcs11";

  let chainOk: boolean | null = null;
  let chainDetail = "";
  try {
    const id = await pub.getChainId();
    chainOk = id === cfg.chainId;
    chainDetail = chainOk ? `連線正常，chain id ${id}` : `節點回報 chain id ${id}，與設定的 ${cfg.chainId} 不同`;
  } catch (e) {
    chainOk = false;
    chainDetail = `無法連線：${(e as Error).message.slice(0, 80)}`;
  }

  const demo = localDemo() && !s.federation;
  let aliasReady = false;
  try { aliasReady = demo ? !!pairwiseMac() : directory(s).mode === "private"; }
  catch { aliasReady = false; }
  const secretSrc = await keySource("secret");
  const issuerSrc = await keySource("issuer");
  const relayerSrc = await keySource("relayer");
  const issuerAddr = await issuerSigner().then((x) => x?.address() ?? null).catch(() => null);
  const relayer = await relayerAccount().catch(() => null);
  const relayerBal = relayer && chainOk ? await pub.getBalance({ address: relayer.address }).then(formatEther).catch(() => null) : null;
  const relayerReady = !!relayer && relayerBal !== null && Number(relayerBal) > 0;
  const recognized = issuerAddr && chainOk ? await pub.readContract({ address: cfg.protocol, abi: ISSUER_ABI, functionName: "isIssuer", args: [issuerAddr] }).catch(() => null) : null;
  let factoryOk: boolean | null = null;
  if (cfg.ownerFactory && chainOk) factoryOk = await pub.getCode({ address: cfg.ownerFactory }).then((c) => !!c && c !== "0x").catch(() => null);
  else if (!cfg.ownerFactory) factoryOk = false;
  const keyGen = (src: { source: string }) => (src.source === "env" || src.source === "hsm-env" ? undefined : src.source === "none" ? (["generate"] as const) : (["rotate"] as const));
  const genHow = hsm ? "按「產生」在 HSM 內產生（不可匯出），後台只記錄標籤。" : prod ? "正式模式需要 HSM（KEY_BACKEND=pkcs11）才能在後台產生。" : "按「產生」由伺服器產生並加密保存（非正式模式）；正式模式請改用 HSM。";

  const connection: Step[] = [
    {
      key: "chain",
      title: "BorgChain 節點",
      ok: chainOk,
      value: `${cfg.rpcUrl}（chain id ${cfg.chainId}）`,
      detail: chainDetail,
      source: SRC[d.rpcUrl.source],
      actions: d.rpcUrl.source === "env" ? undefined : ["edit"],
      how: projectNodeEnabled() ? ["使用 CAFECA 專案內的 BorgChain 跟隨節點。同步狀態請至「設定 → 合約地址」查看。"] : ["預設 https://borg-rpc.caloud.tw、chain id 28222；可在這裡修改，或以環境變數 BORG_RPC_URL、BORG_CHAIN_ID 固定。"],
    },
  ];
  const keys: Step[] = [
    {
      key: "secret",
      title: "主人合約推導金鑰",
      ok: !!(await saltMac().catch(() => null)),
      source: SRC[secretSrc.source],
      detail: secretSrc.label ? `HSM 標籤 ${secretSrc.label}` : undefined,
      actions: ownersExist || !keyGen(secretSrc) ? undefined : [...keyGen(secretSrc)!],
      locked: ownersExist && secretSrc.source !== "none" ? "已有會員的主人合約依它推導，不能更換" : undefined,
      how: ["用來推導主人合約的 CREATE2 salt。", genHow, "產生後請依 HSM 的備份程序備份；遺失會使既有主人合約無法重新對應。"],
    },
    {
      key: "pairwise",
      title: "BORG 實名專屬代號",
      ok: aliasReady,
      source: aliasReady ? (demo ? "本機示範" : "加密身分目錄") : SRC.none,
      how: ["先離線初始化私密身分目錄，核對站台與金鑰設定。", "BORG 使用專屬隨機代號，換鑰須保留原代號。"],
    },
    {
      key: "issuer",
      title: "發行者金鑰",
      ok: !!issuerAddr,
      value: issuerAddr ?? undefined,
      source: SRC[issuerSrc.source],
      detail: issuerSrc.label ? `HSM 標籤 ${issuerSrc.label}` : undefined,
      actions: keyGen(issuerSrc) ? [...keyGen(issuerSrc)!] : undefined,
      how: ["簽主人身分憑證用，不需要 BOLT。", genHow, "更換後要請 Borg 平臺認可新地址；舊地址簽過的憑證不受影響。"],
    },
    {
      key: "relayer",
      title: "代送錢包",
      ok: !!relayer && relayerBal !== null && Number(relayerBal) > 0,
      value: relayer ? `${relayer.address}${relayerBal !== null ? `　${relayerBal} BOLT` : ""}` : undefined,
      source: SRC[relayerSrc.source],
      detail: relayer && relayerBal !== null && Number(relayerBal) === 0 ? "餘額為 0：請從營運金庫轉入 BOLT（約 90 天用量）" : relayerSrc.label ? `HSM 標籤 ${relayerSrc.label}` : undefined,
      actions: keyGen(relayerSrc) ? [...keyGen(relayerSrc)!] : undefined,
      how: ["代付主人合約的部署與操作手續費，與存證用的上鏈錢包分開。", genHow, "產生後從營運金庫轉入 BOLT；更換前請先把舊錢包的 BOLT 轉回營運金庫。"],
    },
  ];
  const chain: Step[] = [
    {
      key: "factory",
      title: "主人合約工廠",
      ok: factoryOk,
      value: cfg.ownerFactory,
      source: SRC[d.ownerFactory.source],
      detail: cfg.ownerFactory && factoryOk === false ? "這個地址在鏈上沒有合約" : !cfg.ownerFactory && !relayerReady ? "部署需要代送錢包先有 BOLT" : undefined,
      actions: d.ownerFactory.source === "env" || ownersExist ? undefined : relayerReady ? ["import", "deploy"] : ["import"],
      locked: ownersExist ? "已有會員的主人合約由它建立，不能更換" : d.ownerFactory.source === "env" ? "工廠地址由 BORG_OWNER_FACTORY 固定" : undefined,
      how: ["已有工廠時選「匯入地址」，驗證協定和地址推導後儲存，不需要代送錢包。", "新建工廠才需要有 BOLT 的代送錢包，按「部署」會送出交易並自動記錄地址。"],
    },
    {
      key: "issuer-listed",
      title: "Borg 平臺已認可 CAFECA 為發行者",
      ok: recognized,
      value: issuerAddr ?? undefined,
      detail: recognized === null ? (issuerAddr && chainOk ? "無法查詢 Borg 協定的 isIssuer" : "需要先設定發行者金鑰並連上 BorgChain") : recognized ? undefined : "尚未認可",
      how: ["把上方的發行者地址交給 Borg 平臺，由平臺以 setIssuer(發行者地址, true) 加入認可清單。", "加入前簽發的憑證在鏈上登記時會被拒絕。"],
    },
  ];
  const ready = [...connection, ...keys, ...chain].every((x) => x.ok === true);
  const release: Step[] = [
    {
      key: "enabled",
      title: "對會員開放",
      ok: cfg.enabled,
      source: SRC[d.enabled.source],
      actions: d.enabled.source === "env" ? undefined : cfg.enabled ? ["disable"] : ready ? ["enable"] : undefined,
      detail: !cfg.enabled && !ready ? "以上全部完成後才能開放" : undefined,
      how: ["條款 2027-01 版已生效、法務確認完成後再開放。", "關閉時會員看不到區塊鏈智能代理的入口，區塊鏈智能代理也無法來取訊息。"],
    },
  ];

  const drones = Object.values(s.borgDrones ?? {});
  const day = Date.now() - 24 * 3600 * 1000;
  if (guarded()) {
    for (const row of [...keys, ...chain, ...connection]) {
      if (!row.actions?.length) continue;
      row.actions = undefined;
      row.locked = row.key === "factory" ? "請前往開站檢查" : "由託管環境管理";
      row.how = [row.locked];
    }
  }
  if (websiteOnly()) {
    for (const row of [...keys, ...release]) {
      row.actions = undefined;
      row.locked = "由 BORG 營運授權管理";
      row.how = ["請在「節點收益與代理」核對授權及設定。"];
    }
    try { requirePermit(s, "agents"); }
    catch {
      release[0].ok = false;
      release[0].detail = "尚未取得有效的代理授權";
    }
  }
  return {
    managed: guarded(), operations: websiteOnly(),
    sections: [
      { title: "連線", steps: connection },
      { title: "金鑰", steps: keys },
      { title: "合約與 Borg 平臺", steps: chain },
      { title: "開放", steps: release },
    ],
    keyBackend: hsm ? "HSM（pkcs11）" : "本機（非正式模式）",
    production: prod,
    settings: {
      rpcUrl: { value: cfg.rpcUrl, source: d.rpcUrl.source },
      chainId: { value: cfg.chainId, source: d.chainId.source },
      relayPerDay: { value: cfg.relayPerDay, source: d.relayPerDay.source },
      credentialsPerDay: { value: cfg.credentialsPerDay, source: d.credentialsPerDay.source },
    } as Record<string, { value: string | number; source: Source }>,
    stats: {
      owners: Object.keys(s.borgOwners ?? {}).length,
      deployed: Object.values(s.borgOwners ?? {}).filter((o) => o.deployedAt).length,
      drones: { issued: drones.filter((x) => x.status === "issued").length, active: drones.filter((x) => x.status === "active").length, unlinked: drones.filter((x) => x.status === "unlinked").length },
      relaysToday: (s.borgRelays ?? []).filter((r) => r.at > day).length,
      messagesToday: Object.values(s.borgMessages ?? {}).filter((m) => m.at > day).length,
    },
  };
}

// Info: (20261210 - Luphia) ───────────────────────── 後台操作 ─────────────────────────

const ownersExist = async () => Object.keys((await read()).borgOwners ?? {}).length > 0;

export async function adminGenerateKey(by: string, k: BorgKey, confirm?: string) {
  requireCondition(!guarded(), "託管金鑰由隔離環境管理", 403);
  if (!["secret", "issuer", "relayer"].includes(k)) throw new HttpError(400, "金鑰種類錯誤");
  const src = await keySource(k);
  if (src.source === "env" || src.source === "hsm-env") throw new HttpError(409, "這把金鑰由環境變數設定，請在部署環境更換");
  if (k === "secret" && (await ownersExist())) throw new HttpError(409, "已有會員的主人合約依這把金鑰推導，不能更換");
  if (src.source !== "none" && confirm !== k) throw new HttpError(400, `更換既有金鑰需要確認（輸入 ${k}）`);
  const r = await generateKey(k, by);
  await writeAudit({ who: by, action: `borg.key.${src.source === "none" ? "generate" : "rotate"}`, key: k, source: r.source, address: r.address });
  return r;
}

type Patch = { rpcUrl?: string; chainId?: number; relayPerDay?: number; credentialsPerDay?: number };

type Authorize = (s: Store) => Promise<unknown>;
export async function adminUpdateSettings(by: string, p: Patch, authorize?: Authorize) {
  requireCondition(!websiteOnly(), "請用兩把 Passkey 在節點收益與代理調整額度", 403);
  requireCondition(!guarded() || (authorize && p.rpcUrl === undefined && p.chainId === undefined), "專案節點為託管設定", 403);
  const d = await borgConfigDetail();
  const out: Partial<BorgSettings> = {};
  if (p.rpcUrl !== undefined) {
    if (d.rpcUrl.source === "env") throw new HttpError(409, "節點網址由環境變數設定");
    let u: URL;
    try {
      u = new URL(String(p.rpcUrl).trim());
    } catch {
      throw new HttpError(400, "節點網址格式錯誤");
    }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && !productionMode())) throw new HttpError(400, "節點網址需為 https");
    out.rpcUrl = u.toString().replace(/\/+$/, "");
  }
  const int = (v: unknown, name: string, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${name}需為 ${min}～${max} 的整數`);
    return n;
  };
  if (p.chainId !== undefined) {
    if (d.chainId.source === "env") throw new HttpError(409, "chain id 由環境變數設定");
    out.chainId = int(p.chainId, "chain id ", 1, 2 ** 31);
  }
  if (p.relayPerDay !== undefined) out.relayPerDay = int(p.relayPerDay, "每日代送上限", 1, 1000);
  if (p.credentialsPerDay !== undefined) out.credentialsPerDay = int(p.credentialsPerDay, "每日憑證上限", 1, 50);
  if ((out.rpcUrl || out.chainId) && (await ownersExist())) {
    // Info: (20261210 - Luphia) 已有主人合約時換節點只允許同一條鏈
    const id = await (await import("viem")).createPublicClient({ transport: (await import("viem")).http(out.rpcUrl ?? d.rpcUrl.value) }).getChainId().catch(() => null);
    if (id !== (out.chainId ?? d.chainId.value)) throw new HttpError(409, "已有會員的主人合約：只能換到同一條鏈（chain id 相同）的節點");
  }
  await update(async (s) => {
    await authorize?.(s);
    s.borgSettings = { ...(s.borgSettings ?? {}), ...out, updatedAt: Date.now(), updatedBy: by };
  });
  await writeAudit({ who: by, action: "borg.settings", fields: Object.keys(out), values: { ...out } });
  return out;
}

/** Info: (20261220 - Luphia) 只讀驗證既有工廠。與錢包部署分開，沿用 Borg 自己的 RPC、協定與會員鎖定規則。 */
export async function adminImportFactory(by: string, address: unknown, expected: unknown, save: boolean) {
  requireCondition(!guarded() || !save, "請從開站檢查核准並匯入工廠", 403);
  const d = await borgConfigDetail();
  if (d.ownerFactory.source === "env") throw new HttpError(409, "工廠地址由環境變數設定");
  if (await ownersExist()) throw new HttpError(409, "已有會員的主人合約由目前的工廠建立，不能更換");
  if (typeof address !== "string" || !isAddress(address) || address === zeroAddress) throw new HttpError(400, "請填寫有效的主人合約工廠地址");
  const factory = getAddress(address);
  const previous = d.ownerFactory.value ?? null;
  if (expected !== previous) throw new HttpError(409, "工廠已變更，請重新檢查");
  if (factory.toLowerCase() === previous?.toLowerCase()) throw new HttpError(400, "已使用這個工廠");
  const pub = await borgPublic();
  const abi = parseAbi(["function protocol() view returns (address)", "function predict(bytes32,bytes32,bytes32,bytes32) view returns (address)"]);
  const args = [zeroHash, zeroHash, zeroHash, zeroHash] as const;
  const [id, code, protocol, owner] = await Promise.all([
    pub.getChainId(), pub.getCode({ address: factory }),
    pub.readContract({ address: factory, abi, functionName: "protocol" }),
    pub.readContract({ address: factory, abi, functionName: "predict", args }),
  ]).catch(() => { throw new HttpError(422, "無法驗證主人合約工廠，請檢查 RPC、地址與合約版本"); });
  if (id !== d.chainId.value || !code || code === "0x" || protocol.toLowerCase() !== d.protocol.value.toLowerCase() ||
      owner !== predictOwner(factory, protocol, ...args)) throw new HttpError(422, "鏈 ID、協定或主人合約地址推導不符");
  if (save) await update(async (s) => {
    const now = await borgConfigDetail(s.borgSettings ?? {});
    if (Object.keys(s.borgOwners ?? {}).length || (now.ownerFactory.value ?? null) !== previous ||
        now.chainId.value !== id || now.protocol.value !== d.protocol.value || now.rpcUrl.value !== d.rpcUrl.value)
      throw new HttpError(409, "會員或鏈設定已變更，請重新檢查");
    await writeAudit({ who: by, action: "borg.factory.import", previous, factory, protocol, chainId: id });
    s.borgSettings = { ...(s.borgSettings ?? {}), ownerFactory: factory, updatedAt: Date.now(), updatedBy: by };
  });
  return { factory, protocol, chainId: id };
}

/** Info: (20261210 - Luphia) 由代送錢包部署主人合約工廠並記錄地址 */
export async function adminDeployFactory(by: string) {
  requireCondition(!guarded(), "請改由部署工作程序執行", 403);
  const d = await borgConfigDetail();
  if (d.ownerFactory.source === "env") throw new HttpError(409, "工廠地址由環境變數設定");
  if (await ownersExist()) throw new HttpError(409, "已有會員的主人合約由目前的工廠建立，不能更換");
  const cfg = await borgConfig();
  const art = factoryArtifact as { bytecode: Hex };
  const w = await borgRelayer();
  const pub = await borgPublic();
  const data = (art.bytecode + encodeAbiParameters([{ type: "address" }], [cfg.protocol]).slice(2)) as Hex;
  // Info: (20261210 - Luphia) 先確認代送錢包有 BOLT，避免把節點的原始錯誤丟給管理者
  const bal = await pub.getBalance({ address: w.account.address }).catch((e) => {
    throw chainError(e, "部署工廠", "admin");
  });
  if (bal === 0n) throw new HttpError(409, `代送錢包 ${w.account.address} 沒有 BOLT：請先從營運金庫轉入 BOLT，再部署工廠。`);
  let hash: Hex;
  try {
    hash = await w.sendTransaction({ data });
  } catch (e) {
    throw chainError(e, "部署工廠", "admin");
  }
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 }).catch((e) => {
    throw chainError(e, "等待部署交易", "admin");
  });
  if (r.status !== "success" || !r.contractAddress) throw new HttpError(502, `部署交易失敗（${hash}）`);
  const factory = getAddress(r.contractAddress);
  await update((s) => {
    if (Object.keys(s.borgOwners ?? {}).length || s.borgSettings?.ownerFactory !== d.ownerFactory.value)
      throw new HttpError(409, `會員或設定已變更，未切換至新部署的工廠 ${factory}`);
    s.borgSettings = { ...(s.borgSettings ?? {}), ownerFactory: factory, updatedAt: Date.now(), updatedBy: by };
  });
  await writeAudit({ who: by, action: "borg.factory.deploy", factory, tx: hash });
  return { factory, tx: hash };
}

export async function adminSetEnabled(by: string, on: boolean, authorize?: Authorize) {
  requireCondition(!websiteOnly() || !on, "請用兩把 Passkey 在節點收益與代理啟用服務", 403);
  requireCondition(!guarded() || authorize, "請重新核對管理員授權", 403);
  const d = await borgConfigDetail();
  if (d.enabled.source === "env") throw new HttpError(409, "開關由環境變數 BORG_ENABLED 設定");
  if (on) {
    const st = await borgSetup();
    const notReady = st.sections.flatMap((x) => x.steps).filter((x) => x.key !== "enabled" && x.ok !== true);
    if (notReady.length) throw new HttpError(409, `尚未完成：${notReady.map((x) => x.title).join("、")}`);
  }
  await update(async (s) => {
    await authorize?.(s);
    if (on && guarded()) await (await import("../activation/contracts")).requireOwner(s);
    s.borgSettings = { ...(s.borgSettings ?? {}), enabled: on, updatedAt: Date.now(), updatedBy: by };
  });
  await writeAudit({ who: by, action: on ? "borg.enable" : "borg.disable" });
  return { enabled: on };
}

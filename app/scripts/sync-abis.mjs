// Info: (20260927 - Luphia) 從 ../contracts/out 重新產生 ABI 與部署 bytecode（修改合約並 forge build 後執行）
import { readFileSync, writeFileSync } from "fs";
const OUT = new URL("../../contracts/out/", import.meta.url);
const names = {
  EntryPoint: "EntryPoint.sol/EntryPoint", CafecaAccount: "CafecaAccount.sol/CafecaAccount",
  IdentityAccountFactory: "IdentityAccountFactory.sol/IdentityAccountFactory", KeyringValidator: "KeyringValidator.sol/KeyringValidator",
  RecoveryValidator: "RecoveryValidator.sol/RecoveryValidator", ChannelValidator: "ChannelValidator.sol/ChannelValidator",
  ChannelManager: "ChannelManager.sol/ChannelManager",
  AttestationRegistry: "AttestationRegistry.sol/AttestationRegistry", DeviceDirectory: "DeviceDirectory.sol/DeviceDirectory",
  CafecaPaymaster: "CafecaPaymaster.sol/CafecaPaymaster",
  RotatingAttestationRegistry: "RotatingAttestationRegistry.sol/RotatingAttestationRegistry",
  IdentityRegistry: "IdentityRegistry.sol/IdentityRegistry",
  TestStable: "TestStable.sol/TestStable",
  MemberValidator: "MemberValidator.sol/MemberValidator",
  EntityAccountFactory: "EntityAccountFactory.sol/EntityAccountFactory",
  AuditAnchor: "AuditAnchor.sol/AuditAnchor",
  CafecaMultisig: "CafecaMultisig.sol/CafecaMultisig",
  CafecaAnchor: "CafecaAnchor.sol/CafecaAnchor",
  CafecaCreate3Factory: "CafecaCreate3Factory.sol/CafecaCreate3Factory",
  CafecaBorgOwner: "CafecaBorgOwner.sol/CafecaBorgOwner",
  CafecaBorgOwnerFactory: "CafecaBorgOwner.sol/CafecaBorgOwnerFactory",
  KeyringValidator2: "KeyringValidator2.sol/KeyringValidator2",
  Erc7739Hasher: "Erc7739Lib.sol/Erc7739Hasher",
  CafecaSharedAccount: "CafecaSharedAccount.sol/CafecaSharedAccount",
  CafecaSharedAccountFactory: "CafecaSharedAccountFactory.sol/CafecaSharedAccountFactory",
  AgentServiceBudget: "AgentServiceBudget.sol/AgentServiceBudget",
  AgentBudgetRoles: "AgentBudgetRoles.sol/AgentBudgetRoles",
  BudgetRoleAccount: "AgentBudgetRoles.sol/BudgetRoleAccount",
  ManagedAgentBudget: "AgentBudgetRoles.sol/ManagedAgentBudget",
};
// Info: (20261224 - Luphia) 個別合約更新沿用其他已釘選的 bytecode，避免重編譯改動無關的部署產物。
const registryOnly = process.argv.includes("--registry");
const ts = ["// Info: (20261220 - Luphia) 由 contracts/out 自動產生，請勿手動編輯", ""];
for (const [k, v] of Object.entries(names)) {
  const publish = !registryOnly || ["RotatingAttestationRegistry", "IdentityRegistry"].includes(k);
  const d = !publish && !["BudgetRoleAccount", "ManagedAgentBudget"].includes(k)
    ? JSON.parse(readFileSync(new URL(`./artifacts/${k}.json`, import.meta.url), "utf8"))
    : JSON.parse(readFileSync(new URL(`${v}.json`, OUT), "utf8"));
  // Info: (20261224 - Luphia) 五個角色及其受管預算只能由角色登記合約成套建立，應用僅需要它們的讀寫介面。
  if (publish && k !== "BudgetRoleAccount" && k !== "ManagedAgentBudget") {
    writeFileSync(new URL(`./artifacts/${k}.json`, import.meta.url), JSON.stringify({ abi: d.abi, bytecode: d.bytecode.object }));
  }
  ts.push(`export const ${k[0].toLowerCase() + k.slice(1)}Abi = ${JSON.stringify(d.abi)} as const;\n`);
}
writeFileSync(new URL("../src/lib/contracts/abis.ts", import.meta.url), ts.join("\n"));
console.log("ABI 已更新");

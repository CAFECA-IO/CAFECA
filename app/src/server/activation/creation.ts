// Info: (20261225 - Luphia) 白名單僅包含部署工作程序可建立的合約，排除資格子合約和用戶的主人實例。
import AuditAnchor from "../../../scripts/artifacts/AuditAnchor.json";
import CafecaAccount from "../../../scripts/artifacts/CafecaAccount.json";
import CafecaAnchor from "../../../scripts/artifacts/CafecaAnchor.json";
import CafecaBorgOwnerFactory from "../../../scripts/artifacts/CafecaBorgOwnerFactory.json";
import CafecaMultisig from "../../../scripts/artifacts/CafecaMultisig.json";
import CafecaPaymaster from "../../../scripts/artifacts/CafecaPaymaster.json";
import CafecaSharedAccount from "../../../scripts/artifacts/CafecaSharedAccount.json";
import CafecaSharedAccountFactory from "../../../scripts/artifacts/CafecaSharedAccountFactory.json";
import ChannelManager from "../../../scripts/artifacts/ChannelManager.json";
import ChannelValidator from "../../../scripts/artifacts/ChannelValidator.json";
import DeviceDirectory from "../../../scripts/artifacts/DeviceDirectory.json";
import EntityAccountFactory from "../../../scripts/artifacts/EntityAccountFactory.json";
import EntryPoint from "../../../scripts/artifacts/EntryPoint.json";
import Erc7739Hasher from "../../../scripts/artifacts/Erc7739Hasher.json";
import IdentityAccountFactory from "../../../scripts/artifacts/IdentityAccountFactory.json";
import KeyringValidator from "../../../scripts/artifacts/KeyringValidator.json";
import KeyringValidator2 from "../../../scripts/artifacts/KeyringValidator2.json";
import MemberValidator from "../../../scripts/artifacts/MemberValidator.json";
import RecoveryValidator from "../../../scripts/artifacts/RecoveryValidator.json";
import RotatingAttestationRegistry from "../../../scripts/artifacts/RotatingAttestationRegistry.json";

export const creation = {
  AuditAnchor,
  CafecaAccount,
  CafecaAnchor,
  CafecaBorgOwnerFactory,
  CafecaMultisig,
  CafecaPaymaster,
  CafecaSharedAccount,
  CafecaSharedAccountFactory,
  ChannelManager,
  ChannelValidator,
  DeviceDirectory,
  EntityAccountFactory,
  EntryPoint,
  Erc7739Hasher,
  IdentityAccountFactory,
  KeyringValidator,
  KeyringValidator2,
  MemberValidator,
  RecoveryValidator,
  RotatingAttestationRegistry,
};

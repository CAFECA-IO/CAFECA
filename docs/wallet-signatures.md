# 錢包簽章編碼參照

下列格式用於錢包與合約開發查驗。機構登入請直接使用[私密登入 SDK](integration.md)。舊版 Sign-In 的地址簽章限本機示範。

CAFECA 身分是智能合約帳戶，簽章由使用者的 FIDO2 金鑰（Passkey 或實體卡）以 **WebAuthn ES256（P-256）** 產生，再包成帳戶合約看得懂的格式。

**建議一律呼叫 `account.isValidSignature(hash, signature)` 驗證，不要自行解析。** 原因有兩個：

- 金鑰會新增、移除、輪替，只有合約知道目前哪些有效。
- 身分會從第一代 KeyringValidator 換到 ERC-7739 的第二代（見下方第二代說明），簽章格式不同，但 `isValidSignature` 的呼叫方式不變。

以下規格給需要除錯、稽核，或在沒有 EVM 函式庫的環境實作的人。

## 各情境簽署的 hash

| 情境 | 被簽的 32-byte `hash` | 簽章格式 |
| --- | --- | --- |
| 登入 | `hashTypedData`（`CAFECA Sign-In`，僅本機示範） | ERC-1271 |
| 簽章通道 `signMessage` | `hashMessage(message)`（EIP-191：`"\x19Ethereum Signed Message:\n" + len + message` 再 keccak256，len 為 UTF-8 位元組數的十進位字串） | ERC-1271 |
| 簽章通道 `signTypedData` | `hashTypedData(typedData)`（EIP-712） | ERC-1271 |
| 鏈上操作（UserOperation） | EntryPoint v0.8 的 `userOpHash` | `UserOp.signature` |

## ERC-1271 簽章版面

```
signature      = validator (20 bytes) ‖ abi.encode(SignatureData)

SignatureData  = (bytes32 keyId, WebAuthnSig sig)
WebAuthnSig    = (bytes   authenticatorData,
                  string  clientDataJSON,
                  uint256 challengeIndex,
                  uint256 typeIndex,
                  bytes32 r,
                  bytes32 s)
```

帳戶合約取前 20 bytes 當作 validator 位址，確認是已安裝的模組後，把其餘 bytes 交給該模組的 `isValidSignatureWithSender`。

| 欄位 | 說明 |
| --- | --- |
| `validator` | 裝置 Passkey 與實體卡的簽章一律是 **KeyringValidator**，由受信任的部署檔及帳戶已安裝的模組確認地址 |
| `keyId` | `keccak256(abi.encode(qx, qy))`，即 P-256 公鑰座標的雜湊；公鑰可用 `keyring.getKey(account, keyId)` 查詢 |
| `authenticatorData` | 瀏覽器回傳的原始 bytes：`rpIdHash (32) ‖ flags (1) ‖ signCount (4) ‖ [擴充]`。flags 必須有 UP（0x01）與 UV（0x04），不可有 AT（0x40） |
| `clientDataJSON` | 瀏覽器回傳的原始 UTF-8 JSON 字串，**不可重新排版或重新序列化** |
| `challengeIndex` | `"challenge":"` 在 `clientDataJSON` 中的起始 byte 位置 |
| `typeIndex` | `"type":"webauthn.get"` 在 `clientDataJSON` 中的起始 byte 位置 |
| `r`, `s` | P-256 簽章，**`s` 必須 ≤ n/2**（low-s，防止簽章延展），錢包會自動正規化 |

實際的 abi.encode 版面（位移從第 21 個 byte 起算；登入簽章總長約 600 bytes）：

```
0x000  0x20                      → SignatureData 起點
0x020  keyId
0x040  0x40                      → sig 相對 SignatureData 的位移（sig 起點 0x060）
0x060  0xc0                      → authenticatorData 位移（起點 0x120）
0x080  0x120                     → clientDataJSON 位移（起點 0x180）
0x0a0  challengeIndex            例：0x17（23）
0x0c0  typeIndex                 例：0x01
0x0e0  r
0x100  s
0x120  authenticatorData 長度     例：0x25（37）
0x140  authenticatorData（補齊 32 的倍數）
0x180  clientDataJSON 長度        例：0x86（134）
0x1a0  clientDataJSON（補齊 32 的倍數）
```

## KeyringValidator 的驗證規則

1. `keyId` 必須是這個帳戶目前有效的金鑰（裝置金鑰 DAILY 或實體卡 MASTER 皆可）。
2. `authenticatorData` 前 32 bytes 必須等於該金鑰登記時的 `rpIdHash`，也就是 `sha256(CAFECA 錢包的 RP ID)`，RP ID 為錢包網域的主機名稱。
3. flags 必須有 UP 與 UV（使用者在場並通過指紋／PIN），不可有 AT。
4. `clientDataJSON` 在 `typeIndex` 處必須是 `"type":"webauthn.get"`。
5. `clientDataJSON` 在 `challengeIndex` 處必須是 `"challenge":"<base64url(hash)>"`，其中 base64url 不補 `=`，編碼的是 32-byte hash 的原始 bytes。
6. `s ≤ n/2`。
7. 以 `sha256(authenticatorData ‖ sha256(clientDataJSON))` 為訊息，用金鑰的 `(qx, qy)` 做 P-256 驗證。鏈上優先使用 EIP-7951 precompile（0x100），沒有時退回 Solidity 實作。

驗證時綁定的是 `rpIdHash`，合約不檢查 `clientDataJSON` 裡的 `origin`。

交易額度（單筆與每日上限）只能由 CAFECA 管理者調整（KeyringValidator v2 的 `setLimitsFor`，發出 `LimitsSetByAdmin` 事件），使用者的裝置金鑰與實體卡都不能修改；透過簽章通道送出的 `sendCalls` 也一樣。

## 其他簽章格式

| 對象 | 格式 |
| --- | --- |
| UserOperation（KeyringValidator） | `UserOp.signature = abi.encode(SignatureData)`，**沒有** 20-byte 前綴。validator 由 `nonce` 的最高 160 bits 指定（`nonce = validator << 96 ‖ 序號`），挑戰值是 `userOpHash` |
| 實體卡（MASTER）的 UserOp | 同上，另外 flags 不可有 BE（0x08，可同步的金鑰不能當卡片）。操作需要卡片確認時，`authenticatorData` 必須是 77 bytes：37 bytes 之後接卡片擴充 CBOR `{ "ctxd": bstr(32) }`（`A1 64 63747864 58 20` ‖ 32 bytes），flags 帶 ED（0x80）。`ctxd = sha256(abi.encode(TxSummary[]))` 是卡片螢幕顯示內容的雜湊，必須等於鏈上 `previewAssessment` 算出的值（所見即所簽，規格 `9.2） |
| AI 子錢包／支出通道帳戶（ChannelValidator） | ERC-1271：`validator (20) ‖ r (32) ‖ s (32) ‖ v (1)`，由通道操作者以 secp256k1 直接對 `hash` 簽署（不加 EIP-191 前綴）；通道撤銷後失效 |
| 平台備援金鑰（RecoveryValidator） | 不能產生一般簽章，`isValidSignature` 一律回傳無效 |

## 解析範例（viem）

以下是第一代（`contracts.keyring`）的格式；第二代見下方第二代說明。

```ts
import { decodeAbiParameters, slice, type Hex } from "viem";

const SIGNATURE_DATA = [{
  type: "tuple",
  components: [
    { name: "keyId", type: "bytes32" },
    { name: "sig", type: "tuple", components: [
      { name: "authenticatorData", type: "bytes" },
      { name: "clientDataJSON", type: "string" },
      { name: "challengeIndex", type: "uint256" },
      { name: "typeIndex", type: "uint256" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ] },
  ],
}] as const;

export function decodeCafecaSignature(signature: Hex) {
  const validator = slice(signature, 0, 20);
  const [data] = decodeAbiParameters(SIGNATURE_DATA, slice(signature, 20));
  return { validator, keyId: data.keyId, ...data.sig };
}
```

錢包端的編碼實作見 [`app/src/lib/userop.ts`](../app/src/lib/userop.ts)（`encode1271`、`encodeKeyringSignature`）與 [`app/src/lib/webauthn.ts`](../app/src/lib/webauthn.ts)。合約端的驗證見 [`contracts/src/lib/WebAuthnLib.sol`](../contracts/src/lib/WebAuthnLib.sol) 與 `KeyringValidator.isValidSignatureWithSender`。

## 第二代（ERC-7739）

新身分與升級後的身分使用 `KeyringValidator2`。金鑰不直接簽 `hash`，而是簽綁定帳戶本身的 EIP-712 結構，同一把金鑰簽的東西不能挪到其他帳戶。

```
signature = keyring2 (20 bytes) ‖ abi.encode(Sig7739)
Sig7739   = (bytes32 keyId, WebAuthnSig sig, bytes32 appDomainSeparator, bytes32 contents, string contentsDescription)
```

- `appDomainSeparator = 0`：PersonalSign。金鑰簽 `keccak256("\x19\x01" ‖ 帳戶 domainSeparator ‖ keccak256(abi.encode(keccak256("PersonalSign(bytes prefixed)"), hash)))`。
- 其他：TypedDataSign（巢狀 EIP-712）。`hash` 必須等於 `keccak256("\x19\x01" ‖ appDomainSeparator ‖ contents)`。
- 帳戶 domain：`name = "CafecaAccount"`、`version = "1"`、`chainId`、`verifyingContract = 帳戶`。
- 裝置金鑰不能簽名稱以 `Permit` 開頭的結構（ERC-2612、Permit2），只有實體卡可以。

詳細規則、部署與升級方式見 [ERC-7739 部署說明](erc7739-deploy.md)。

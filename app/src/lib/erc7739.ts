import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  getTypesForEIP712Domain,
  hashDomain,
  hashStruct,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
  type TypedData,
  type TypedDataDefinition,
} from "viem";
import type { WebAuthnSig } from "./userop";

/**
 * Info: (20261211 - Luphia)
 * ERC-7739 防禦性重雜湊（與 contracts/src/lib/Erc7739Lib.sol 一致）。
 * 第二代 KeyringValidator（keyring2）的帳戶，Passkey 簽的不是應用程式給的 hash，而是綁定帳戶本身的 EIP-712 結構：
 * - PersonalSign：signMessage、伺服器給的挑戰 hash
 * - TypedDataSign：signTypedData（巢狀 EIP-712）
 * ERC-1271 簽章 = keyring2 地址（20 bytes）‖ abi.encode(Sig7739)
 */

export const ACCOUNT_DOMAIN = { name: "CafecaAccount", version: "1" } as const;

const DOMAIN_TYPEHASH = keccak256(stringToHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"));
const PERSONAL_SIGN_TYPEHASH = keccak256(stringToHex("PersonalSign(bytes prefixed)"));
const b32 = { type: "bytes32" } as const;

export function accountDomainSeparator(account: Address, chainId: number): Hex {
  return keccak256(
    encodeAbiParameters(
      [b32, b32, b32, { type: "uint256" }, { type: "address" }],
      [DOMAIN_TYPEHASH, keccak256(stringToHex(ACCOUNT_DOMAIN.name)), keccak256(stringToHex(ACCOUNT_DOMAIN.version)), BigInt(chainId), account],
    ),
  );
}

export function personalSignHash(account: Address, chainId: number, hash: Hex): Hex {
  return keccak256(concat(["0x1901", accountDomainSeparator(account, chainId), keccak256(encodeAbiParameters([b32, b32], [PERSONAL_SIGN_TYPEHASH, hash]))]));
}

/** Info: (20261211 - Luphia) contentsDescription → contentsType、contentsName（不合規時 name 為 null；規則同合約） */
export function parseDescription(desc: string): { type: string; name: string } | null {
  if (!desc) return null;
  let name: string;
  let type: string;
  if (desc.endsWith(")")) {
    const i = desc.indexOf("(");
    if (i <= 0) return null;
    name = desc.slice(0, i);
    type = desc;
  } else {
    const i = desc.lastIndexOf(")");
    if (i < 0) return null;
    name = desc.slice(i + 1);
    type = desc.slice(0, i + 1);
    if (!type.startsWith(name + "(")) return null;
  }
  if (!name || /^[a-z]/.test(name) || /[,() \u0000]/.test(name)) return null;
  return { type, name };
}

/** Info: (20261211 - Luphia) TypedDataSign 的 hash；格式不合或與應用程式的 hash 對不上時回傳 null */
export function typedSignHash(account: Address, chainId: number, hash: Hex, appDomainSeparator: Hex, contents: Hex, desc: string): Hex | null {
  if (keccak256(concat(["0x1901", appDomainSeparator, contents])).toLowerCase() !== hash.toLowerCase()) return null;
  const d = parseDescription(desc);
  if (!d) return null;
  const typehash = keccak256(
    stringToHex(`TypedDataSign(${d.name} contents,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)${d.type}`),
  );
  const structHash = keccak256(
    encodeAbiParameters(
      [b32, b32, b32, b32, { type: "uint256" }, { type: "address" }, b32],
      [typehash, contents, keccak256(stringToHex(ACCOUNT_DOMAIN.name)), keccak256(stringToHex(ACCOUNT_DOMAIN.version)), BigInt(chainId), account, `0x${"0".repeat(64)}`],
    ),
  );
  return keccak256(concat(["0x1901", appDomainSeparator, structHash]));
}

/** Info: (20261211 - Luphia) EIP-712 encodeType（主型別在前，其餘依名稱排序） */
export function encodeType(types: Record<string, readonly { name: string; type: string }[]>, primaryType: string): string {
  const deps = new Set<string>();
  const walk = (t: string) => {
    const base = t.replace(/(\[[0-9]*\])+$/, "");
    if (deps.has(base) || !types[base]) return;
    deps.add(base);
    for (const f of types[base]) walk(f.type);
  };
  walk(primaryType);
  deps.delete(primaryType);
  return [primaryType, ...[...deps].sort()].map((t) => `${t}(${types[t].map((f) => `${f.type} ${f.name}`).join(",")})`).join("");
}

export type Erc7739Typed = { appDomainSeparator: Hex; contents: Hex; contentsDescription: string; hash: Hex };

/** Info: (20261211 - Luphia) 由 signTypedData 的參數算出巢狀 EIP-712 需要的欄位（隱含模式：contentsDescription＝contentsType） */
export function typedParts<const T extends TypedData | Record<string, unknown>, P extends string>(def: TypedDataDefinition<T, P>): Erc7739Typed {
  const d = def as unknown as { domain?: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> };
  const types = { EIP712Domain: getTypesForEIP712Domain({ domain: d.domain ?? {} }), ...d.types };
  const appDomainSeparator = hashDomain({ domain: d.domain ?? {}, types } as never);
  const contents = hashStruct({ data: d.message, primaryType: d.primaryType, types } as never);
  const contentsDescription = encodeType(d.types, d.primaryType);
  return { appDomainSeparator, contents, contentsDescription, hash: keccak256(concat(["0x1901", appDomainSeparator, contents])) };
}

const WEBAUTHN_SIG = {
  type: "tuple",
  components: [
    { name: "authenticatorData", type: "bytes" },
    { name: "clientDataJSON", type: "string" },
    { name: "challengeIndex", type: "uint256" },
    { name: "typeIndex", type: "uint256" },
    { name: "r", type: "bytes32" },
    { name: "s", type: "bytes32" },
  ],
} as const;
const SIG7739 = [
  {
    type: "tuple",
    components: [
      { name: "keyId", type: "bytes32" },
      { name: "sig", ...WEBAUTHN_SIG },
      { name: "appDomainSeparator", type: "bytes32" },
      { name: "contents", type: "bytes32" },
      { name: "contentsDescription", type: "string" },
    ],
  },
] as const;

const ZERO32 = `0x${"0".repeat(64)}` as Hex;

/** Info: (20261211 - Luphia) ERC-1271 簽章：keyring2 ‖ abi.encode(Sig7739)。typed 為空時是 PersonalSign */
export function encode7739(keyring2: Address, keyId: Hex, sig: WebAuthnSig, typed?: Omit<Erc7739Typed, "hash">): Hex {
  return concat([
    keyring2,
    encodeAbiParameters(SIG7739, [
      {
        keyId,
        sig,
        appDomainSeparator: typed?.appDomainSeparator ?? ZERO32,
        contents: typed?.contents ?? ZERO32,
        contentsDescription: typed?.contentsDescription ?? "",
      },
    ]),
  ]);
}

export function decode7739(signature: Hex): { validator: Address; keyId: Hex; sig: WebAuthnSig; appDomainSeparator: Hex; contents: Hex; contentsDescription: string } | null {
  try {
    if (signature.length < 2 + 40 + 128) return null;
    const validator = `0x${signature.slice(2, 42)}` as Address;
    const [d] = decodeAbiParameters(SIG7739, `0x${signature.slice(42)}`);
    return {
      validator,
      keyId: d.keyId,
      sig: d.sig as WebAuthnSig,
      appDomainSeparator: d.appDomainSeparator,
      contents: d.contents,
      contentsDescription: d.contentsDescription,
    };
  } catch {
    return null;
  }
}

/** Info: (20261211 - Luphia) 金鑰實際要簽的 hash；isPermit 時裝置金鑰不能簽（與合約相同） */
export function signedHashFor(account: Address, chainId: number, hash: Hex, d: { appDomainSeparator: Hex; contents: Hex; contentsDescription: string }): { hash: Hex; isPermit: boolean } | null {
  if (/^0x0{64}$/i.test(d.appDomainSeparator)) return { hash: personalSignHash(account, chainId, hash), isPermit: false };
  const h = typedSignHash(account, chainId, hash, d.appDomainSeparator, d.contents, d.contentsDescription);
  if (!h) return null;
  return { hash: h, isPermit: parseDescription(d.contentsDescription)!.name.startsWith("Permit") };
}

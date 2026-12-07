import { encodeAbiParameters, keccak256, toBytes, type Hex } from "viem";

/**
 * 與 CafecaAnchor.headerHashOf 相同的 header 雜湊（不含 chainId：換鏈時同一份歷史雜湊相同）。
 * 平台先在鏈下算好整條 header 鏈並保存（唯一真實來源），上鏈只是見證。
 */
export const HEADER_TAG = keccak256(toBytes("CAFECA_ANCHOR_HEADER_V1"));
export const ZERO32 = `0x${"0".repeat(64)}` as Hex;

export function seqTypeId(seqType: string): Hex {
  return keccak256(toBytes(seqType));
}

export function headerHashOf(seqType: string, seqId: number, root: Hex, prevHeaderHash: Hex, meta: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
      [HEADER_TAG, seqTypeId(seqType), BigInt(seqId), root, prevHeaderHash, keccak256(meta)],
    ),
  );
}

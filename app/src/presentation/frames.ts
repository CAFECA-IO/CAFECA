import { ensure, fingerprint } from "./profile";

export const SOURCE = "CFS1.";
const pieceLength = 320;
export const maxFrames = 16;

export async function frames(value: string) {
  ensure(value.length <= pieceLength * maxFrames && /^CF[ERPS]1\.[A-Za-z0-9_.-]+$/.test(value));
  if (value.length <= pieceLength) return [value];
  const count = Math.ceil(value.length / pieceLength);
  const tag = (await fingerprint(value)).slice(0, 24);
  return Array.from({ length: count }, (_, i) =>
    ["CFQ1", value.charAt(2), tag, i + 1, count, value.slice(i * pieceLength, (i + 1) * pieceLength)].join("."));
}

// Info: (20261229 - Luphia) 分幀摘要只用於重組，信任仍取決於完整解密、簽章及當次請求。
export function collect(prefix: string) {
  const pieces = new Map<number, string>();
  let expected = "", total = 0, done = false;
  return async (raw: string) => {
    ensure(!done && raw.length <= pieceLength + 50);
    if (raw.startsWith(prefix)) {
      ensure(!expected && raw.length <= pieceLength);
      done = true;
      return { have: 1, total: 1, value: raw };
    }
    const match = /^CFQ1\.([ERPS])\.([a-f0-9]{24})\.([1-9]\d?)\.([1-9]\d?)\.([A-Za-z0-9_.-]+)$/.exec(raw);
    ensure(match && match[1] === prefix.charAt(2), "mismatch");
    const [, , tag, index, count, chunk] = match;
    const i = Number(index), n = Number(count);
    ensure(i <= n && n > 1 && n <= maxFrames && (i < n ? chunk.length === pieceLength : chunk.length <= pieceLength));
    ensure(!expected || (expected === tag && total === n), "mismatch");
    ensure(!pieces.has(i) || pieces.get(i) === chunk, "mismatch");
    expected = tag;
    total = n;
    pieces.set(i, chunk);
    if (pieces.size !== n) return { have: pieces.size, total };
    done = true;
    const value = Array.from({ length: n }, (_, k) => pieces.get(k + 1)).join("");
    ensure(value.startsWith(prefix) && (await fingerprint(value)).startsWith(tag), "mismatch");
    return { have: n, total, value };
  };
}

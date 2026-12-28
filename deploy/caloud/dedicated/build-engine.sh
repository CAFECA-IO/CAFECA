#!/usr/bin/env bash
# Info: (20261228 - Luphia) 從已審閱的 Borg 提交建立獨立來源樹，不修改操作者的 checkout 或沿用其他網路的設定。
set -euo pipefail
umask 077
if [[ $# != 2 || -e "$2" || -L "$2" ]]; then
  echo 'bash build-engine.sh BORG_REPO NEW_BUILD_DIRECTORY' >&2
  exit 2
fi
rev=71c0f5c1fdc4186fc61de4dbcb3f21654e50c33a
mkdir -m 700 "$2"
work=$(cd "$2" && pwd -P)
mkdir "$work/src"
git -C "$1" archive "$rev" -- chain crates/borg-keystore docs/images/borgchain-light.svg \
  docs/images/explorer-network.webp docs/design/vendor docs/design/certificate-pdf.js | tar -xf - -C "$work/src"
cd "$work/src/chain"
# Info: (20261228 - Luphia) archive 保留交易與區塊。另保留十天的狀態變更，讓七天試辦期內的部署可以回查同一高度。
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const file = "crates/store/src/lib.rs";
const code = readFileSync(file, "utf8");
const before = "pub const HISTORY_BLOCKS: u64 = 128;";
if (code.split(before).length !== 2) throw Error("STORE_VERSION");
writeFileSync(file, code.replace(before, "pub const HISTORY_BLOCKS: u64 = 432_000;"));
JS
export RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$work/src/chain/target"
if [[ $(uname -s) = Darwin ]]; then
  # Info: (20261228 - Luphia) Zig 0.17 的 x86_64 標頭缺少這個空的相容檔。只給交叉編譯的 C 相依套件使用。
  mkdir -p "$work/inc/asm"
  touch "$work/inc/asm/cachectl.h"
  export ZIG_GLOBAL_CACHE_DIR="$work/zig-cache"
  export CFLAGS_x86_64_unknown_linux_gnu="-I$work/inc -Wno-date-time"
  export CXXFLAGS_x86_64_unknown_linux_gnu="-Wno-date-time"
  cargo zigbuild --locked --offline --release --target x86_64-unknown-linux-gnu.2.31 -p borg-node --bin borg-chain -j 5
  binary="$CARGO_TARGET_DIR/x86_64-unknown-linux-gnu/release/borg-chain"
else
  [[ $(uname -s) = Linux && $(uname -m) = x86_64 ]]
  cargo build --locked --offline --release -p borg-node --bin borg-chain
  binary="$CARGO_TARGET_DIR/release/borg-chain"
fi
node --input-type=module - "$binary" "$rev" <<'JS'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const bytes = readFileSync(process.argv[2]);
if (bytes.readUInt32BE() !== 0x7f454c46 || bytes[4] !== 2 || bytes.readUInt16LE(18) !== 62) throw Error("ENGINE_FORMAT");
console.log(JSON.stringify({ source: process.argv[3], sha256: createHash("sha256").update(bytes).digest("hex") }));
JS

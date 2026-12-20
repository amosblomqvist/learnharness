#!/bin/bash
# Builds the program that turns a story into an MP4 (engine/film, Rust with fframes) into ../.build/film.
# Takes about 5 minutes the first time. Needs rustup with Rust 1.95 or newer, uv, clang, pkg-config, git, and nasm and the
# Vulkan headers; on Arch it fetches those two itself, without installing them.
set -euo pipefail
cd "$(dirname "$0")/film"; OUT="$(cd ../.. && pwd)/.build/film"; MODULES="$(cd ../../../../.. && pwd)/node_modules"
mkdir -p "$OUT/fonts" "$OUT/tools"
uv run -q --no-project --with fonttools --with brotli python fonts.py "$MODULES" "$OUT/fonts"
for need in nasm vulkan-headers; do
	if [ $need = nasm ] && command -v nasm >/dev/null || [ $need = vulkan-headers ] && [ -e /usr/include/vulkan/vulkan.h ]; then continue; fi
	[ -e "$OUT/tools/$need" ] && continue
	command -v pacman >/dev/null || { echo "Please install $need"; exit 1; }
	curl -sfL "$(pacman -Sp $need | tail -1)" -o "$OUT/tools/$need.tar.zst"
	tar --force-local -C "$OUT/tools" -xf "$OUT/tools/$need.tar.zst" usr && mv "$OUT/tools/$need.tar.zst" "$OUT/tools/$need"
done
export PATH="$OUT/tools/usr/bin:$PATH" CPATH="$OUT/tools/usr/include" BINDGEN_EXTRA_CLANG_ARGS="-I$OUT/tools/usr/include" CARGO_TARGET_DIR="$OUT/target"
export MISE_RUST_VERSION="${MISE_RUST_VERSION:-stable}" # only matters where mise provides rustup
rustup run stable cargo build --release --locked
cp "$OUT/target/release/story-film" "$OUT/story-film"
echo "Ready: $OUT/story-film. $OUT/target can be deleted."

#!/usr/bin/env bash
#
# Builds the wheels in python/wheels/ that PyPI does not have for Apple
# silicon, so the runtime's video env installs with no compiler and no
# Homebrew: pycairo (with cairo, pixman, freetype and libpng built from
# pinned sources and bundled into the wheel), docopt and srt.
#
#   bash scripts/build-python-wheels.sh
#
# With `zonos`, builds the voice clone env's wheels instead: ZONOS3-Mini's
# workspace packages zonos3, zonos3-mlx and fusealign-hub (pure Python, not on
# PyPI) from the pinned commit, and argbind, julius and randomname (PyPI has
# only their sdists), then re-locks python/zonos-requirements.lock with the
# versions ZONOS3-Mini's own uv.lock pins:
#
#   bash scripts/build-python-wheels.sh zonos
#
# Dev-time only (Apple silicon Mac with the Xcode command line tools, uv and
# pkg-config). Every source is checked by SHA-256 (ZONOS3-Mini by its git
# commit); everything is built for macOS 14 into a temp folder that is removed
# afterwards. After rebuilding pycairo, docopt and srt, re-lock
# python/video-requirements.lock (see python/README.md).

set -euo pipefail

WHAT="${1:-cairo}"
[[ "$WHAT" == cairo || "$WHAT" == zonos ]] || { echo "usage: build-python-wheels.sh [zonos]" >&2; exit 2; }

die() { echo "build-python-wheels: $*" >&2; exit 1; }

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || die "run this on an Apple silicon Mac"
for tool in uv cc make pkg-config otool shasum curl git; do
	command -v "$tool" >/dev/null || die "$tool is required"
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$REPO/python/wheels"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/lh-wheels.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PREFIX="$WORK/prefix"
SRC="$WORK/src"
mkdir -p "$PREFIX" "$SRC" "$WORK/dist"

export MACOSX_DEPLOYMENT_TARGET=14.0
export CFLAGS="-arch arm64 -O2"
export LDFLAGS="-arch arm64 -Wl,-headerpad_max_install_names"
# Only our prefix is visible to pkg-config, so nothing links Homebrew's libraries.
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_PATH=""
export CMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local"
# uv keeps its Python and cache inside the temp folder.
export UV_CACHE_DIR="$WORK/uv-cache" UV_PYTHON_INSTALL_DIR="$WORK/python"

CAIRO=1.18.6
CAIRO_SHA=1c767308174337a74694da0f3ec069c271452163a1ef4540964c50c301f157d4
PIXMAN=0.46.4
PIXMAN_SHA=a098c33924754ad43f981b740f6d576c70f9ed1006e12221b1845431ebce1239
FREETYPE=2.14.3
FREETYPE_SHA=36bc4f1cc413335368ee656c42afca65c5a3987e8768cc28cf11ba775e785a5f
LIBPNG=1.6.59
LIBPNG_SHA=d80dd2a38a37f803cb9b6ac7b14bd6e74ddc3b654780a8380bdf93523fdb4389
ZONOS_REPO=https://github.com/Zyphra/ZONOS3-Mini
ZONOS_COMMIT=a50e14117d99181ba7f28047b451ba03ba1a09a9

# log <cmd...>: runs quietly into build.log; on failure shows its tail.
log() {
	"$@" >>"$WORK/build.log" 2>&1 || { tail -40 "$WORK/build.log" >&2; die "failed: $*"; }
}

# fetch <url> <sha256> <file>: downloads into $SRC, checks the hash, unpacks.
fetch() {
	curl -sSfL --retry 3 -o "$SRC/$3" "$1"
	echo "$2  $SRC/$3" | shasum -a 256 -c - >/dev/null || die "checksum mismatch for $3"
	tar -xf "$SRC/$3" -C "$SRC"
}

echo "• build tools"
uv venv -q "$WORK/venv" --python 3.12.12 --managed-python --no-config
PY="$WORK/venv/bin/python"
uv pip install -q --python "$PY" --no-config \
	pip==26.3 setuptools==84.2.1 wheel==0.48.0 meson==1.12.1 meson-python==0.22.1 ninja==1.13.2 delocate==0.13.0
export PATH="$WORK/venv/bin:$PATH"

if [[ "$WHAT" == zonos ]]; then
	echo "• ZONOS3-Mini $ZONOS_COMMIT"
	Z="$SRC/zonos"
	log git clone -q --filter=blob:none --no-checkout "$ZONOS_REPO" "$Z"
	log git -C "$Z" checkout -q "$ZONOS_COMMIT"
	[[ "$(git -C "$Z" rev-parse HEAD)" == "$ZONOS_COMMIT" ]] || die "ZONOS3-Mini is not at $ZONOS_COMMIT"
	# fusealign-hub is a submodule, at the commit the pinned commit records.
	log git -C "$Z" submodule update -q --init third_party/fusealign-multilingual
	# Wheels with the commit's time in their zip entries, so a rebuild gives the same files.
	export SOURCE_DATE_EPOCH="$(git -C "$Z" log -1 --format=%ct)"
	for pkg in model servers/mlx third_party/fusealign-multilingual; do
		log "$PY" -m pip wheel --no-deps --no-build-isolation --no-cache-dir --isolated "$Z/$pkg" -w "$WORK/dist"
	done
	# Hash-checked sdists of dependencies PyPI has no wheels for (the versions ZONOS3-Mini's uv.lock pins).
	cat >"$WORK/zonos-sdists.txt" <<'EOF'
argbind==0.3.9 --hash=sha256:1b159c04af56858a91d59c7a47bc9ea39d96adfce1d7fcfa38050d7ac9815745
julius==0.2.7 --hash=sha256:3c0f5f5306d7d6016fcc95196b274cae6f07e2c9596eed314e4e7641554fbb08
randomname==0.2.1 --hash=sha256:b79b98302ba4479164b0a4f87995b7bebbd1d91012aeda483341e3e58ace520e
EOF
	log "$PY" -m pip wheel --no-deps --no-binary :all: --no-build-isolation --require-hashes \
		-r "$WORK/zonos-sdists.txt" -w "$WORK/dist" --no-cache-dir --isolated
	ZONOS_WHEELS=(zonos3-0.1.0 zonos3_mlx-0.1.0 fusealign_hub-0.1.0 argbind-0.3.9 julius-0.2.7 randomname-0.2.1)
	for w in "${ZONOS_WHEELS[@]}"; do
		rm -f "$OUT/$w"-*.whl
		cp "$WORK/dist/$w"-*.whl "$OUT"/ || die "no $w wheel: $(ls "$WORK/dist")"
	done
	mkdir -p "$OUT/LICENSES/zonos3-mini"
	cp "$Z/LICENSE" "$Z/NOTICE" "$OUT/LICENSES/zonos3-mini/"
	cp "$Z/third_party/fusealign-multilingual/LICENSE" "$OUT/LICENSES/zonos3-mini/fusealign-LICENSE"

	echo "• lock"
	# The versions ZONOS3-Mini's uv.lock resolves for zonos3-mlx (its own packages left out: they're the wheels above).
	log uv export --project "$Z" --frozen --no-config --package zonos3-mlx --no-dev --no-hashes \
		--no-emit-workspace --no-emit-local --no-annotate --no-header -o "$WORK/zonos-constraints.txt"
	# From scratch: an existing lock would keep the hashes of wheels just rebuilt.
	rm -f "$REPO/python/zonos-requirements.lock"
	(cd "$REPO/python" && log uv pip compile --no-config --generate-hashes --python-version 3.12 \
		--python-platform aarch64-apple-darwin -c "$WORK/zonos-constraints.txt" \
		--custom-compile-command "bash scripts/build-python-wheels.sh zonos" \
		zonos-requirements.in -o zonos-requirements.lock)
	# Name the constraints by where they come from, not by this run's temp folder.
	sed -i '' "s|-c $WORK/zonos-constraints.txt|ZONOS3-Mini's uv.lock|" "$REPO/python/zonos-requirements.lock"
	for w in "${ZONOS_WHEELS[@]}"; do ls -l "$OUT/$w"-*.whl; done
	exit 0
fi

# zlib is macOS's own (/usr/lib/libz.1.dylib); libpng's pkg-config file asks for it.
mkdir -p "$PREFIX/lib/pkgconfig"
cat >"$PREFIX/lib/pkgconfig/zlib.pc" <<'EOF'
Name: zlib
Description: macOS system zlib
Version: 1.2.12
Libs: -lz
Cflags:
EOF

echo "• libpng $LIBPNG"
fetch "https://download.sourceforge.net/libpng/libpng-$LIBPNG.tar.xz" "$LIBPNG_SHA" "libpng-$LIBPNG.tar.xz"
(cd "$SRC/libpng-$LIBPNG" && log ./configure --prefix="$PREFIX" --disable-static --enable-shared --disable-tools \
	&& log make -j"$(sysctl -n hw.ncpu)" && log make install)

echo "• freetype $FREETYPE"
fetch "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE.tar.xz" "$FREETYPE_SHA" "freetype-$FREETYPE.tar.xz"
log meson setup "$SRC/freetype-build" "$SRC/freetype-$FREETYPE" --prefix="$PREFIX" --libdir=lib --buildtype=release \
	--wrap-mode=nofallback -Dbrotli=disabled -Dbzip2=disabled -Dharfbuzz=disabled -Dpng=disabled -Dzlib=internal -Dtests=disabled
log ninja -C "$SRC/freetype-build" install

echo "• pixman $PIXMAN"
fetch "https://cairographics.org/releases/pixman-$PIXMAN.tar.xz" "$PIXMAN_SHA" "pixman-$PIXMAN.tar.xz"
log meson setup "$SRC/pixman-build" "$SRC/pixman-$PIXMAN" --prefix="$PREFIX" --libdir=lib --buildtype=release \
	--wrap-mode=nofallback -Dgtk=disabled -Dlibpng=disabled -Dtests=disabled -Ddemos=disabled -Dopenmp=disabled
log ninja -C "$SRC/pixman-build" install

echo "• cairo $CAIRO"
fetch "https://cairographics.org/releases/cairo-$CAIRO.tar.xz" "$CAIRO_SHA" "cairo-$CAIRO.tar.xz"
# Image, PNG, SVG, PDF and PostScript surfaces with Quartz and FreeType fonts;
# no X11, fontconfig or glib.
log meson setup "$SRC/cairo-build" "$SRC/cairo-$CAIRO" --prefix="$PREFIX" --libdir=lib --buildtype=release \
	--wrap-mode=nofallback -Dfontconfig=disabled -Dfreetype=enabled -Dpng=enabled -Dzlib=enabled -Dquartz=enabled \
	-Dxcb=disabled -Dxlib=disabled -Dglib=disabled -Dlzo=disabled -Dspectre=disabled -Ddwrite=disabled \
	-Dsymbol-lookup=disabled -Dtests=disabled
log ninja -C "$SRC/cairo-build" install

# Hash-checked sdists, the same files python/video-requirements.lock pinned before.
cat >"$WORK/sdists.txt" <<'EOF'
pycairo==1.29.2 --hash=sha256:3e69fff74fe64f5ba2dfa31f67c6bdf26413342574047437d2ac520d35e9a489
docopt==0.6.2 --hash=sha256:49b3a825280bd66b3aa83585ef59c4a8c82f2c8a522dbe754a8bc8d08c85c491
srt==3.5.3 --hash=sha256:4884315043a4f0740fd1f878ed6caa376ac06d70e135f306a6dc44632eed0cc0
EOF

echo "• wheels"
log "$PY" -m pip wheel --no-deps --no-binary :all: --no-build-isolation --require-hashes \
	-r "$WORK/sdists.txt" -w "$WORK/dist" --no-cache-dir --isolated
# Only this build's wheels and licenses: the ZONOS3 wheels stay.
rm -rf "$OUT"/pycairo-*.whl "$OUT"/docopt-*.whl "$OUT"/srt-*.whl "$OUT"/LICENSES/{cairo,pixman,freetype,libpng}
mkdir -p "$OUT"
# Bundles cairo and its libraries into the wheel (cairo/.dylibs).
log delocate-wheel -w "$OUT" --require-archs arm64 --require-target-macos-version 14.0 "$WORK/dist"/pycairo-*.whl
cp "$WORK/dist"/docopt-*.whl "$WORK/dist"/srt-*.whl "$OUT"/

echo "• check"
CHECK="$WORK/check"
mkdir -p "$CHECK"
(cd "$CHECK" && unzip -q "$OUT"/pycairo-*.whl)
ls "$OUT"/pycairo-1.29.2-cp312-cp312-macosx_14_0_arm64.whl >/dev/null || die "unexpected pycairo wheel tag: $(ls "$OUT")"
# Every library each binary loads (its own install name aside) is macOS's or inside the wheel.
while IFS= read -r -d '' bin; do
	id=$(otool -D "$bin" | sed -n 2p)
	bad=$(otool -L "$bin" | awk '/^\t/ {print $1}' | grep -v -x -F "${id:-//}" \
		| grep -v -E '^(/usr/lib/|/System/|@loader_path/|@rpath/)' || true)
	[[ -z "$bad" ]] || die "${bin#"$CHECK"/} links outside the wheel: $bad"
done < <(find "$CHECK" \( -name '*.so' -o -name '*.dylib' \) -print0)

mkdir -p "$OUT/LICENSES/cairo" "$OUT/LICENSES/pixman" "$OUT/LICENSES/freetype" "$OUT/LICENSES/libpng"
cp "$SRC/cairo-$CAIRO"/COPYING* "$OUT/LICENSES/cairo/"
cp "$SRC/pixman-$PIXMAN"/COPYING "$OUT/LICENSES/pixman/"
cp "$SRC/freetype-$FREETYPE"/LICENSE.TXT "$SRC/freetype-$FREETYPE"/docs/{FTL,GPLv2}.TXT "$OUT/LICENSES/freetype/"
cp "$SRC/libpng-$LIBPNG"/LICENSE "$OUT/LICENSES/libpng/"

ls -l "$OUT"

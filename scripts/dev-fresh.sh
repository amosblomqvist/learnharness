#!/usr/bin/env bash
#
# Runs a fresh instance with no keys and no data, to test first-run setup.
#
#   bash scripts/dev-fresh.sh            # http://localhost:3005
#   npm run dev:fresh                    # the same, via package.json
#   scripts/dev-fresh.sh --port 3006    # any port outside 3000-3004
#   scripts/dev-fresh.sh --keep         # don't wipe between runs
#
# Unsetting *_API_KEY in the shell is not enough: Next loads .env.local into
# the server env at boot. LH_IGNORE_ENV_KEYS=1 deletes the managed key vars
# after that load, which hides them from the whole app.
#
#   LH_DATA_DIR     → .fresh-data/ (wiped each launch unless --keep)
#   LH_AUTH_FILE    → .fresh-data/auth.json (never the repo-root auth.json,
#                     which may link to the real keys)
#   LH_IGNORE_ENV_KEYS=1
#
# Safe to rerun. The data dir is disposable; never copy it back.
#

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="3005"
DATA_DIR="$ROOT/.fresh-data"
KEEP=false

# Prints lines 2-20 of this file's header.
usage() {
	sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
	case "$1" in
	--port)
		[ $# -ge 2 ] || { echo "error: --port needs a value" >&2; exit 1; }
		PORT="$2"
		shift 2
		;;
	--port=*)
		PORT="${1#--port=}"
		shift
		;;
	--keep)
		KEEP=true
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "error: unknown flag: $1" >&2
		usage >&2
		exit 1
		;;
	esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]]; then
	echo "error: --port must be a number, got \"$PORT\"" >&2
	exit 1
fi
case "$PORT" in
3000 | 3001 | 3002 | 3003 | 3004)
	echo "error: port $PORT is a standing assignment (3000 master, 3001 UI, 3002 graph, 3003 teacher, 3004 platform)" >&2
	echo "       — the fresh instance runs on a dedicated port (default 3005)" >&2
	exit 1
	;;
esac

if [ "$KEEP" != "true" ]; then
	rm -rf "$DATA_DIR"
else
	:
fi
mkdir -p "$DATA_DIR"

export LH_DATA_DIR="$DATA_DIR"
export LH_AUTH_FILE="$DATA_DIR/auth.json"
export LH_IGNORE_ENV_KEYS=1
export PORT

echo "── fresh-user instance ─────────────────────────────────"
echo "  URL      : http://localhost:$PORT"
echo "  data dir : $DATA_DIR ($( [ "$KEEP" = "true" ] && echo 'kept across runs' || echo 'wiped next launch unless --keep' ))"
echo "  keys     : env keys hidden (LH_IGNORE_ENV_KEYS=1), auth.json empty"
echo "─────────────────────────────────────────────────────────"

cd "$ROOT"
exec npm run dev

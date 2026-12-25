#!/usr/bin/env bash
# Prepare this LearnHarness checkout and open the desktop app.
#
# Usage: bootstrap-linux.sh [restart] [--install-only] [--register] [--pause-on-error]
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(dirname "$scripts")"
launch_command=""
install_only=0
register=0
pause_on_error=0
leader=""

for argument in "$@"; do
	case "$argument" in
		restart) launch_command="restart" ;;
		--install-only) install_only=1 ;;
		--register) register=1 ;;
		--pause-on-error) pause_on_error=1 ;;
		*) echo "[launcher] Usage: learn [restart]" >&2; exit 1 ;;
	esac
done

fail() {
	echo "[launcher] $1" >&2
	exit 1
}

finish() {
	local status=$?
	if [ -n "$leader" ]; then
		remove_pidfile
	fi
	if [ "$status" -ne 0 ] && [ "$pause_on_error" -eq 1 ]; then
		echo
		echo "LearnHarness could not finish successfully. See the error above."
		printf "Press Enter to close."
		read -r _ || true
	fi
	exit "$status"
}
trap finish EXIT
trap 'if [ -n "$leader" ]; then kill -- "-$leader" 2>/dev/null || kill "$leader" 2>/dev/null || true; fi; exit 130' INT TERM

process_start() {
	awk '{print $22}' "/proc/$1/stat" 2>/dev/null || true
}

process_command() {
	tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || true
}

# Print the live session pid, or nothing when the pidfile is stale or names another program.
session_record() {
	local pid start command current
	[ -f "$pidfile" ] || return 1
	read -r pid start < "$pidfile" || return 1
	[[ "$pid" =~ ^[0-9]+$ && "$start" =~ ^[0-9]+$ ]] || return 1
	current="$(process_start "$pid")"
	[ -n "$current" ] && [ "$current" = "$start" ] || return 1
	command="$(process_command "$pid")"
	case "$command" in
		*bootstrap-linux.sh*) ;;
		*) return 1 ;;
	esac
	printf '%s\n' "$pid"
}

remove_pidfile() {
	local pid start
	[ -n "$leader" ] && [ -f "$pidfile" ] || return 0
	read -r pid start < "$pidfile" || return 0
	[ "$pid" = "$leader" ] || return 0
	rm -f -- "$pidfile"
}

stop_session() {
	local pid _
	pid="$(session_record)" || return 0
	echo "[launcher] Stopping the previous LearnHarness desktop."
	kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
	for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
		session_record >/dev/null || return 0
		sleep 0.2
	done
	pid="$(session_record)" || return 0
	kill -9 -- "-$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
}

port_busy() {
	node --input-type=module -e 'import net from "node:net";
const socket = net.connect(3000, "127.0.0.1");
const done = code => { socket.destroy(); process.exit(code); };
socket.once("connect", () => done(0));
socket.once("error", () => done(1));
setTimeout(() => done(1), 400);'
}

launch_session() {
	cd "$root"
	local server_pid=""
	cleanup() {
		if [ -n "$server_pid" ]; then
			kill -- "-$server_pid" 2>/dev/null || kill "$server_pid" 2>/dev/null || true
		fi
	}
	trap cleanup EXIT INT TERM
	npm run plugins:build-core
	npm run plugins:build-authoring
	if port_busy; then
		fail "Something is already serving http://127.0.0.1:3000. Stop it, then run learn again."
	fi
	setsid node "$root/node_modules/next/dist/bin/next" dev -H localhost &
	server_pid=$!
	local ready=0 attempt
	for attempt in $(seq 1 180); do
		if node --input-type=module -e 'const timer = setTimeout(() => process.exit(1), 1500); fetch("http://127.0.0.1:3000/").then(response => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1)).finally(() => clearTimeout(timer));'; then
			ready=1
			break
		fi
		kill -0 "$server_pid" 2>/dev/null || fail "The development server exited before it was ready."
		sleep 1
	done
	[ "$ready" -eq 1 ] || fail "The development server did not respond within 3 minutes."
	if ! kill -0 "$server_pid" 2>/dev/null; then
		fail "The development server exited before its window opened."
	fi
	env -u ELECTRON_RUN_AS_NODE node "$root/node_modules/electron/cli.js" "$root"
}

if [ "${LH_LAUNCH_SESSION:-}" = "1" ]; then
	launch_session
	exit
fi

if ! command -v node >/dev/null 2>&1; then
	fail "Node.js 26 is required. Install it, then run learn again."
fi
node_version="$(node --version)"
[[ "$node_version" =~ ^v26\. ]] || fail "Node.js 26.x is required; found $node_version."
command -v npm >/dev/null 2>&1 || fail "npm is required. It ships with Node.js 26."
[ -n "${HOME:-}" ] || fail "The HOME folder could not be found."
command -v flock >/dev/null 2>&1 || fail "flock is required."

cd "$root"
[ -f package.json ] && [ -f package-lock.json ] || fail "This checkout has no package-lock.json."

state_home="${XDG_CACHE_HOME:-$HOME/.cache}/learnharness-linux"
checkout_id="$(printf '%s' "$root" | sha256sum | awk '{print $1}')"
pidfile="$state_home/$checkout_id.pid"
lockfile="$state_home/$checkout_id.lock"
mkdir -p "$state_home"

if [ "$register" -eq 1 ]; then
	bash "$scripts/register-linux-launcher.sh" "$scripts/bootstrap-linux.sh"
fi

if [ "$launch_command" = "restart" ]; then
	stop_session
elif session_record >/dev/null && [ "$install_only" -eq 0 ]; then
	echo "[launcher] LearnHarness is already running for this checkout. Use learn restart to reopen it."
	exit 0
fi

exec 9>"$lockfile"
if ! flock -w 60 9; then
	fail "Another launcher is still preparing this checkout."
fi

if [ "$launch_command" = "restart" ]; then
	stop_session
elif session_record >/dev/null && [ "$install_only" -eq 0 ]; then
	echo "[launcher] LearnHarness is already running for this checkout. Use learn restart to reopen it."
	exit 0
fi

hash_files=(package.json package-lock.json)
if [ -d plugins ]; then
	while IFS= read -r plugin_file; do
		hash_files+=("$plugin_file")
	done < <(find plugins \( -name package.json -o -name package-lock.json \) | sort)
fi
lock_hash="$( { sha256sum "${hash_files[@]}"; node -p 'process.versions.modules'; } | sha256sum | awk '{print $1}')"
cache="node_modules/.cache/learnharness-linux"
stamp="$cache/lock.sha256"
need_ci=0
if [ ! -f node_modules/next/package.json ] || [ ! -f node_modules/electron/package.json ] || [ ! -f node_modules/typescript/package.json ]; then
	need_ci=1
elif [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$lock_hash" ]; then
	need_ci=1
fi

electron_version="$(node -e "const lock=require('./package-lock.json'); process.stdout.write(lock.packages['node_modules/electron'].version)")"
system_electron="/opt/learnharness-electron"
use_system=0
if [ -x "$system_electron/electron" ] && [ -f "$system_electron/version" ]; then
	system_version="$(tr -d '[:space:]' < "$system_electron/version")"
	system_version="${system_version#v}"
	if [ "$system_version" = "$electron_version" ]; then
		use_system=1
		export ELECTRON_OVERRIDE_DIST_PATH="$system_electron"
	else
		echo "[launcher] System Electron is $system_version, but this checkout requires $electron_version. The matching runtime will be downloaded."
	fi
fi

if [ "$need_ci" -eq 1 ]; then
	echo "[launcher] Installing dependencies..."
	npm ci --no-audit --no-fund
fi

need_plugins=0
if [ -d plugins ]; then
	for project in plugins/*; do
		[ -f "$project/package.json" ] || continue
		if [ ! -f "$project/node_modules/.package-lock.json" ]; then
			need_plugins=1
			break
		fi
	done
fi
if [ "$need_ci" -eq 1 ] || [ "$need_plugins" -eq 1 ]; then
	echo "[launcher] Setting up plugins..."
	npm run plugins:setup
fi

mkdir -p "$cache"
printf '%s\n' "$lock_hash" > "$stamp"

if [ "$install_only" -eq 1 ]; then
	exit 0
fi

if session_record >/dev/null; then
	echo "[launcher] LearnHarness is already running for this checkout. Use learn restart to reopen it."
	exit 0
fi
if port_busy; then
	fail "Something is already serving http://127.0.0.1:3000. Stop it, then run learn again."
fi

if [ "$use_system" -eq 1 ]; then
	echo "[launcher] Using the system Electron runtime at $system_electron/electron."
fi
export LH_DEV_URL="${LH_DEV_URL:-http://127.0.0.1:3000}"
echo "[launcher] Starting LearnHarness."

# The session leader's pid is what `learn restart` stops. Next is its own session and is stopped by the leader's exit trap.
LH_LAUNCH_SESSION=1 setsid "$scripts/bootstrap-linux.sh" &
leader=$!
start_token="$(process_start "$leader")"
[ -n "$start_token" ] || fail "The desktop session did not start."
printf '%s %s\n' "$leader" "$start_token" > "$pidfile"
# Release the prepare lock before waiting so `learn restart` and `--install-only` can proceed.
flock -u 9
wait "$leader"

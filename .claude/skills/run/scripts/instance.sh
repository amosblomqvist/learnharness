#!/usr/bin/env bash
# Isolated LearnHarness dev instance for agents.
#
#   instance.sh start [--port N] [--sample-modes]  # prints PORT, URL, SCRATCH once HTTP answers
#   instance.sh stop  SCRATCH                     # kills the server's process group, deletes SCRATCH
#
# start creates SCRATCH=$(mktemp -d) holding data/ (LH_DATA_DIR), auth.json ({},
# LH_AUTH_FILE), server.log, server.pid and shots/, then runs `npm run dev`.
# Env keys are hidden (LH_IGNORE_ENV_KEYS=1).
# --sample-modes seeds data/ with the four example study modes (enabled and
# trusted); it never copies a real user profile or auth file.
# The isolation env comes from scripts/isolated-env.mjs (single source).
# next-env.d.ts is restored on stop only if it still holds what Next wrote
# during our run (recorded once the server answers).

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
READY_TIMEOUT="${READY_TIMEOUT:-240}"
SAMPLE_MODES=(concurrency-lab multi-mode algo-visualizer quantum-sim)

# next dev -H localhost may bind only ::1, so probe both stacks.
port_busy() {
	(exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null
}

seed_sample_modes() {
	local data="$1" id
	mkdir -p "$data/plugins"
	for id in "${SAMPLE_MODES[@]}"; do cp -R "$ROOT/examples/plugins/$id" "$data/plugins/$id"; done
	cat > "$data/plugins-state.json" <<'EOF'
{
	"version": 1,
	"enabled": {
		"coding-questions": false,
		"drawing-pad": false,
		"flashcards": true,
		"rich-code-blocks": true,
		"concurrency-lab": true,
		"multi-mode": true,
		"algo-visualizer": true,
		"quantum-sim": true
	}
}
EOF
	# tsx, not plain node: plugin-host.ts uses syntax Node's type stripping rejects.
	DATA_DIR="$data" IDS="${SAMPLE_MODES[*]}" node --import tsx --input-type=module -e '
import fs from "node:fs";
import path from "node:path";
import { computeCommunityPluginRevision, recordTrustedCommunityPlugin, trustedPluginsPathFor } from "./src/server/plugin-host.ts";
const pluginsDir = path.join(process.env.DATA_DIR, "plugins");
const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
for (const id of process.env.IDS.split(" ")) {
	const revision = computeCommunityPluginRevision(path.join(pluginsDir, id), id, version);
	recordTrustedCommunityPlugin(trustedPluginsPathFor(pluginsDir), id, revision);
}
'
}

cmd_start() {
	local port="" sample_modes=false
	while [ $# -gt 0 ]; do
		case "$1" in
		--port) port="$2"; shift 2 ;;
		--sample-modes) sample_modes=true; shift ;;
		*) echo "error: unknown flag $1" >&2; exit 2 ;;
		esac
	done
	if [ -z "$port" ]; then
		port=3105
		while port_busy "$port"; do port=$((port + 1)); done
	elif port_busy "$port"; then
		echo "error: port $port is already in use" >&2; exit 1
	fi
	case "$port" in 3000 | 3001 | 3002 | 3003 | 3004) echo "error: ports 3000-3004 are reserved" >&2; exit 1 ;; esac

	local scratch
	scratch="$(mktemp -d "${TMPDIR:-/tmp}/lh-run.XXXXXX")"
	trap 'stop_scratch "$scratch"; exit 1' ERR INT TERM
	mkdir -p "$scratch/data" "$scratch/shots"
	echo '{}' > "$scratch/auth.json"
	chmod 600 "$scratch/auth.json"
	if [ -f "$ROOT/next-env.d.ts" ]; then
		cp "$ROOT/next-env.d.ts" "$scratch/next-env.d.ts.orig"
	fi
	cd "$ROOT"
	# Output is fixed `export KEY='quoted'` lines from our own script, safe to eval.
	eval "$(node "$ROOT/scripts/isolated-env.mjs" --data-dir "$scratch/data" --auth-file "$scratch/auth.json")"
	if $sample_modes; then seed_sample_modes "$scratch/data"; fi

	# setpgrp (portable setsid): own process group, so stop can kill npm -> next -> workers together.
	perl -e 'setpgrp(0, 0); exec @ARGV or die "exec: $!"' \
		npm run dev -- --port "$port" > "$scratch/server.log" 2>&1 < /dev/null &
	echo $! > "$scratch/server.pid"

	local url="http://localhost:$port" deadline=$((SECONDS + READY_TIMEOUT))
	until curl -fs -o /dev/null --max-time 60 "$url/"; do
		if ! kill -0 "$(cat "$scratch/server.pid")" 2>/dev/null; then
			echo "error: server exited; tail of $scratch/server.log:" >&2
			tail -30 "$scratch/server.log" >&2
			stop_scratch "$scratch"
			exit 1
		fi
		if [ "$SECONDS" -ge "$deadline" ]; then
			echo "error: not ready after ${READY_TIMEOUT}s; see $scratch/server.log" >&2
			stop_scratch "$scratch"
			exit 1
		fi
		sleep 2
	done
	if ! kill -0 "$(cat "$scratch/server.pid")" 2>/dev/null; then
		echo "error: our server exited but something else answers on $port; see $scratch/server.log" >&2
		stop_scratch "$scratch"
		exit 1
	fi
	if [ -f "$ROOT/next-env.d.ts" ]; then
		cp "$ROOT/next-env.d.ts" "$scratch/next-env.d.ts.ran"
	fi
	trap - ERR INT TERM
	echo "PORT=$port"
	echo "URL=$url"
	echo "SCRATCH=$scratch"
}

stop_scratch() {
	local scratch="$1"
	if [ -f "$scratch/server.pid" ]; then
		local pid
		pid="$(cat "$scratch/server.pid")"
		kill -TERM -- "-$pid" 2>/dev/null || true
		for _ in 1 2 3 4 5 6 7 8 9 10; do
			kill -0 -- "-$pid" 2>/dev/null || break
			sleep 1
		done
		kill -KILL -- "-$pid" 2>/dev/null || true
	fi
	# Restore only if the file still equals what Next wrote in our run (.ran); if
	# someone else changed it since, leave it. Without .ran (start failed early) fall back to "differs from orig".
	if [ -f "$scratch/next-env.d.ts.orig" ] && ! cmp -s "$scratch/next-env.d.ts.orig" "$ROOT/next-env.d.ts" 2>/dev/null; then
		if [ ! -f "$scratch/next-env.d.ts.ran" ] || cmp -s "$scratch/next-env.d.ts.ran" "$ROOT/next-env.d.ts" 2>/dev/null; then
			cp "$scratch/next-env.d.ts.orig" "$ROOT/next-env.d.ts"
		fi
	fi
	rm -rf "$scratch"
}

cmd_stop() {
	local scratch="${1:?usage: instance.sh stop SCRATCH}"
	# Resolve the path so "lh-run.x/../.." cannot pass the check, then require a direct child of the tmp dir.
	local resolved tmp
	resolved="$(cd -- "$scratch" 2>/dev/null && pwd -P)" || { echo "error: no such scratch dir $scratch" >&2; exit 2; }
	tmp="$(cd -- "${TMPDIR:-/tmp}" && pwd -P)"
	case "$(basename -- "$resolved")" in lh-run.*) ;; *) echo "error: refusing to touch $scratch" >&2; exit 2 ;; esac
	if [ "$(dirname -- "$resolved")" != "$tmp" ]; then
		echo "error: refusing to touch $scratch" >&2
		exit 2
	fi
	scratch="$resolved"
	stop_scratch "$scratch"
	echo "stopped; removed $scratch"
}

case "${1:-}" in
start) shift; cmd_start "$@" ;;
stop) shift; cmd_stop "$@" ;;
*) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac

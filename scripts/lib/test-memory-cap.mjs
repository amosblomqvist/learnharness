import { spawnSync } from "node:child_process";

export const DEFAULT_CONCURRENCY = 2;
export const MIN_MEMORY_BYTES = 256 * 1024 ** 2;
const BASE_DEFAULT_GB = 8;
const GB_PER_WORKER = 3;
const UNIT_BYTES = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/** Default cap grows with the worker count: max(8G, concurrency * 3G). */
export function defaultMemoryMax(concurrency = DEFAULT_CONCURRENCY) {
	const n = Number(concurrency);
	const workers = Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_CONCURRENCY;
	return `${Math.max(BASE_DEFAULT_GB, workers * GB_PER_WORKER)}G`;
}

function isValidCap(value) {
	const pct = /^(\d{1,3})%$/.exec(value);
	if (pct) return Number(pct[1]) >= 1 && Number(pct[1]) <= 100;
	const m = /^(\d+(?:\.\d+)?)([KMGT]?)$/i.exec(value);
	if (!m) return false;
	return Number(m[1]) * UNIT_BYTES[m[2].toUpperCase()] >= MIN_MEMORY_BYTES;
}

/** Resolves TEST_MEMORY_MAX: `cap` is the string to apply (null = disabled), `invalid` flags a rejected value. */
export function parseMemoryMax(raw, concurrency = DEFAULT_CONCURRENCY) {
	const value = (raw ?? "").trim();
	const fallback = defaultMemoryMax(concurrency);
	if (value === "") return { cap: fallback, invalid: false };
	if (value === "0" || value.toLowerCase() === "off") return { cap: null, invalid: false };
	if (isValidCap(value)) return { cap: value, invalid: false };
	return { cap: fallback, invalid: true };
}

/** Worker count from `--test-concurrency=N` / `--test-concurrency N`, else TEST_CONCURRENCY, else the default. */
export function resolveConcurrency(args, envValue) {
	for (let i = 0; i < args.length; i++) {
		const m = /^--test-concurrency(?:=(.*))?$/.exec(args[i]);
		if (!m) continue;
		const n = Number(m[1] ?? args[i + 1]);
		if (Number.isFinite(n) && n >= 1) return Math.floor(n);
	}
	const n = Number(envValue);
	return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_CONCURRENCY;
}

/** Removes every user `--test-concurrency` form (`=N`, `N`, or bare) and returns the effective count to forward instead. */
export function normalizeConcurrency(args, envValue) {
	const rest = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--test-concurrency") {
			if (i + 1 < args.length && !args[i + 1].startsWith("-")) i++;
			continue;
		}
		if (arg.startsWith("--test-concurrency=")) continue;
		rest.push(arg);
	}
	return { concurrency: resolveConcurrency(args, envValue), args: rest };
}

export function scopeArgs(cap, unit) {
	return [
		"--user", "--scope", "--quiet",
		...(unit ? [`--unit=${unit}`] : ["--collect"]),
		"-p", `MemoryMax=${cap}`, "-p", "MemorySwapMax=0", "-p", "OOMPolicy=kill", "-p", "TimeoutStopSec=5",
		"--",
	];
}

/** Wraps a command in a transient systemd user scope with a hard memory cap. */
export function wrapCommand(cap, command, args, unit) {
	return { command: "systemd-run", args: [...scopeArgs(cap, unit), command, ...args] };
}

/** Actually tries to start a scope; robust against missing user manager or nested sandboxes. */
export function probeScope(cap, platform = process.platform) {
	if (platform !== "linux") return false;
	const r = spawnSync("systemd-run", [...scopeArgs(cap), "true"], { stdio: "ignore", timeout: 5000 });
	return r.status === 0;
}

function systemctl(args) {
	return spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", timeout: 5000 });
}

/** Reads the scope's final Result, then drops the failed unit. Returns null when unknown. */
export function takeScopeResult(unit) {
	let result = null;
	for (let i = 0; i < 20; i++) {
		const out = systemctl(["show", `${unit}.scope`, "-p", "Result", "-p", "ActiveState"]).stdout ?? "";
		const state = /^ActiveState=(.*)$/m.exec(out)?.[1];
		result = /^Result=(.*)$/m.exec(out)?.[1] ?? null;
		if (state === "failed" || state === "inactive" || (result && result !== "success")) break;
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
	}
	systemctl(["reset-failed", `${unit}.scope`]);
	return result;
}

/** Stops the scope (SIGTERM, then SIGKILL after TimeoutStopSec) so no worker outlives the runner. */
export function stopScope(unit) {
	return systemctl(["stop", `${unit}.scope`]).status === 0;
}

export function oomMessage(cap, concurrency = DEFAULT_CONCURRENCY) {
	return `run-tests: killed by the ${cap} memory cap (TEST_MEMORY_MAX) with ${concurrency} test worker(s). A test exceeded it; a failing assert on a huge object or an unbounded loop is the usual cause. Lower --test-concurrency / TEST_CONCURRENCY, raise it with TEST_MEMORY_MAX=12G, or disable with TEST_MEMORY_MAX=off.`;
}

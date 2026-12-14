/**
 * bench-startup.mjs — startup timings for the packaged Electron app.
 * Builds nothing. Options, columns and method: docs/perf/benchmark.md.
 */
import { spawn, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const TIMEOUT_MS = 60_000;
const POLL_MS = 100;
const TAIL_LINES = 20;
const API_PATHS = ["/api/graph", "/api/graph/costs", "/api/chats"];
const COLS = ["serverSpawn", "serverUp", "navStart", "htmlEnd", "dcl", "load", "dataShown", "rendered", "rssMB"];
const USAGE = "usage: bench-startup.mjs [--runs N] [--mode cold|repeat|both] [--app path] [--out file]";

/** Live app processes and profile dirs, so an interrupt can clean up synchronously. */
const liveChildren = new Set();
const liveDirs = new Set();

/** A launch-level failure (timeout, early exit, log format change): never retried. */
class BenchError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => {
	const s = a.filter((x) => x != null).sort((x, y) => x - y);
	if (!s.length) return null;
	const h = s.length >> 1;
	return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

const killGroup = (pid, sig) => {
	try {
		process.kill(-pid, sig);
	} catch {
		/* already gone */
	}
};
const groupAlive = (pid) => {
	try {
		process.kill(-pid, 0);
		return true;
	} catch {
		return false;
	}
};
const rmDir = (dir) => {
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	} catch (e) {
		console.error(`[bench] could not remove ${dir}: ${e.message}`);
	}
	liveDirs.delete(dir);
};
const mkProfile = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bench-"));
	liveDirs.add(dir);
	return dir;
};

for (const [sig, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
]) {
	process.on(sig, () => {
		for (const pid of liveChildren) killGroup(pid, "SIGKILL");
		for (const dir of liveDirs) rmDir(dir);
		process.exit(code);
	});
}

/** pid plus every descendant, from one `ps` snapshot. Returns summed RSS in MB. */
function treeRssMB(rootPid) {
	const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" })
		.trim()
		.split("\n")
		.map((l) => l.trim().split(/\s+/).map(Number));
	const keep = new Set([rootPid]);
	for (let grew = true; grew;) {
		grew = false;
		for (const [pid, ppid] of rows) if (keep.has(ppid) && !keep.has(pid)) (keep.add(pid), (grew = true));
	}
	return rows.filter(([pid]) => keep.has(pid)).reduce((n, [, , kb]) => n + kb, 0) / 1024;
}

async function shutdown(pid) {
	killGroup(pid, "SIGKILL");
	for (let i = 0; i < 100; i++) {
		if (!groupAlive(pid)) return;
		await sleep(50);
	}
	throw new Error(`process group ${pid} still alive 5 s after SIGKILL`);
}

/** Spawn the app and measure one startup. Always kills the app before returning or throwing. */
async function launch(app, profile) {
	const env = { ...process.env };
	delete env.LH_DEV_URL; // would switch the app to dev mode
	const args = [`--user-data-dir=${profile}`, "--remote-debugging-port=0"];
	const t0 = Date.now();
	const deadline = t0 + TIMEOUT_MS;
	// detached: own process group, so one kill reaches Chromium helpers and the server child.
	const child = spawn(app, args, { detached: true, stdio: ["ignore", "pipe", "pipe"], env });
	liveChildren.add(child.pid);

	const tail = [];
	const lines = { serverSpawn: null, serverUp: null };
	let url = null;
	const exited = new Promise((resolve) => {
		child.once("exit", (code, signal) => resolve(`app exited early (code=${code} signal=${signal})`));
		child.once("error", (e) => resolve(`app failed to spawn: ${e.message}`));
	});
	const onLine = (line) => {
		const now = Date.now();
		tail.push(line);
		if (tail.length > TAIL_LINES) tail.shift();
		if (line.includes("starting server:") && lines.serverSpawn == null) lines.serverSpawn = now - t0;
		const m = line.match(/server up: (http:\/\/\S+)/);
		if (m && lines.serverUp == null) {
			lines.serverUp = now - t0;
			url = m[1];
		}
	};
	for (const stream of [child.stdout, child.stderr]) {
		let buf = "";
		stream.on("data", (chunk) => {
			buf += chunk.toString();
			let nl;
			while ((nl = buf.indexOf("\n")) !== -1) {
				onLine(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
			}
		});
	}

	/** Race a promise against early exit and the launch deadline. */
	const race = async (promise, what) => {
		let timer;
		const timeout = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new BenchError(`timeout waiting for ${what}`)), Math.max(0, deadline - Date.now()));
		});
		const early = exited.then((msg) => {
			throw new BenchError(`${msg} while waiting for ${what}`);
		});
		try {
			return await Promise.race([promise, timeout, early]);
		} finally {
			clearTimeout(timer);
		}
	};
	/** Poll fn until it returns a truthy value. Transient errors (e.g. destroyed context) are retried. */
	const until = async (fn, what) => {
		let lastErr = null;
		for (;;) {
			try {
				const v = await race(Promise.resolve().then(fn), what);
				if (v) return v;
			} catch (e) {
				if (e instanceof BenchError) {
					if (lastErr && /^timeout/.test(e.message)) e.message += ` (last error: ${lastErr.message})`;
					throw e;
				}
				lastErr = e;
			}
			await race(sleep(POLL_MS), what);
		}
	};

	let result;
	let failure = null;
	try {
		await until(() => url, "server up log line");
		if (lines.serverSpawn == null) throw new BenchError('saw "server up:" without "starting server:" (log format changed?)');
		const origin = new URL(url).origin;
		const portFile = path.join(profile, "DevToolsActivePort");
		const debugPort = await until(() => {
			const first = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
			return /^\d+$/.test(first) ? first : null;
		}, "DevToolsActivePort");
		const browser = await until(
			() => puppeteer.connect({ browserURL: `http://127.0.0.1:${debugPort}`, defaultViewport: null }),
			"puppeteer connect",
		);
		try {
			const page = await until(async () => (await browser.pages()).find((p) => p.url().startsWith(origin)), "page handle");
			const t = await until(
				() =>
					page.evaluate((paths) => {
						performance.setResourceTimingBufferSize(1000);
						const nav = performance.getEntriesByType("navigation")[0];
						if (!nav || !nav.loadEventEnd) return null;
						const res = performance.getEntriesByType("resource");
						const api = paths.map((p) => res.filter((e) => new URL(e.name).pathname === p).map((e) => e.responseEnd));
						if (api.some((a) => !a.length)) return null;
						const mark = performance.getEntriesByName("lh:home-data")[0];
						if (!mark) return null;
						return {
							origin: performance.timeOrigin,
							htmlEnd: nav.responseEnd,
							dcl: nav.domContentLoadedEventEnd,
							load: nav.loadEventEnd,
							dataShown: Math.max(...api.map((a) => Math.min(...a))),
							rendered: mark.startTime,
						};
					}, API_PATHS),
				"load, the three home API requests and the lh:home-data mark",
			);
			const rssMB = treeRssMB(child.pid);
			const rel = (ms) => +(t.origin + ms - t0).toFixed(1);
			result = {
				serverSpawn: lines.serverSpawn,
				serverUp: lines.serverUp,
				navStart: rel(0),
				htmlEnd: rel(t.htmlEnd),
				dcl: rel(t.dcl),
				load: rel(t.load),
				dataShown: rel(t.dataShown),
				rendered: rel(t.rendered),
				rssMB: +rssMB.toFixed(0),
			};
		} finally {
			try {
				await browser.disconnect();
			} catch {
				/* connection already gone */
			}
		}
	} catch (e) {
		failure = new Error(`${e.message}\n--- last ${tail.length} output lines ---\n${tail.join("\n")}`);
	}
	try {
		await shutdown(child.pid);
		liveChildren.delete(child.pid);
	} catch (e) {
		failure ??= e; // never mask the original error
		console.error(`[bench] shutdown: ${e.message}`);
	}
	if (failure) throw failure;
	return result;
}

async function main() {
	let values;
	try {
		({ values } = parseArgs({
			options: {
				runs: { type: "string", default: "5" },
				mode: { type: "string", default: "both" },
				app: { type: "string", default: path.join(ROOT, "dist", "linux-unpacked", "learnharness") },
				out: { type: "string", default: path.join(ROOT, "dist", "bench-startup.json") },
			},
			strict: true,
			allowPositionals: false,
		}));
	} catch (e) {
		console.error(`${e.message}\n${USAGE}`);
		process.exit(1);
	}
	const runs = Number(values.runs);
	const mode = values.mode;
	const app = path.resolve(values.app);
	const out = path.resolve(values.out);
	if (!Number.isInteger(runs) || runs < 1 || !["cold", "repeat", "both"].includes(mode)) {
		console.error(USAGE);
		process.exit(1);
	}
	if (!fs.existsSync(app)) {
		console.error(
			`[bench] app not found: ${app}\nBuild it first: npm run build && node scripts/build-server.mjs && npx electron-builder --linux --dir`,
		);
		process.exit(1);
	}

	// With "both", cold and repeat launches alternate so drift (thermals, file cache) hits both alike.
	const plan = [];
	for (let i = 1; i <= runs; i++) for (const m of mode === "both" ? ["cold", "repeat"] : [mode]) plan.push([m, i]);
	const results = {};
	for (const [m] of plan) results[m] = [];
	let shared = null;
	let failed = 0;
	try {
		for (const [m, i] of plan) {
			let profile;
			if (m === "repeat") profile = shared ??= mkProfile();
			else profile = mkProfile();
			try {
				const r = await launch(app, profile);
				results[m].push({ run: i, ...r });
				console.error(`[bench] ${m} ${i}/${runs} dataShown=${r.dataShown}ms`);
			} catch (e) {
				failed++;
				results[m].push({ run: i, error: e.message });
				console.error(`[bench] ${m} ${i}/${runs} FAILED: ${e.message}`);
			} finally {
				if (m === "cold") rmDir(profile);
			}
		}
	} finally {
		if (shared) rmDir(shared);
	}

	const summary = {};
	const fmt = (v) => (v == null ? "-" : String(Math.round(v))).padStart(12);
	console.log(`\nms from spawn (rssMB = main + children, MB). app: ${app}`);
	for (const [m, rows] of Object.entries(results)) {
		const ok = rows.filter((r) => !r.error);
		summary[m] = Object.fromEntries(COLS.map((c) => [c, median(ok.map((r) => r[c]))]));
		console.log(`\n${m}` + (m === "repeat" ? " (one profile, per launch)" : ""));
		console.log(["run".padStart(8), ...COLS.map((c) => c.padStart(12))].join(""));
		for (const r of rows) {
			if (r.error) console.log(`${String(r.run).padStart(8)}  FAILED: ${r.error.split("\n")[0]}`);
			else console.log([String(r.run).padStart(8), ...COLS.map((c) => fmt(r[c]))].join(""));
		}
		console.log(["median".padStart(8), ...COLS.map((c) => fmt(summary[m][c]))].join(""));
	}

	fs.mkdirSync(path.dirname(out), { recursive: true });
	fs.writeFileSync(
		out,
		JSON.stringify(
			{
				date: new Date().toISOString(),
				app,
				runs,
				failed,
				machine: { platform: process.platform, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, node: process.version },
				summary,
				results,
			},
			null,
			2,
		),
	);
	console.log(`\nfull results: ${out}`);
	if (failed) {
		console.error(`[bench] ${failed} launch(es) failed`);
		process.exitCode = 1;
	}
}

await main();

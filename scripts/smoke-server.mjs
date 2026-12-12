/**
 * smoke-server.mjs — boot the packaged standalone server and prove it serves.
 *
 * The payload gate that pays for itself (2026-10-08): `next build` success
 * and a completed electron-builder run say NOTHING about whether the
 * packaged server actually starts. On its first day this smoke caught two
 * real defects nothing else saw: (1) a trace-exclude regression that
 * stripped the pi engine packages to bare package.jsons — the server
 * answered 500 on every route with ERR_MODULE_NOT_FOUND; (2) before that,
 * the dev auth.json (BYOK keys) shipping inside the bundle. It runs
 * between build-server.mjs and electron-builder so a broken payload fails
 * in seconds, not after a full packaging pass.
 *
 * What it does: spawns .next/standalone/server.js exactly the way the
 * Electron shell does (electron/main.cjs) — with --electron it uses
 * Electron's bundled Node via ELECTRON_RUN_AS_NODE, otherwise host Node —
 * 127.0.0.1 on a kernel-assigned
 * free port, NODE_ENV=production, a THROWAWAY LH_DATA_DIR and an EMPTY
 * LH_AUTH_FILE under os.tmpdir() (no real keys or data ever touch it) —
 * polls GET / until 200, then probes the GET-only API surface (graph /
 * models / settings — no side effects). Any non-200, an early server
 * exit, or a 30s boot timeout fails the gate and prints the server's own
 * log tail for diagnosis. The child is ALWAYS killed before exit — a
 * leaked server holds its port against the next run (learned the hard
 * way, same day).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { probeEnv, verifyDemoRuntime } from "./smoke-demo-runtime.mjs";
import { verifyProviderRuntime } from "./smoke-provider-runtime.mjs";
import { createPluginSmokeFixture, verifyPluginServer } from "./smoke-plugin-runtime.mjs";
import { verifyCorePlugins } from "./smoke-core-plugins.mjs";
import { verifyCompressionRuntime } from "./smoke-compression-runtime.mjs";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCE_STANDALONE = path.join(ROOT, ".next", "standalone");
const ISOLATED_MODE = process.argv.includes("--isolated");
const BROWSER_MODE = process.argv.includes("--browser");
let isolatedRoot;
const ELECTRON_MODE = process.argv.includes("--electron");
const RUNTIME = ELECTRON_MODE ? createRequire(import.meta.url)("electron") : process.execPath;

const POLL_MS = 500;
const BOOT_TIMEOUT_MS = 45_000;
/** GET-only probes — the routes that exercised today's failure class. */
const PROBES = ["/api/graph", "/api/models", "/api/settings", "/api/plugins"];

if (!fs.existsSync(path.join(SOURCE_STANDALONE, "server.js"))) {
	console.error("[smoke-server] .next/standalone/server.js missing — run next build first.");
	process.exit(1);
}

/** A free TCP port (listen(0) → the kernel assigns one) — mirrors main.cjs. */
function freePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

/** Fetch full HTTP response text + headers for CSP and HTML assertions. */
function fetchText(url, timeoutMs = 10_000) {
	return new Promise((resolve, reject) => {
		const req = http.get(url, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk) => { body += chunk; });
			res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
		});
		req.on("error", reject);
		req.setTimeout(timeoutMs, () => {
			req.destroy(new Error(`timeout fetching ${url}`));
		});
	});
}

async function main() {
	// Optional source-free proof: run a copy outside the checkout, so missing
	// dependencies cannot resolve upward into development node_modules.
	if (ISOLATED_MODE) {
		isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-isolated-server-"));
		// Preserve Next's relative external-package links. cpSync otherwise
		// rewrites them to absolute links back into the original checkout.
		fs.cpSync(SOURCE_STANDALONE, path.join(isolatedRoot, "standalone"), { recursive: true, verbatimSymlinks: true });
	}
	const standalone = isolatedRoot ? path.join(isolatedRoot, "standalone") : SOURCE_STANDALONE;
	const server = path.join(standalone, "server.js");
	// HTTP boot alone never imports the dynamically loaded demo/PDF engines.
	// Fail before packaging if their standalone dependency graphs are incomplete.
	verifyDemoRuntime(standalone, RUNTIME, false, { pdf: true });
	// /api/models only reads catalogs; initialize the real lazy SDK offline too.
	verifyProviderRuntime(standalone, RUNTIME);
	// A plain GET without Accept-Encoding never exercises gzip backpressure.
	verifyCompressionRuntime(standalone, RUNTIME);
	const port = await freePort();
	const url = `http://127.0.0.1:${port}`;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-"));
	const dataDir = path.join(home, "data");
	const authFile = path.join(home, "auth.json");
	fs.writeFileSync(authFile, "{}\n", "utf-8");
	createPluginSmokeFixture(home);
	const imports = [];
	if (ISOLATED_MODE) {
		// Reject absolute import escapes as well as incidental upward resolution.
		const guard = path.join(home, "payload-import-guard.mjs");
		fs.writeFileSync(guard, `import {registerHooks} from 'node:module'; import {realpathSync} from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
const roots = ${JSON.stringify([standalone, path.join(home, "data", "plugins")])}.map(p=>realpathSync(p));
registerHooks({resolve(specifier,context,next){ const result=next(specifier,context); if(result.url.startsWith('file:')) { const file=realpathSync(fileURLToPath(result.url)); if(!roots.some(root=>file===root || file.startsWith(root+path.sep))) throw new Error('Import escaped standalone/plugin payload: '+file); } return result; }});`);
		imports.push("--import", guard);
	}

	const tail = []; // rolling log tail for failure diagnosis
	let tailBytes = 0;
	const keep = (buf) => {
		for (const line of buf.toString().split("\n")) {
			tail.push(line);
			tailBytes += line.length + 1;
		}
		while (tailBytes > 16_000 && tail.length > 2) {
			tailBytes -= tail[0].length + 1;
			tail.shift();
		}
	};
	const dumpTail = () => {
		console.error("--- server log tail " + "-".repeat(20));
		for (const line of tail.slice(-40)) if (line.trim()) console.error(`    ${line}`);
	};

	console.log(`[smoke-server] runtime: ${ELECTRON_MODE ? "Electron bundled Node" : "host Node"}`);
	const child = spawn(RUNTIME, [...imports, server], {
		cwd: standalone,
		env: {
			...probeEnv(process.env, home),
			...(ELECTRON_MODE ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
			NODE_ENV: "production",
			PORT: String(port),
			HOSTNAME: "127.0.0.1",
			LH_DATA_DIR: dataDir,
			LH_AUTH_FILE: authFile,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let exited = false;
	child.stdout.on("data", keep);
	child.stderr.on("data", keep);
	child.on("exit", () => {
		exited = true;
	});

	const kill = () =>
		new Promise((resolve) => {
			if (exited) return resolve();
			const done = () => resolve();
			child.once("exit", done);
			child.kill("SIGTERM");
			setTimeout(() => {
				if (!exited) {
					try {
						child.kill("SIGKILL");
					} catch {
						/* already gone */
					}
				}
				done();
			}, 3000);
		});

	let failed = null;
	try {
		// 1) Boot & enforcing CSP: GET / must carry enforcing CSP and attach the nonce to every <script>.
		let boot = { status: 0, headers: {}, body: "" };
		let lastBootError = "";
		const deadline = Date.now() + BOOT_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (exited) throw new Error(`server exited before answering on ${url}`);
			try {
				boot = await fetchText(url, 15_000);
				if (boot.status === 200) break;
				lastBootError = `HTTP ${boot.status}`;
			} catch (err) {
				lastBootError = err instanceof Error ? err.message : String(err);
			}
			await new Promise((r) => setTimeout(r, POLL_MS));
		}
		if (boot.status !== 200) throw new Error(`server never answered 200 on ${url} (last status: ${boot.status}${lastBootError ? `, ${lastBootError}` : ""})`);
		const csp = boot.headers["content-security-policy"];
		assert.ok(typeof csp === "string" && csp.length > 0, "GET / must send enforcing Content-Security-Policy");
		assert.equal(boot.headers["content-security-policy-report-only"], undefined, "GET / must not send Report-Only CSP");
		const nonceMatch = csp.match(/script-src[^;]*'nonce-([^']+)'/);
		assert.ok(nonceMatch, `expected script-src nonce in CSP header: ${csp}`);
		const nonce = nonceMatch[1];
		const scriptTags = [...boot.body.matchAll(/<script\b([^>]*)>/gi)];
		assert.ok(scriptTags.length > 0, "GET / must render at least one <script> tag");
		for (const [, attrs] of scriptTags) {
			assert.ok(
				attrs.includes(`nonce="${nonce}"`) || attrs.includes(`nonce='${nonce}'`),
				`every rendered <script> must carry request nonce ${nonce}: <script${attrs}>`,
			);
		}
		console.log(`[smoke-server] boot ok: GET / → 200 with enforcing CSP (${scriptTags.length} nonced scripts, ${url})`);

		// 1b) Standalone /demos/[chatId]/[messageId] document route: sandbox CSP + bridge, no app nonce.
		const chatsDir = path.join(dataDir, "chats");
		fs.mkdirSync(chatsDir, { recursive: true });
		const demoChatId = "chat_smoke_demo";
		const demoMsgId = "steer_job_smoke_demo";
		const now = new Date().toISOString();
		fs.writeFileSync(path.join(chatsDir, `${demoChatId}.json`), JSON.stringify({
			version: 2,
			id: demoChatId,
			title: "Smoke demo",
			createdAt: now,
			updatedAt: now,
			messages: [{
				id: demoMsgId,
				role: "custom",
				customType: "subagent-steer",
				content: "Demo ready",
				display: true,
				details: {
					jobId: "job_smoke_demo",
					kind: "demo",
					toolCallId: "tc_smoke_demo",
					result: { title: "Smoke demo", html: "<!doctype html><html><body><p>smoke-demo-ok</p></body></html>", tested: true },
				},
				timestamp: Date.now(),
			}],
		}), "utf-8");
		const demoRes = await fetchText(`${url}/demos/${demoChatId}/${demoMsgId}`);
		assert.equal(demoRes.status, 200, "GET /demos/<chatId>/<messageId> must return 200");
		const demoCsp = demoRes.headers["content-security-policy"] ?? "";
		assert.match(demoCsp, /sandbox allow-scripts/);
		assert.match(demoCsp, /connect-src 'none'/);
		assert.match(demoCsp, /frame-ancestors 'self'/);
		assert.match(demoCsp, /https:\/\/cdn\.jsdelivr\.net/);
		assert.equal(demoRes.headers["content-security-policy-report-only"], undefined);
		assert.match(demoRes.headers["cache-control"] ?? "", /no-store/);
		assert.match(demoRes.body, /smoke-demo-ok/);
		assert.match(demoRes.body, /demo-resize/);
		const missingDemo = await fetchText(`${url}/demos/missing_chat/nope`);
		assert.equal(missingDemo.status, 404, "unknown demo route must return 404");
		console.log(`[smoke-server] GET /demos/${demoChatId}/${demoMsgId} → 200 (sandbox CSP + bridge ok)`);

		// 2) API surface: every probe must be 200.
		for (const route of PROBES) {
			const res = await fetchText(url + route);
			if (res.status !== 200) throw new Error(`GET ${route} → ${res.status} (expected 200)`);
			console.log(`[smoke-server] GET ${route} → 200`);
		}
		await verifyCorePlugins({ root: ROOT, standalone, dataDirectory: dataDir, url });
		await verifyPluginServer(url, home);
		if (BROWSER_MODE) {
			const { verifyPluginBrowser } = await import("./smoke-plugin-browser.mjs");
			const evidenceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-browser-evidence-"));
			console.log("[smoke-server] browser evidence:", evidenceDirectory);
			await verifyPluginBrowser(url, { scratchDirectory: evidenceDirectory });
		}
	} catch (err) {
		failed = err;
	} finally {
		await kill();
		try {
			fs.rmSync(home, { recursive: true, force: true });
		} catch {
			/* best effort — it's under os.tmpdir() */
		}
	}

	if (failed) {
		console.error(`[smoke-server] FAIL: ${failed.message}`);
		dumpTail();
		throw failed;
	}
	console.log(`[smoke-server] smoke passed — the packaged server boots and serves${ISOLATED_MODE ? " outside the source checkout" : ""}${BROWSER_MODE ? ", including live plugin UI" : ""}.`);
}

main().catch((err) => {
	console.error(`[smoke-server] FAIL: ${err.message}`);
	process.exitCode = 1;
}).finally(() => {
	if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
});

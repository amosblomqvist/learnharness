import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { findChrome, isolatedEnv } from "../../scripts/isolated-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const READY_TIMEOUT_MS = 240_000;

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const address = srv.address();
			const port = typeof address === "object" && address ? address.port : 0;
			srv.close(() => resolve(port));
		});
	});
}

export type E2EContext = {
	baseUrl: string;
	dataDir: string;
	chromePath: string;
	browser: Browser;
	stop: () => Promise<void>;
};

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		/* already gone */
	}
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
		const timer = setTimeout(() => resolve(false), timeoutMs);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}

const WARM_UP_ROUTES = ["/chat/new", "/activities"];
const WARM_UP_TIMEOUT_MS = 180_000;

// `next dev` compiles client chunks and API routes on first request; load each route once so tests run warm.
// networkidle2, not networkidle0: the app keeps the /api/events SSE stream open.
async function warmUp(browser: Browser, baseUrl: string): Promise<void> {
	for (const route of WARM_UP_ROUTES) {
		const page = await browser.newPage();
		try {
			await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle2", timeout: WARM_UP_TIMEOUT_MS });
		} finally {
			await page.close().catch(() => undefined);
		}
	}
}

export async function startContext(): Promise<E2EContext> {
	const chromePath = findChrome();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e2e-"));
	const dataDir = path.join(tmp, "data");
	const authFile = path.join(tmp, "auth.json");
	fs.mkdirSync(dataDir);
	fs.writeFileSync(authFile, "{}");

	const nextEnvPath = path.join(ROOT, "next-env.d.ts");
	const nextEnvSnapshot = fs.existsSync(nextEnvPath) ? fs.readFileSync(nextEnvPath, "utf8") : null;
	// Content Next wrote during our run; restore only if nobody changed it since (concurrent sessions).
	let nextEnvWritten: string | null = null;
	const restoreNextEnv = () => {
		if (nextEnvSnapshot === null) return;
		try {
			const current = fs.readFileSync(nextEnvPath, "utf8");
			if (current === nextEnvSnapshot) return;
			if (nextEnvWritten === null || current === nextEnvWritten) {
				fs.writeFileSync(nextEnvPath, nextEnvSnapshot, "utf8");
			}
		} catch {
			/* ignore if unreadable */
		}
	};

	const port = await freePort();
	const baseUrl = `http://localhost:${port}`;
	let log = "";
	const child: ChildProcess = spawn("npm", ["run", "dev", "--", "--port", String(port)], {
		cwd: ROOT,
		env: isolatedEnv({ dataDir, authFile }),
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const collect = (chunk: Buffer) => {
		log = (log + chunk.toString()).slice(-8000);
	};
	child.stdout?.on("data", collect);
	child.stderr?.on("data", collect);

	let browser: Browser | undefined;
	let stopped = false;

	const cleanupSync = () => {
		if (stopped) return;
		stopped = true;
		const browserPid = browser?.process()?.pid;
		if (browserPid) {
			try {
				process.kill(browserPid, "SIGKILL");
			} catch {
				/* already gone */
			}
		}
		killTree(child, "SIGKILL");
		fs.rmSync(tmp, { recursive: true, force: true });
		restoreNextEnv();
	};

	const onExit = () => cleanupSync();
	const onSigint = () => {
		cleanupSync();
		process.exit(130);
	};
	const onSigterm = () => {
		cleanupSync();
		process.exit(143);
	};
	process.once("exit", onExit);
	process.once("SIGINT", onSigint);
	process.once("SIGTERM", onSigterm);

	const stop = async () => {
		if (stopped) return;
		stopped = true;
		process.off("exit", onExit);
		process.off("SIGINT", onSigint);
		process.off("SIGTERM", onSigterm);
		await browser?.close().catch(() => undefined);
		killTree(child, "SIGTERM");
		if (!(await waitForExit(child, 5000))) killTree(child, "SIGKILL");
		fs.rmSync(tmp, { recursive: true, force: true });
		restoreNextEnv();
	};

	try {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		for (;;) {
			if (child.exitCode !== null) {
				throw new Error(`dev server exited early (code ${child.exitCode}). Log tail:\n${log}`);
			}
			if (Date.now() > deadline) {
				throw new Error(`dev server not ready after ${READY_TIMEOUT_MS}ms. Log tail:\n${log}`);
			}
			try {
				const res = await fetch(`${baseUrl}/chat/new`);
				if (res.ok) break;
			} catch {
				/* not listening yet */
			}
			await new Promise((r) => setTimeout(r, 500));
		}
		browser = await puppeteer.launch({
			executablePath: chromePath,
			headless: true,
			args: ["--no-sandbox", "--disable-gpu"],
		});
		await warmUp(browser, baseUrl);
		try {
			nextEnvWritten = fs.readFileSync(nextEnvPath, "utf8");
		} catch {
			/* no next-env.d.ts */
		}
	} catch (error) {
		await stop();
		throw error;
	}
	return { baseUrl, dataDir, chromePath, browser, stop };
}

/**
 * Same-origin responses that are expected in an isolated, key-less instance.
 * Anything else with status >= 400 fails the test.
 */
const EXPECTED_HTTP_FAILURES: Array<{ status: number; pathname: string; why: string }> = [
	{ status: 404, pathname: "/favicon.ico", why: "dev server ships no favicon" },
	{ status: 503, pathname: "/api/stt/token", why: "dictation token needs a Deepgram key; none in the isolated instance" },
];

export type PageWatch = { page: Page; problems: string[]; assertClean: () => void };

export async function openWatchedPage(ctx: E2EContext): Promise<PageWatch> {
	const page = await ctx.browser.newPage();
	await page.setViewport({ width: 1280, height: 900 });
	const problems: string[] = [];
	const origin = new URL(ctx.baseUrl).origin;
	page.on("pageerror", (err) => problems.push(`uncaught: ${err instanceof Error ? err.message : String(err)}`));
	page.on("console", (msg) => {
		if (msg.type() !== "error") return;
		// Resource-load noise is reported precisely (with URL) by the response/requestfailed hooks.
		if (msg.text().startsWith("Failed to load resource")) return;
		problems.push(`console.error: ${msg.text()}`);
	});
	page.on("requestfailed", (req) => {
		const url = new URL(req.url());
		if (url.origin !== origin) return;
		// Navigations and reloads abort in-flight fetches; that is not a defect.
		if (req.failure()?.errorText === "net::ERR_ABORTED") return;
		problems.push(`request failed: ${req.url()} (${req.failure()?.errorText})`);
	});
	page.on("response", (res) => {
		const url = new URL(res.url());
		if (url.origin !== origin || res.status() < 400) return;
		if (EXPECTED_HTTP_FAILURES.some((e) => e.status === res.status() && e.pathname === url.pathname)) return;
		problems.push(`HTTP ${res.status()}: ${url.pathname}`);
	});
	return {
		page,
		problems,
		assertClean: () => {
			if (problems.length > 0) {
				throw new Error(`Page reported ${problems.length} problem(s):\n  - ${problems.join("\n  - ")}`);
			}
		},
	};
}

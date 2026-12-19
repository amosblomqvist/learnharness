/** Run in an assigned scratch browser slot. Chrome opens only the fixture's
 * loopback origin; Next compiles the app's public fonts with normal next/font
 * resolution. Set LH_ENTRY_SMOKE_PORT and LH_ENTRY_FONT_DIGESTS (comma-separated
 * SHA-256 of both verified Latin WOFF2 files). CHROME_PATH selects real Chrome.
 * LH_ENTRY_GEOMETRY_ONLY=1 prints the rail hit map without running the interaction cases.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

const id = "chat_transcript_action_smoke";
const pluginId = "entry-smoke";
const anchor = '[data-side-segment-id="pending"]';
const tutor = id => `[data-source-message-id="${id}"]`;
const rowOf = content => `.lh-transcript-action-entry:has(> ${content})`;
const inspect = kind => `[data-transcript-plugin-action][aria-label="Entry inspect ${kind}"]`;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const learner = (id, content) => ({ id, role: "user", timestamp: 1, content });
const assistant = (id, content, stopReason = "stop") => ({ id, role: "assistant", provider: "custom", api: "openai-completions", model: "local-test", content, usage, stopReason, timestamp: 2 });
const text = text => ({ type: "text", text });
const quiz = { type: "toolCall", id: "pending-call", name: "quiz", arguments: { type: "predict", question: "Choose a result", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "PRIVATE_DOCK" } };
const notice = n => ({ id: `next-${n}`, role: "custom", customType: "practice-next", content: "PRIVATE_NEXT", display: true, timestamp: 4, details: {} });
const shortTool = (name, path) => ({ type: "toolCall", id: "duplicate-provider-id", name, arguments: { path } });
const lesson = "Visible **tutor** prose and a [public link](https://example.invalid/PRIVATE_URL).\n\n$\\text{PRIVATE_TEX}$\n\n[reference]: https://example.invalid/PRIVATE_REFERENCE";
const long = Array.from({ length: 16 }, (_, i) => `Offline transcript line ${i}: enough prose to measure direct controls and scrolling.`).join("\n\n");
const messages = [
	learner("learner", "A synthetic question."), assistant("long", [text(long)]),
	learner("another", "Another synthetic question."), assistant("lesson", [text(lesson)]),
	learner("short", "A new segment with just a question in the dock."),
	assistant("pending", [{ type: "thinking", thinking: "PRIVATE_THINKING" }, quiz], "toolUse"),
	...Array.from({ length: 7 }, (_, i) => notice(i)),
	assistant("tools", [shortTool("read", "first.txt"), shortTool("read", "second.txt")], "toolUse"),
	assistant("tail", [text(long)]),
];

// A real public registration in a temporary scratch plugin. Test state never
// enters the product or reaches into host UI; browser checks use physical controls.
const frontend = `export function activate(ctx) {
  const state = window.entrySmoke = { calls: [], predicates: [], hidden: false, hold: false };
  const register = () => ctx.registerTranscriptEntryAction({
    id: 'inspect', button(entry) {
      state.predicates.push(entry);
      if (state.hidden && entry.id === state.entry) return null;
      return { label: 'Entry inspect ' + entry.kind, icon: 'copy' };
    }, run(context) {
      state.calls.push(context);
      if (state.hold) return new Promise(resolve => { state.release = resolve; });
    },
  });
  let handle = register();
  state.refresh = id => handle.refresh(id);
  state.replace = () => { const stale = handle; stale.dispose(); handle = register(); stale.dispose(); };
  ctx.registerTranscriptEntryAction({ id: 'other',
    button: entry => entry.kind === 'message' && entry.author === 'tutor' ? { label: 'Entry other' } : null,
    run: context => { state.calls.push(context); },
  });
}`;

async function seed(home) {
	const data = path.join(home, "data");
	const plugin = path.join(data, "plugins", pluginId, "dist");
	await mkdir(plugin, { recursive: true });
	await mkdir(path.join(data, "chats"));
	await mkdir(path.join(home, "tmp"));
	await Promise.all([
		writeFile(path.join(home, "auth.json"), "{}\n"),
		// Suppress the dev server's unrelated npm registry version check.
		writeFile(path.join(home, "skip-next-version-check.cjs"), `const fetch = globalThis.fetch;
			globalThis.fetch = (input, ...args) => (input?.url ?? String(input)) === 'https://registry.npmjs.org/-/package/next/dist-tags'
				? Promise.reject(new Error('Scratch fixture skips Next registry version check'))
				: fetch(input, ...args);`),
		writeFile(path.join(plugin, "manifest.json"), JSON.stringify({ apiVersion: 1, id: pluginId, name: "Entry smoke", version: "1.0.0", minAppVersion: "0.9.2", main: "main.js" })),
		writeFile(path.join(plugin, "main.js"), frontend),
		writeFile(path.join(data, "chats", id + ".json"), JSON.stringify({ id, title: "Synthetic transcript entry actions", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), messages })),
	]);
	return { PATH: process.env.PATH, HOME: home, TMPDIR: path.join(home, "tmp"), LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1", npm_config_cache: path.join(home, "npm") };
}

async function hitMap(page) {
	return page.evaluate(anchor => {
		const native = document.querySelector(anchor);
		const column = native.closest("[data-session-find-root]");
		const scroll = column.parentElement.parentElement;
		const shortRows = [...column.querySelectorAll('[data-testid="practice-next-line"]')].map(node => node.closest('.lh-transcript-action-entry'));
		const toRect = element => element.getBoundingClientRect().toJSON();
		const visible = element => !!element && getComputedStyle(element).visibility === "visible" && getComputedStyle(element).pointerEvents !== "none" && !element.disabled;
		const controls = [native, ...shortRows.map(row => row.querySelector('[data-transcript-action-trigger]') ?? row.querySelector('[data-transcript-plugin-action]'))].filter(visible);
		const controlAt = (x, y) => document.elementFromPoint(x, y)?.closest("button");
		const samples = controls.map((control, i) => {
			const rect = toRect(control);
			const trace = [];
			for (let y = rect.top + 0.5; y < rect.bottom; y += 1) {
				const hit = controlAt(rect.left + rect.width / 2, y);
				trace.push(hit === control ? "self" : (hit?.getAttribute("aria-label") || "nonbutton"));
			}
			return { i, label: control.getAttribute("aria-label"), rect, row: toRect(control.closest('[data-transcript-anchor], .lh-transcript-action-entry')),
				visible: getComputedStyle(control).visibility === "visible" && getComputedStyle(control).pointerEvents !== "none" && !control.disabled, hits: trace };
		});
		const intersections = [];
		for (const a of samples) for (const b of samples.slice(a.i + 1)) {
			const width = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
			const height = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
			if (width > 0.05 && height > 0.05) intersections.push({ between: [a.i, b.i], width, height });
		}
		return { font: getComputedStyle(column).getPropertyValue("--lh-prose-size").trim(), scrollbar: scroll.offsetWidth - scroll.clientWidth,
			horizontalOverflow: scroll.scrollWidth - scroll.clientWidth, column: toRect(column), scroll: toRect(scroll), samples, intersections,
			native: { visible: visible(native), row: toRect(native.closest('[data-transcript-anchor]')), rect: toRect(native) }, rows: shortRows.map(toRect) };
	}, anchor);
}

test("public transcript entry actions in real Chrome", { timeout: 150_000 }, async t => {
	assert.notEqual(process.platform, "win32");
	const fontDigests = new Set((process.env.LH_ENTRY_FONT_DIGESTS ?? "").split(","));
	assert.ok(fontDigests.size === 2 && [...fontDigests].every(value => /^[a-f0-9]{64}$/.test(value)), "supply both Latin variable font digests");
	const port = Number(process.env.LH_ENTRY_SMOKE_PORT ?? 3168);
	assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535);
	const base = `http://127.0.0.1:${port}`;
	const home = await mkdtemp(path.join(tmpdir(), "lh-entry-smoke-"));
	let server, browser, output = "";
	const put = async (endpoint, body) => {
		const response = await fetch(base + endpoint, { method: "PUT", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
		assert.ok(response.ok, `${endpoint} ${response.status}: ${await response.text()}`);
	};
	try {
		const env = await seed(home);
		server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
			cwd: path.resolve(import.meta.dirname, ".."), env: { ...env,
				NODE_OPTIONS: `--require=${path.join(home, "skip-next-version-check.cjs")}` }, detached: true, stdio: ["ignore", "pipe", "pipe"],
		});
		server.stdout.on("data", chunk => { output += chunk; });
		server.stderr.on("data", chunk => { output += chunk; });
		const deadline = Date.now() + 30_000;
		while (!output.includes("Ready in")) {
			assert.ok(server.exitCode === null && Date.now() < deadline, "Owned dev server did not start");
			await delay(60);
		}
		await put("/api/settings/graph", { enabled: false, rendering: false });
		await put("/api/plugins", { enabled: true });
		await put(`/api/plugins/${pluginId}`, { enabled: true });
		// macOS Chromium uses this override, not TMPDIR, for its singleton socket.
		browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", env: { ...env, MAC_CHROMIUM_TMPDIR: env.TMPDIR }, userDataDir: path.join(home, "browser"), headless: true, pipe: true, dumpio: true,
			ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps", `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(base).hostname}`] });
		const page = await browser.newPage();
		await page.setRequestInterception(true);
		page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
		let provedFontBytes = false;
		const open = async () => {
			assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
			await page.waitForSelector(inspect("notice"));
			assert.equal(await page.evaluate(async () => {
				await document.fonts.ready;
				const theme = getComputedStyle(document.documentElement);
				for (const variable of ["--font-jetbrains", "--font-sans3"]) {
					const family = theme.getPropertyValue(variable).split(",")[0].trim();
					if (!family || !(await document.fonts.load(`12px ${family}`, "Real font proof")).length) return false;
				}
				return true;
			}), true, "geometry uses real app fonts, not fallback metrics");
			if (!provedFontBytes) {
				const paths = await page.evaluate(() => performance.getEntriesByType("resource").map(entry => new URL(entry.name)).filter(url => url.origin === location.origin && url.pathname.endsWith(".woff2")).map(url => url.pathname));
				const served = new Set();
				for (const pathname of paths) {
					const response = await fetch(base + pathname, { signal: AbortSignal.timeout(10_000) });
					assert.ok(response.ok);
					served.add(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex"));
				}
				const missing = [...fontDigests].filter(digest => !served.has(digest));
				assert.deepEqual(missing, [], `Expected both verified Latin WOFF2 digests; Chrome loaded ${[...served].join(", ") || "no WOFF2 assets"}`);
				provedFontBytes = true;
			}
		};
		const centered = selector => page.$eval(selector, node => node.scrollIntoView({ block: "center", inline: "nearest" }));
		const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		const notice = rowOf('[data-testid="practice-next-line"]');
		const sharedTrigger = `${notice} [data-transcript-action-trigger]`;
		const menu = '[data-testid="transcript-action-menu"]';
		const clickHit = async selector => {
			const point = await page.$eval(selector, node => {
				const { x, y, width, height } = node.getBoundingClientRect();
				const cx = x + width / 2, cy = y + height / 2;
				return { x: cx, y: cy, hit: node.contains(document.elementFromPoint(cx, cy)) };
			});
			assert.ok(point.hit, `physical hit for ${selector}`);
			await page.mouse.click(point.x, point.y);
		};
		const checkSharedGeometry = async (width, cap, forcedScrollbar = false) => {
			await page.waitForSelector(`${anchor}[data-shared-dock-action]`);
			await centered(anchor);
			await frames();
			const geometry = await hitMap(page);
			t.diagnostic(JSON.stringify({ width, cap, forcedScrollbar, ...geometry }));
			assert.equal(geometry.font, "12px");
			assert.equal(geometry.horizontalOverflow, 0);
			assert.equal(geometry.native.row.height, 0, "native side control is at the dock-only anchor");
			assert.equal(geometry.native.visible, false);
			assert.deepEqual(geometry.samples.map(sample => sample.label), ["Transcript actions", ...Array(6).fill("Entry inspect notice")]);
			assert.ok(geometry.samples.every(sample => sample.visible && sample.rect.height === 24 && sample.rect.width === 24 && sample.hits[12] === "self"));
			assert.deepEqual(geometry.intersections, []);
			return geometry;
		};
		for (const [width, cap] of [[640, undefined], [1460, 46], [1460, undefined]]) {
			await put("/api/settings/appearance", { proseFontSize: 12, transcriptMaxWidth: cap, expandByDefault: { agentThinking: false } });
			await page.setViewport({ width, height: 900 });
			await open();
			await checkSharedGeometry(width, cap);
			if (width === 640) {
				// Force a classic gutter in this disposable page even on overlay
				// scrollbar desktops. All production sizing still runs normally.
				await page.$eval("[data-session-find-root]", column => column.parentElement.parentElement.setAttribute("data-entry-smoke-scrollbar", ""));
				await page.addStyleTag({ content: '[data-entry-smoke-scrollbar] { scrollbar-width: auto !important; overflow-y: scroll; } [data-entry-smoke-scrollbar]::-webkit-scrollbar { width: 14px; }' });
				const shared = await checkSharedGeometry(width, cap, true);
				await clickHit(sharedTrigger);
				await page.waitForSelector(menu, { visible: true });
				assert.deepEqual(await page.$$eval(`${menu} [role="menuitem"]`, items => items.map(item => item.textContent)), ["Ask a side question", "Entry inspect notice"]);
				await clickHit(`${menu} [role="menuitem"]:last-child`);
				await page.waitForFunction(() => window.entrySmoke.calls.length === 1);
				assert.deepEqual(await page.evaluate(() => {
					const [call] = window.entrySmoke.calls;
					return { kind: call.entry.kind, hasText: "text" in call, aborted: call.signal.aborted };
				}), { kind: "notice", hasText: false, aborted: false });
				await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), {}, sharedTrigger);
				await page.evaluate(() => {
					const state = window.entrySmoke;
					state.entry = state.calls[0].entry.id;
					state.hidden = true;
					state.refresh(state.entry);
				});
				await page.waitForSelector(anchor, { visible: true });
				await frames();
				const unshared = await hitMap(page);
				assert.deepEqual(unshared.rows, shared.rows, "removing the colliding action does not move the text or rows");
				assert.deepEqual(unshared.native.row, shared.native.row);
				assert.equal(unshared.samples[0]?.label, "Ask a side question");
				assert.ok(unshared.samples[0]?.hits.every(hit => hit === "self"), "without the plugin action the native hit box is intact");
				assert.deepEqual(unshared.samples.slice(1).map(sample => sample.label), Array(6).fill("Entry inspect notice"));
				await page.evaluate(() => { const state = window.entrySmoke; state.hidden = false; state.refresh(state.entry); });
				await page.waitForSelector(`${anchor}[data-shared-dock-action]`);
				await clickHit(sharedTrigger);
				await page.waitForSelector(menu, { visible: true });
				await clickHit(`${menu} [role="menuitem"]:first-child`);
				await page.waitForSelector('[data-testid="side-thread-popover"] [data-testid="side-thread-input"]', { visible: true });
				await page.waitForSelector(menu, { hidden: true });
			}
		}
		if (process.env.LH_ENTRY_GEOMETRY_ONLY === "1") return;

		const shortRow = rowOf(tutor("lesson"));
		const trigger = `${shortRow} [data-transcript-action-trigger]`;
		const directRow = rowOf(tutor("long"));
		const direct = `${directRow} ${inspect("message")}`;
		await centered(direct);
		await page.focus(direct);
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => window.entrySmoke.calls.length === 1);
		assert.match(await page.evaluate(() => window.entrySmoke.calls[0].text), /Offline transcript line 0/);
		await centered(trigger);
		await page.focus(trigger);
		await page.keyboard.press("Enter");
		await page.waitForSelector(menu, { visible: true });
		await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), {}, menu);
		assert.deepEqual(await page.$$eval(`${menu} [role="menuitem"]`, items => items.map(item => item.textContent)), ["Ask a side question", "Entry inspect message", "Entry other"]);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => window.entrySmoke.calls.length === 2);
		await page.waitForSelector(menu, { hidden: true });
		await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), {}, trigger);
		const context = await page.evaluate(() => {
			const context = window.entrySmoke.calls.at(-1);
			return { text: context.text, keys: Object.keys(context.entry).sort(), aborted: context.signal.aborted };
		});
		assert.match(context.text, /Visible tutor prose and a public link/);
		assert.doesNotMatch(context.text, /PRIVATE/);
		assert.deepEqual(context.keys, ["author", "id", "kind", "sessionId", "streaming"]);
		assert.equal(context.aborted, false, "overflow close is not entry removal");
		await page.evaluate(({ selector }) => {
			const state = window.entrySmoke;
			state.rowContent = document.querySelector(selector);
			state.entry = state.calls[0].entry.id;
			state.hidden = true;
			state.predicates.length = 0;
			state.refresh(state.entry);
		}, { selector: tutor("long") });
		await page.waitForSelector(direct, { hidden: true });
		assert.equal(await page.evaluate(selector => window.entrySmoke.rowContent === document.querySelector(selector), tutor("long")), true);
		assert.equal(await page.evaluate(() => window.entrySmoke.predicates.every(entry => entry.id === window.entrySmoke.entry)), true);
		await page.evaluate(() => { window.entrySmoke.hidden = false; window.entrySmoke.replace(); });
		await page.waitForSelector(direct);
		assert.equal(await page.evaluate(() => window.entrySmoke.calls[0].signal.aborted), true, "replacement expires exact registration");
		await page.evaluate(() => { window.entrySmoke.hold = true; });
		await centered(direct);
		await page.click(direct);
		await page.waitForFunction(selector => document.querySelector(selector)?.disabled, {}, direct);
		await put(`/api/plugins/${pluginId}`, { enabled: false });
		await page.waitForFunction(() => window.entrySmoke.calls.at(-1).signal.aborted);
		await page.waitForSelector("[data-transcript-plugin-action]", { hidden: true });
	} catch (error) {
		t.diagnostic(output.slice(-8000));
		throw error;
	} finally {
		try { await browser?.close(); }
		finally {
			if (server?.pid) await stopOwnedSmokeServer(server);
			await rm(home, { recursive: true, force: true });
		}
	}
});

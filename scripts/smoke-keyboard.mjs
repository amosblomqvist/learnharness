/** Keyless browser proof that Enter runs the page's main action, and that the
 * panel focus, scroll and held plugin shortcuts work, that the answer keys work
 * from the real Drawing Pad, and that all of it holds in plugin session types, so
 * run `npm run plugins:build-core` first. Real Chrome is needed: it turns
 * :focus-visible on during the Enter keydown, and has real focus, layout,
 * scrolling and key repeat, which linkedom cannot show. No model calls, real profile or external browser traffic.
 * Typed text only sends with a model connected, so a keyless custom provider on
 * loopback stands in for one.
 * CHROME_PATH must name a Chrome for Testing or Chromium binary.
 * Set LH_KEYBOARD_SMOKE_PORT to use a specific loopback port, and
 * LH_KEYBOARD_SMOKE_SHOTS to an existing folder to keep pictures of the flash
 * on a focused panel or field. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

if (process.platform === "win32") throw new Error("Keyboard smoke requires POSIX owned process groups");
const root = path.resolve(import.meta.dirname, "..");
assert.ok(fs.existsSync(path.join(root, "core-plugins/drawing-pad/main.js")), "Run `npm run plugins:build-core` first");
const chrome = process.env.CHROME_PATH;
assert.ok(chrome && fs.existsSync(chrome), "Set CHROME_PATH to a local Chrome for Testing or Chromium binary");
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lh-keyboard-"));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, logs = "", cleaned;
const model = "keyboard-proof-model";
const provider = createServer((request, response) => {
	if (request.method !== "GET" || request.url !== "/v1/models") { response.writeHead(404).end(); return; }
	response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: model }] }));
});
const cleanup = () => cleaned ??= (async () => {
	await boundedSmokeOperation(() => browser?.close(), 5000);
	browser?.process()?.kill("SIGKILL");
	if (server) await stopOwnedSmokeServer(server);
	provider.closeAllConnections();
	provider.close();
	fs.rmSync(home, { recursive: true, force: true });
})();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void cleanup().finally(() => process.exit(1)));

function seed(data) {
	const at = "2026-11-01T00:00:00.000Z";
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const assistant = (id, content, stopReason) => ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, content, stopReason, timestamp: 2 });
	const result = (id, toolName) => ({ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 });
	const call = (id, name, args) => assistant(`a_${id}`, [{ type: "toolCall", id, name, arguments: args }], "toolUse");
	const lesson = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a synthetic explanation.`).join("\n\n");
	const chat = (id, kind, messages, sessionKindBinding) => fs.writeFileSync(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: sessionKindBinding ? 3 : 1, id, title: id, kind, sessionKindBinding, createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 }, ...messages,
	] }));
	fs.mkdirSync(path.join(data, "chats"), { recursive: true });
	chat("chat_question", "teach", [assistant("a", [{ type: "text", text: lesson }, { type: "toolCall", id: "q1", name: "probe", arguments: { question: "What is one plus one?", options: [{ value: "two", label: "2" }, { value: "three", label: "3" }], correctAnswer: "two", explanation: "Two." } }], "toolUse")]);
	// Its own, so that what is drawn here rides along on no other case's send.
	chat("chat_drawn", "teach", [assistant("a", [{ type: "text", text: lesson }, { type: "toolCall", id: "q1", name: "probe", arguments: { question: "What is one plus one?", options: [{ value: "two", label: "2" }, { value: "three", label: "3" }], correctAnswer: "two", explanation: "Two." } }], "toolUse")]);
	chat("chat_idle", "teach", [assistant("a", [{ type: "text", text: lesson }], "stop")]);
	const problem = [call("p1", "problem", { statement: "What is one plus one?", modelSolution: "Two." }), result("p1", "problem")];
	const between = [...problem,
		call("c1", "conclude", { outcome: "solved", verdict: "Correct." }), result("c1", "conclude"),
		assistant("a", [{ type: "text", text: lesson }], "stop"),
	];
	chat("chat_between", "practice", between);

	// The same three shapes as a plugin's own session types, and two whose
	// plugin is not installed, which open read-only.
	const teaching = { shape: "teaching", recordKindId: "kbd-kinds:log" }, practice = { shape: "practice" };
	const question = [assistant("a", [{ type: "text", text: lesson }, { type: "toolCall", id: "q1", name: "probe", arguments: { question: "What is one plus one?", options: [{ value: "two", label: "2" }, { value: "three", label: "3" }], correctAnswer: "two", explanation: "Two." } }], "toolUse")];
	chat("chat_kind_question", "kbd-kinds:lesson", question, teaching);
	chat("chat_kind_between", "kbd-kinds:drill", between, practice);
	chat("chat_kind_free", "kbd-kinds:talk", [assistant("a", [{ type: "text", text: lesson }], "stop")], { shape: "free" });
	chat("chat_gone_question", "kbd-gone:lesson", question, teaching);
	chat("chat_gone_problem", "kbd-gone:drill", [assistant("l", [{ type: "text", text: lesson }], "stop"), ...problem], practice);

	const kinds = path.join(data, "plugins/kbd-kinds/dist");
	fs.mkdirSync(kinds, { recursive: true });
	fs.writeFileSync(path.join(kinds, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "kbd-kinds", name: "Keyboard kinds", version: "0.1.0", minAppVersion: "0.4.1", backend: "backend.cjs", main: "main.js" }));
	fs.writeFileSync(path.join(kinds, "backend.cjs"), `exports.activate = ctx => {
  ctx.registerRecordKind({ id: 'log', label: 'Log', extract() {} });
  ctx.registerSessionKind({ id: 'lesson', label: 'Lesson', record: 'kbd-kinds:log', prompts: { prober: 'Probe.', teacher: 'Teach.' } });
  ctx.registerSessionKind({ id: 'drill', label: 'Drill', shape: 'practice', prompts: { practice: 'Practice.' } });
  ctx.registerSessionKind({ id: 'talk', label: 'Talk', shape: 'free', prompts: { free: 'Talk.' } });
};`);
	// The record's view: two buttons, and a key of the plugin's own that walks
	// from the first to the second.
	fs.writeFileSync(path.join(kinds, "main.js"), `export function activate(ctx) {
  ctx.registerRecordView({ recordKind: 'log', mount(host) {
    const text = document.createElement('p'); text.textContent = 'Log entries';
    const [first, second] = ['First', 'Second'].map(name => { const button = document.createElement('button'); button.textContent = name; button.dataset.proofLog = name; button.style.padding = '8px'; return button; });
    first.onkeydown = event => { if (event.key === 'j') second.focus(); };
    window.__logPresses = 0; second.onclick = () => { window.__logPresses++; };
    const long = document.createElement('div'); long.style.height = '2000px';
    host.append(text, first, second, long);
  } });
}`);

	// A dockable page window, so focus can sit inside a plugin placement, with
	// controls in an open shadow root; a second one to put in front of it; and two
	// full-page ones that cover the chat, one with its own shadow-root list.
	const plugin = path.join(data, "plugins/keyboard-proof/dist");
	fs.mkdirSync(plugin, { recursive: true });
	fs.writeFileSync(path.join(plugin, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "keyboard-proof", name: "Keyboard proof", version: "0.1.0", minAppVersion: "0.4.1", main: "main.js" }));
	fs.writeFileSync(path.join(plugin, "main.js"), `export function activate(ctx) {
  window.__shadow = {};
  const list = () => { const el = document.createElement('div'); el.tabIndex = 0; el.style.cssText = 'height:100px;overflow:auto'; el.innerHTML = '<div style="height:2000px">List</div>'; return el; };
  const tool = name => { const button = document.createElement('button'); button.textContent = 'Shadow tool'; button.style.padding = '8px'; window.__shadow[name] = button;
    button.onclick = () => ctx.ui.openPopover(button, { title: 'Tool', content: document.createElement('div') }, { signal: ctx.signal }); return button; };
  const pad = ctx.registerPageWindow({ id: 'pad', title: 'Pad', dockable: true, mount(host) {
    const body = document.createElement('div'); body.dataset.proofPad = ''; body.tabIndex = 0; body.textContent = 'Pad'; body.style.padding = '30px';
    const inner = document.createElement('div'), root = inner.attachShadow({ mode: 'open' }), button = document.createElement('button');
    button.textContent = 'Shadow button'; button.style.padding = '8px'; window.__shadow.button = button; window.__shadow.list = list();
    root.append(button, window.__shadow.list, tool('padTool')); host.append(body, inner);
  } });
  window.__openProofPad = () => pad.open();
  window.__held = [];
  for (const [id, defaultBinding, repeat] of [['zoom-out', '-', true], ['zoom-in', 'mod+=', true], ['draw', 'd', false]])
    ctx.registerAction({ id, name: id, shortcut: { scope: { views: ['pad'] }, defaultBinding, repeat }, run() { window.__held.push(id); } });
  const other = ctx.registerPageWindow({ id: 'other', title: 'Other', dockable: true, mount(host) { const body = document.createElement('div'); body.textContent = 'Other'; host.append(body); } });
  window.__openProofOther = () => other.open();
  const listed = ctx.registerPageWindow({ id: 'listed', title: 'Listed', presentation: 'surface', background: 'opaque', mount(host) {
    const inner = document.createElement('div'); window.__shadow.covering = list(); inner.attachShadow({ mode: 'open' }).append(window.__shadow.covering, tool('viewTool')); host.append(inner);
  } });
  window.__openProofList = () => listed.open();
  const cover = ctx.registerPageWindow({ id: 'cover', title: 'Cover', presentation: 'surface', background: 'opaque', mount(host) { const body = document.createElement('div'); body.textContent = 'Cover'; host.append(body); } });
  window.__openProofCover = () => cover.open();
}`);
	fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { "keyboard-proof": true, "kbd-kinds": true, "drawing-pad": true }, communityEnabled: true }));
}

try {
	const data = path.join(home, "data"), auth = path.join(home, "auth.json");
	seed(data);
	fs.writeFileSync(auth, "{}");
	const require = createRequire(import.meta.url);
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
	fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
	const requestedPort = Number(process.env.LH_KEYBOARD_SMOKE_PORT ?? 0);
	assert.ok(![3000, 3100, 3111, 3114].includes(requestedPort) && (requestedPort < 3102 || requestedPort > 3109), "Smoke must stay off reserved app ports");
	const listener = net.createServer(); listener.listen(requestedPort, "127.0.0.1"); await once(listener, "listening");
	const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
	const origin = `http://127.0.0.1:${port}`;
	const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
	const deadline = Date.now() + 60_000;
	while (!logs.includes("Ready in")) { if (server.exitCode !== null || Date.now() > deadline) throw new Error("Development server did not start"); await delay(100); }
	provider.listen(0, "127.0.0.1"); await once(provider, "listening");
	const request = async (endpoint, method = "GET", body, headers = {}) => {
		const response = await fetch(origin + endpoint, { method, headers: { origin, "content-type": "application/json", ...headers }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
		assert.ok(response.ok, `${method} ${endpoint}: ${response.status}`);
		return response;
	};
	const settings = await request("/api/custom-provider");
	await request("/api/custom-provider", "POST", { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, authMode: "keyless" }, { "if-match": settings.headers.get("etag") });
	const slot = { model: { provider: "custom", id: model } };
	await request("/api/settings/models", "PUT", { strong: slot, cheap: slot, vision: slot });
	browser = await puppeteer.launch({ executablePath: chrome, headless: true, pipe: true, userDataDir: path.join(home, "browser"), env, args: ["--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run", "--disable-default-apps",
		// Request interception misses Chrome's own background calls; a dead proxy stops those.
		"--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
	const page = await browser.newPage(); page.setDefaultTimeout(30_000);
	await page.setViewport({ width: 1280, height: 800 });
	// Every send is recorded and cut off before it reaches the server.
	const sends = [];
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = new URL(request.url());
		if (url.origin !== origin) return request.abort();
		if (request.method() === "POST" && /^\/api\/(chat|chats|stt)$|\/side-chats/.test(url.pathname)) { sends.push({ path: url.pathname, body: request.postData() ?? "" }); return request.abort(); }
		return request.continue();
	});

	// A flash lasts 650 ms, so record each as it appears instead of racing it.
	await page.evaluateOnNewDocument(() => {
		window.__flashes = [];
		const near = (a, b) => ["left", "top", "width", "height"].reduce((sum, side) => sum + Math.abs(a[side] - b[side]), 0);
		new MutationObserver(records => {
			for (const node of records.flatMap(record => [...record.addedNodes])) {
				if (!node.classList?.contains("lh-focus-flash")) continue;
				const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
				const [box] = [...document.querySelectorAll("[data-lh-panel], [data-lh-flash-box], [data-attachment-composer]")]
					.sort((a, b) => near(rect, a.getBoundingClientRect()) - near(rect, b.getBoundingClientRect()));
				window.__flashes.push({ at: box.dataset.lhPanel ?? box.dataset.testid ?? (box.hasAttribute("data-question-options") ? "answers" : "composer"),
					off: Math.round(near(rect, box.getBoundingClientRect())), z: Number(style.zIndex), animation: `${style.animationName} ${style.animationDuration} ${style.animationTimingFunction}` });
			}
		}).observe(document, { childList: true, subtree: true });
	});

	const composer = '[data-testid="composer"] [contenteditable="true"], [data-testid="composer"] textarea';
	const answer = '[data-testid="question-dock"] button[data-kbdrow]';
	const open = async (route, ready, keymap) => {
		await page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 180_000 });
		await page.evaluate(keymap => {
			localStorage.clear();
			if (keymap) localStorage.setItem("lh:keymap", JSON.stringify(keymap));
		}, keymap);
		await page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 180_000 });
		await page.waitForSelector(ready, { visible: true, timeout: 120_000 });
		await page.waitForFunction(() => !!window.__openProofPad);
		await delay(1500);
		sends.length = 0;
	};
	const click = async selector => { await page.waitForSelector(selector, { visible: true }); await page.click(selector); await delay(350); };
	const clickText = async (tag, text) => {
		const handle = await page.waitForFunction((tag, text) => [...document.querySelectorAll(tag)].find(node => node.textContent.trim() === text), {}, tag, text)
			.catch(cause => { throw new Error(`no <${tag}> reading "${text}"`, { cause }); });
		await handle.asElement().click(); await delay(350);
	};
	const clickTranscript = () => clickText("p", "Paragraph 40 of a synthetic explanation.");
	const press = async key => { await page.keyboard.press(key); await delay(900); };
	const openPad = async () => { await page.evaluate(() => window.__openProofPad()); await delay(700); };
	const openCover = async () => {
		await page.evaluate(() => window.__openProofCover());
		await page.waitForSelector("[data-page-surface-frame]", { visible: true }); await delay(700);
	};
	const inCover = () => page.evaluate(() => !!document.activeElement.closest("[data-page-surface-frame]"));
	const closeCover = async () => {
		await press("Escape");
		assert.equal(await page.$("[data-page-surface-frame]"), null, "Escape closes the view");
	};
	const clickShadow = async name => { await (await page.evaluateHandle(name => window.__shadow[name], name)).asElement().click(); await delay(350); };
	const shadowFocused = name => page.evaluate(name => window.__shadow[name].getRootNode().activeElement === window.__shadow[name], name);
	const scrolled = name => page.evaluate(name => window.__shadow[name].scrollTop, name);
	const shot = name => process.env.LH_KEYBOARD_SMOKE_SHOTS
		? page.screenshot({ path: path.join(process.env.LH_KEYBOARD_SMOKE_SHOTS, name) }) : undefined;
	/** The highest full-page view's level. */
	const viewLevel = () => page.evaluate(() => Math.max(0, ...[...document.querySelectorAll("[data-page-surface-frame]")].map(frame => {
		// A view's rank is on whichever box around its frame sets one.
		let rank = 0;
		for (let node = frame; node && node.dataset.lhPanel !== "main"; node = node.parentElement) rank = Math.max(rank, Number(getComputedStyle(node).zIndex) || 0);
		return rank;
	})));
	const popover = () => page.evaluate(() => {
		const popup = document.querySelector('[data-testid="plugin-popover"]');
		if (!popup) return "none";
		const box = popup.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return top && popup.contains(top) ? "shown" : "hidden";
	});
	const settingsOpen = () => page.$('[data-testid="settings-dialog"]').then(Boolean);
	const sentOnce = (path = "/api/chat") => {
		const paths = sends.map(send => send.path);
		assert.deepEqual(paths, [path], `Enter sends exactly once to ${path}, sent ${JSON.stringify(paths)}`);
	};

	const altArrow = async side => {
		await page.keyboard.down("Alt"); await page.keyboard.press(`Arrow${side}`); await page.keyboard.up("Alt"); await delay(400);
	};
	const focusedPanel = () => page.evaluate(() => document.activeElement.closest("[data-lh-panel]")?.dataset.lhPanel ?? null);
	/** The flashes since the last look. */
	const flashes = () => page.evaluate(() => window.__flashes.splice(0));
	const flashed = async () => (await flashes()).map(flash => flash.at);
	/** Picture a flash while it is still bright. */
	const shotFlash = async (name, key) => {
		await page.keyboard.down("Alt"); await page.keyboard.press(`Arrow${key}`); await page.keyboard.up("Alt");
		await shot(name); await delay(400);
	};
	/** Press the digit of the answer after the picked one, so a change shows it arrived. */
	const picked = () => page.$$eval('[data-testid="question-dock"] [data-kbdrow]', rows => rows.findIndex(row => row.getAttribute("aria-checked") === "true"));
	const digitPicks = async (when, expected = true) => {
		const before = await picked(), next = before === 0 ? 1 : 0;
		await press(String(next + 1));
		assert.equal(await picked(), expected ? next : before, `a digit ${when}`);
	};
	const inComposer = () => page.evaluate(selector => document.activeElement.matches(selector), composer);
	const pinPad = async () => { await openPad(); await click("[data-page-widget-pin]"); };
	const transcript = body => page.evaluate(body => {
		let area = document.querySelector("[data-session-find-root]");
		while (!/auto|scroll/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
		return new Function("area", body)(area);
	}, body);
	const top = () => transcript("return area.scrollTop");
	const fromBottom = () => transcript("return area.scrollHeight - area.clientHeight - area.scrollTop");
	/** The transcript grows, as it does while a reply streams in. */
	const grow = async () => {
		await page.evaluate(() => { const more = document.createElement("div"); more.style.height = "300px"; document.querySelector("[data-session-find-root]").append(more); });
		await delay(900);
	};

	const cases = [
		["Alt+arrows move between the sidebar, the chat and the side panel", async () => {
			await open("/chat/chat_idle", composer);
			await pinPad(); await click(composer);
			await altArrow("Right");
			assert.equal(await focusedPanel(), "side");
			assert.deepEqual(await flashed(), ["side"]);
			const address = page.url();
			await altArrow("Right");
			assert.equal(await focusedPanel(), "side", "the outer panel stays");
			assert.deepEqual(await flashed(), ["side"], "and flashes, to show where you are");
			await shotFlash("panel-main.png", "Left");
			assert.equal(await inComposer(), true, "focus returns to the message box");
			assert.deepEqual(await flashed(), ["main"]);
			await shotFlash("panel-sidebar.png", "Left");
			assert.equal(await focusedPanel(), "sidebar");
			assert.deepEqual(await flashed(), ["sidebar"]);
			await altArrow("Right");
			assert.equal(await focusedPanel(), "main");
			assert.equal(page.url(), address, "the browser did not navigate");
		}],
		["Tab flashes what it lands in, a click does not, and the flash goes", async () => {
			await open("/chat/chat_question", answer);
			await clickTranscript(); await click(answer); await click('[data-testid="thinking-field"] [data-file-path-input]');
			assert.deepEqual(await flashed(), [], "clicks do not flash");
			const tab = async name => {
				await page.keyboard.press("Tab"); await delay(100); await shot(name);
				await delay(800);
				assert.equal(await page.$(".lh-focus-flash"), null, "the flash goes");
				return flashes();
			};
			const [answers] = await tab("flash-answers.png");
			assert.deepEqual([answers.at, answers.off, answers.animation], ["answers", 0, "lh-source-arrival 0.65s ease-out"]);
			assert.deepEqual((await tab("flash-thinking.png")).map(flash => [flash.at, flash.off]), [["thinking-field", 0]]);
			await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
			try {
				const [still] = await tab("flash-reduced.png");
				assert.equal(still.animation, "lh-source-arrival 0.65s steps(1)");
			} finally { await page.emulateMediaFeatures([]); }
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await page.keyboard.press("Tab"); await delay(100); await shot("flash-composer.png");
			assert.deepEqual((await flashes()).map(flash => [flash.at, flash.off]), [["composer", 0]]);
		}],
		["digits answer from the real Drawing Pad", async () => {
			await open("/chat/chat_drawn", answer);
			await click('button[aria-label^="Draw"]'); await delay(1500);
			await digitPicks("does nothing while the full-page pad covers the question", false);
			await click("[data-page-widget-pin]"); await delay(1200);
			await digitPicks("with the pad just docked");
			const ink = await (await page.waitForSelector(".drawing-pad-ink", { visible: true })).boundingBox();
			await page.mouse.move(ink.x + 60, ink.y + 200); await page.mouse.down();
			await page.mouse.move(ink.x + 140, ink.y + 260, { steps: 5 }); await page.mouse.up(); await delay(500);
			await digitPicks("after a stroke");
			for (const tool of ["Eraser", "Pen", "Undo"]) {
				await click(`[data-tool="${tool}"] button`);
				await digitPicks(`after the ${tool} button`);
			}
			await click('[data-tool$=" question"] button'); await delay(1500);
			await digitPicks("after showing or hiding the question on the pad");
			await shot("drawing-pad-digits.png");
		}],
		["a message box with text keeps Alt+arrows", async () => {
			await open("/chat/chat_idle", composer);
			await click(composer); await page.keyboard.type("two words");
			await altArrow("Left");
			assert.equal(await inComposer(), true);
			assert.deepEqual(await flashed(), []);
		}],
		["a focused side panel tab leaves Alt+arrows to the panels", async () => {
			await open("/chat/chat_idle", composer);
			await pinPad(); await click("[data-right-panel-tab]");
			await altArrow("Left");
			assert.equal(await focusedPanel(), "main");
		}],
		["returning to a panel does not choose the control, so Enter submits", async () => {
			await open("/chat/chat_question", answer);
			await pinPad(); await click(answer);
			await altArrow("Right"); await altArrow("Left");
			assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), answer), true, "focus is back on the answer");
			await press("Enter");
			sentOnce();
		}],
		["a row the keyboard walked to keeps its ring when Alt+arrows return to it", async () => {
			await open("/chat/chat_question", answer);
			await clickTranscript(); await press("Tab");
			assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), answer), true, "Tab reaches the rows");
			const look = () => page.$eval(answer, node => {
				const style = getComputedStyle(node);
				return { ring: node.matches(":focus-visible:not([data-lh-mouse-focus])"), style: [style.boxShadow, style.outlineStyle, style.outlineColor, style.backgroundColor, style.borderColor].join(" | ") };
			});
			const walked = await look();
			assert.equal(walked.ring, true, "a walked row shows its ring");
			await altArrow("Left");
			assert.equal(await focusedPanel(), "sidebar");
			await altArrow("Right"); await delay(500);
			assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), answer), true, "focus is back on the row");
			assert.deepEqual(await look(), walked, "the same ring as before");
			if (process.env.LH_KEYBOARD_SMOKE_SHOTS) await page.screenshot({ path: path.join(process.env.LH_KEYBOARD_SMOKE_SHOTS, "row-ring.png") });
			await press("Enter");
			assert.deepEqual(sends, [], "Enter presses the ringed row and submits nothing");
			assert.equal(await page.$eval(answer, row => row.getAttribute("aria-checked")), "true", "the row is picked");
		}],
		["a full-page view takes panel focus and keeps the draft behind it unsent", async () => {
			await open("/chat/chat_idle", composer);
			await click(composer); await page.keyboard.type("hello");
			await openCover();
			await press("Enter");
			await altArrow("Left");
			assert.equal(await focusedPanel(), "sidebar");
			await altArrow("Right");
			assert.equal(await inCover(), true, "focus moves into the view, not behind it");
			await press("Enter");
			assert.deepEqual(sends, [], "nothing is sent from behind the view");
			await closeCover(); await clickTranscript(); await press("Enter");
			sentOnce();
		}],
		["a full-page view keeps digits and Enter off the question it covers", async () => {
			await open("/chat/chat_question", answer);
			await openCover();
			await press("1"); await press("Enter");
			assert.deepEqual(sends, []);
			await closeCover();
			assert.equal(await page.$$eval(answer, rows => rows.filter(row => row.getAttribute("aria-checked") === "true").length), 0, "the digit picked nothing");
			await press("1"); await press("Enter");
			sentOnce();
		}],
		["Alt+arrows return to a control inside a plugin's shadow root, also beside a full-page view", async () => {
			await open("/chat/chat_idle", composer);
			await pinPad(); await clickShadow("button");
			await altArrow("Left"); await altArrow("Right");
			assert.equal(await shadowFocused("button"), true);
			await altArrow("Left");
			await openCover();
			await altArrow("Right");
			assert.equal(await shadowFocused("button"), true, "beside the view");
		}],
		["Alt+arrows do not return into a shadow root whose tab is in the background", async () => {
			await open("/chat/chat_idle", composer);
			await pinPad(); await page.evaluate(() => window.__openProofOther()); await delay(700); await click("[data-page-widget-pin]");
			await click('[data-right-panel-tab][title="Pad"]'); await clickShadow("button");
			await altArrow("Left");
			await page.evaluate(() => window.__openProofOther()); await delay(700);
			await altArrow("Right");
			assert.equal(await focusedPanel(), "side", "focus reaches the panel that flashes");
			assert.equal(await shadowFocused("button"), false);
			assert.deepEqual((await flashed()).at(-1), "side");
		}],
		["shadow-root lists scroll beside a full-page view and inside one", async () => {
			await open("/chat/chat_idle", composer, { "scroll-half-down": "]" });
			await pinPad(); await click(composer); await altArrow("Right"); await press("]");
			assert.equal(await scrolled("list"), 50, "the side panel's shadow list, with no focus in it");
			await page.evaluate(() => window.__openProofList()); await delay(900);
			await clickShadow("button"); await press("]");
			assert.equal(await scrolled("list"), 100, "beside the view");
			await clickShadow("covering"); await press("]");
			assert.equal(await scrolled("covering"), 50, "the view's own list");
		}],
		["the flash shows over a view that covers the column, also the top one of two", async () => {
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await openCover();
			const level = async () => {
				await altArrow("Left"); await flashes();
				await shotFlash("flash-covered.png", "Right");
				const [flash] = await flashes();
				assert.equal(flash.at, "main");
				return flash.z;
			};
			const one = await level(), view = await viewLevel();
			assert.ok(view > 100 && one >= view, `one view: flash ${one}, view ${view}`);
			await page.evaluate(() => window.__openProofList()); await delay(900);
			const two = await level(), top = await viewLevel();
			assert.ok(top > view && two >= top, `two views: flash ${two}, view ${top}`);
			await press("Escape");
			assert.equal(await level(), one, "back to the lower view's level");
		}],
		...["floating window", "full-page view"].map(place => [`a popover opens from a shadow root in a ${place} and is covered with it`, async () => {
			await open("/chat/chat_idle", composer);
			if (place === "floating window") { await openPad(); await clickShadow("padTool"); }
			else { await page.evaluate(() => window.__openProofList()); await delay(900); await clickShadow("viewTool"); }
			await delay(500);
			assert.equal(await popover(), "shown");
			await openCover();
			assert.equal(await popover(), "hidden", "under the newer view");
		}]),
		["the flash stays under a floating window", async () => {
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await openPad();
			const windowLevel = await page.$eval('[data-testid="plugin-floating-window"]', node => Number(getComputedStyle(node.closest("[data-plugin-floating-window]")).zIndex));
			await clickTranscript(); await flashes(); await altArrow("Left");
			const [flash] = await flashes();
			assert.ok(flash.z < windowLevel, `flash ${flash.z}, window ${windowLevel}`);
		}],
		["half a page jumps, and scrolling up stops the transcript following", async () => {
			await open("/chat/chat_idle", composer, { "scroll-half-up": "[", "scroll-half-down": "]" });
			await clickTranscript();
			const start = await top(), half = await transcript("return area.clientHeight / 2");
			await press("[");
			assert.ok(Math.abs(start - await top() - half) <= 2, `moved ${start - await top()}, half a page is ${half}`);
			const up = await top();
			await grow();
			assert.equal(await top(), up, "the transcript stays where it was scrolled to");
			for (let i = 0; i < 4; i++) await press("]");
			assert.ok(await fromBottom() <= 2, "back at the bottom");
			await grow();
			assert.ok(await fromBottom() <= 2, "following again");
		}],
		["a held shortcut scrolls steadily and stops on release", async () => {
			await open("/chat/chat_idle", composer, { "scroll-up": "k" });
			await clickTranscript();
			const start = await top();
			await page.keyboard.down("k"); await delay(600); await page.keyboard.up("k");
			const released = await top();
			await delay(500);
			assert.equal(await top(), released, "no movement after release");
			assert.ok(start - released > 300 && start - released < 800, `scrolled ${start - released} in about 0.6 s`);
		}],
		["a clicked text field keeps its focus ring", async () => {
			await open("/chat/chat_idle", composer);
			const field = '[data-testid="session-search"]';
			// The ring is a box shadow; an app-wide rule keeps the border colour as it is.
			const ring = () => page.$eval(field, node => getComputedStyle(node).boxShadow);
			const before = await ring();
			await click(field);
			assert.notEqual(await ring(), before);
		}],
		["a clicked answer does not take Enter from the question", async () => {
			await open("/chat/chat_question", answer);
			await click(answer); await press("Enter");
			sentOnce();
		}],
		["a clicked confidence slider does not take Enter", async () => {
			await open("/chat/chat_question", answer);
			await click(answer); await click('[data-testid="confidence-slider"]'); await press("Enter");
			sentOnce();
		}],
		["Enter submits from a plugin window in the side panel", async () => {
			await open("/chat/chat_question", answer);
			await press("1"); await openPad(); await click("[data-page-widget-pin]"); await click("[data-proof-pad]"); await press("Enter");
			sentOnce();
		}],
		["Enter submits from a floating plugin window", async () => {
			await open("/chat/chat_question", answer);
			await press("1"); await openPad(); await click("[data-proof-pad]"); await press("Enter");
			sentOnce();
		}],
		["Enter sends typed text after a click in the transcript", async () => {
			await open("/chat/chat_idle", composer);
			await click(composer); await page.keyboard.type("hello"); await clickTranscript(); await press("Enter");
			sentOnce();
		}],
		["Enter starts a new session after a click outside the message box", async () => {
			await open("/chat/new", composer);
			await click(composer); await page.keyboard.type("hello"); await clickText("h3", "New session"); await press("Enter");
			sentOnce("/api/chats");
		}],
		["a held plugin shortcut repeats only where it asked to, and nowhere else", async () => {
			await open("/chat/chat_idle", composer);
			await openPad(); await click("[data-proof-pad]");
			const ran = () => page.evaluate(() => window.__held.splice(0));
			/** Downs after the first are the keyboard's own repeats. */
			const hold = async (key, times = 3) => { for (let i = 0; i < times; i++) { await page.keyboard.down(key); await delay(150); } };
			await hold("-"); await page.keyboard.up("-");
			assert.deepEqual(await ran(), ["zoom-out", "zoom-out", "zoom-out"]);
			await hold("d"); await page.keyboard.up("d");
			assert.deepEqual(await ran(), ["draw"]);
			await page.keyboard.down("Control"); await hold("=");
			assert.deepEqual(await ran(), ["zoom-in", "zoom-in", "zoom-in"]);
			await page.keyboard.up("Control"); await hold("="); await page.keyboard.up("=");
			assert.deepEqual(await ran(), []);
			await hold("-", 1); await page.focus(composer); await hold("-", 2); await page.keyboard.up("-");
			assert.deepEqual(await ran(), ["zoom-out"]);
			assert.equal(await page.$eval(composer, node => (node.value ?? node.textContent).trim()), "", "the held key types nothing");
		}],
		["typed text goes before the next problem", async () => {
			await open("/chat/chat_between", composer);
			await click(composer); await page.keyboard.type("my own question"); await clickTranscript(); await press("Enter");
			sentOnce();
			assert.match(sends[0].body, /my own question/);
		}],
		["an empty message box moves to the next problem", async () => {
			await open("/chat/chat_between", composer);
			await clickTranscript(); await press("Enter");
			sentOnce();
		}],
		["Enter and digits act in a plugin's teaching, practice and free sessions", async () => {
			await open("/chat/chat_kind_question", answer);
			await clickTranscript(); await digitPicks("in a plugin's lesson"); await press("Enter");
			sentOnce();
			await open("/chat/chat_kind_between", composer);
			await clickTranscript(); await press("Enter");
			sentOnce();
			await open("/chat/chat_kind_free", composer);
			await click(composer); await page.keyboard.type("hello"); await clickTranscript(); await press("Enter");
			sentOnce();
		}],
		["no key answers or sends in a session whose plugin is gone", async () => {
			const notice = '[data-testid="session-kind-unavailable"]';
			await open("/chat/chat_gone_question", answer);
			await page.waitForSelector(notice, { visible: true });
			await clickTranscript(); await press("1"); await press("Enter");
			await click(answer); await press("Enter");
			await press("Tab"); await press("Enter");
			await click('[data-testid="thinking-field"] [data-file-path-input]'); await page.keyboard.type("my reason"); await press("Enter");
			assert.deepEqual(sends, []);
			const field = '[data-testid="practice-thinking-field"] [data-file-path-input]';
			await open("/chat/chat_gone_problem", field);
			await page.waitForSelector(notice, { visible: true });
			await click(field); await page.keyboard.type("my answer"); await press("Enter");
			await clickTranscript(); await press("Enter");
			assert.deepEqual(sends, []);
		}],
		["a plugin record's view on home takes Enter, scrolling and panel moves", async () => {
			const openLog = async keymap => {
				await open("/", composer, keymap);
				await click('[data-testid="home-record-switcher"]'); await click('[data-testid="home-record-kbd-kinds:log"]');
				await page.waitForSelector('[data-proof-log="First"]', { visible: true });
				sends.length = 0;
			};
			await openLog({ "scroll-half-down": "]" });
			await click(composer); await page.keyboard.type("hello");
			await click('[data-proof-log="First"]'); await press("j"); await press("Enter");
			assert.equal(await page.evaluate(() => window.__logPresses), 1, "Enter presses the button the plugin's key moved to");
			assert.deepEqual(sends, []);
			await clickText("p", "Log entries"); await press("]");
			assert.ok(await page.$eval('[data-testid="home-record-view"] [data-plugin-view-scroll]', area => area.scrollTop) > 0, "the view scrolls");
			await altArrow("Left");
			assert.equal(await focusedPanel(), "sidebar");
			await altArrow("Right");
			assert.equal(await focusedPanel(), "main");
			await press("Enter");
			sentOnce("/api/chats");
		}],
		["Enter after closing a clicked-open Settings submits instead of reopening it", async () => {
			await open("/chat/chat_question", answer);
			await click(answer); await click('[data-testid="settings-entry"]'); await press("Escape");
			assert.equal(await settingsOpen(), false, "Escape closes Settings");
			await press("Enter");
			assert.equal(await settingsOpen(), false, "Enter does not reopen Settings");
			sentOnce();
		}],
	];
	const failed = [];
	for (const [name, run] of cases) {
		try { await run(); console.log(`PASS ${name}`); }
		catch (error) { failed.push(name); console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`); }
	}
	assert.deepEqual(failed, []);
} catch (error) {
	console.error(logs.slice(-2000));
	throw error;
} finally {
	await cleanup();
}

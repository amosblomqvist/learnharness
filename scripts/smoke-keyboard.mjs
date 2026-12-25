/** Keyless browser proof that Enter runs the page's main action, and that the
 * panel focus, scroll and held plugin shortcuts work. Real Chrome is needed: it
 * turns :focus-visible on during the Enter keydown, and has real focus, layout,
 * scrolling and key repeat, which linkedom cannot show. No model calls, real profile or external browser traffic.
 * Typed text only sends with a model connected, so a keyless custom provider on
 * loopback stands in for one.
 * CHROME_PATH must name a Chrome for Testing or Chromium binary.
 * Set LH_KEYBOARD_SMOKE_PORT to use a specific loopback port, and
 * LH_KEYBOARD_SMOKE_SHOTS to an existing folder to keep a picture of the
 * focused-panel outline. */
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
	const chat = (id, kind, messages) => fs.writeFileSync(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, title: id, kind, createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 }, ...messages,
	] }));
	fs.mkdirSync(path.join(data, "chats"), { recursive: true });
	chat("chat_question", "teach", [assistant("a", [{ type: "text", text: lesson }, { type: "toolCall", id: "q1", name: "probe", arguments: { question: "What is one plus one?", options: [{ value: "two", label: "2" }, { value: "three", label: "3" }], correctAnswer: "two", explanation: "Two." } }], "toolUse")]);
	chat("chat_idle", "teach", [assistant("a", [{ type: "text", text: lesson }], "stop")]);
	chat("chat_between", "practice", [
		call("p1", "problem", { statement: "What is one plus one?", modelSolution: "Two." }), result("p1", "problem"),
		call("c1", "conclude", { outcome: "solved", verdict: "Correct." }), result("c1", "conclude"),
		assistant("a", [{ type: "text", text: lesson }], "stop"),
	]);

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
	fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { "keyboard-proof": true }, communityEnabled: true }));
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
		const handle = await page.waitForFunction((tag, text) => [...document.querySelectorAll(tag)].find(node => node.textContent.trim() === text), {}, tag, text);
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
	/** The outline's level over the column, and the highest full-page view's. */
	const outlineLevels = () => page.evaluate(() => {
		const ranks = [...document.querySelectorAll("[data-page-surface-frame]")].map(frame => {
			// A view's rank is on whichever box around its frame sets one.
			let rank = 0;
			for (let node = frame; node && node.dataset.lhPanel !== "main"; node = node.parentElement) rank = Math.max(rank, Number(getComputedStyle(node).zIndex) || 0);
			return rank;
		});
		return { outline: Number(getComputedStyle(document.querySelector('[data-lh-panel="main"]'), "::after").zIndex), view: Math.max(0, ...ranks), views: ranks.length };
	});
	const aroundColumn = async (views, when) => {
		const levels = await outlineLevels();
		assert.ok(levels.views === views && levels.view > 100 && levels.outline >= levels.view, `${when}: ${JSON.stringify(levels)}`);
	};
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
	const outlined = () => page.evaluate(() => [...document.querySelectorAll("[data-lh-panel]")]
		// The outline is a pseudo-element; its border style reads "solid" even when absent.
		.filter(panel => getComputedStyle(panel, "::after").content !== "none").map(panel => panel.dataset.lhPanel));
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
			assert.deepEqual(await outlined(), ["side"]);
			if (process.env.LH_KEYBOARD_SMOKE_SHOTS) await page.screenshot({ path: path.join(process.env.LH_KEYBOARD_SMOKE_SHOTS, "panel-side.png") });
			const address = page.url();
			await altArrow("Right");
			assert.equal(await focusedPanel(), "side", "the outer panel stays");
			await altArrow("Left");
			assert.equal(await inComposer(), true, "focus returns to the message box");
			assert.deepEqual(await outlined(), ["main"]);
			if (process.env.LH_KEYBOARD_SMOKE_SHOTS) await page.screenshot({ path: path.join(process.env.LH_KEYBOARD_SMOKE_SHOTS, "panel-main.png") });
			await altArrow("Left");
			assert.equal(await focusedPanel(), "sidebar");
			assert.deepEqual(await outlined(), ["sidebar"]);
			if (process.env.LH_KEYBOARD_SMOKE_SHOTS) await page.screenshot({ path: path.join(process.env.LH_KEYBOARD_SMOKE_SHOTS, "panel-sidebar.png") });
			await altArrow("Right");
			assert.equal(await focusedPanel(), "main");
			assert.equal(page.url(), address, "the browser did not navigate");
		}],
		["a message box with text keeps Alt+arrows", async () => {
			await open("/chat/chat_idle", composer);
			await click(composer); await page.keyboard.type("two words");
			await altArrow("Left");
			assert.equal(await inComposer(), true);
			assert.deepEqual(await outlined(), []);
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
			assert.equal(await focusedPanel(), "side", "focus reaches the panel with the outline");
			assert.equal(await shadowFocused("button"), false);
			assert.deepEqual(await outlined(), ["side"]);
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
		["the outline goes around a column covered by a view, under a dialog", async () => {
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await openCover();
			await altArrow("Left"); await altArrow("Right");
			assert.deepEqual(await outlined(), ["main"]);
			await aroundColumn(1, "one view");
			await shot("panel-covered.png");
			await page.keyboard.down("Meta"); await page.keyboard.press("Comma"); await page.keyboard.up("Meta"); await delay(900);
			assert.equal(!!await settingsOpen(), true, "Settings opens");
			const under = await page.evaluate(() => ({
				dialog: Number(getComputedStyle(document.querySelector('[role="dialog"][data-interaction-layer]')).zIndex),
				outline: Number(getComputedStyle(document.querySelector('[data-lh-panel="main"]'), "::after").zIndex) || 0,
			}));
			await shot("panel-covered-dialog.png");
			assert.ok(under.dialog > under.outline, JSON.stringify(under));
			await press("Escape");
			assert.equal(await settingsOpen(), false, "Settings closes");
			assert.deepEqual(await outlined(), ["main"]);
			await aroundColumn(1, "after the dialog");
		}],
		["the outline stays around the column when the top one of two views closes", async () => {
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await openCover(); await page.evaluate(() => window.__openProofList()); await delay(900);
			await altArrow("Left"); await altArrow("Right");
			await aroundColumn(2, "two views");
			await press("Escape");
			await aroundColumn(1, "one left");
			await shot("panel-covered-after-escape.png");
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
		["a floating window over a covered column", async () => {
			await open("/chat/chat_idle", composer);
			await clickTranscript(); await openCover(); await openPad();
			const hit = () => page.$eval('[data-testid="plugin-floating-window"]', node => {
				const box = node.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + 20);
				return { visible: node.contains(top), z: getComputedStyle(node.closest("[data-plugin-floating-window]")).zIndex };
			});
			const before = await hit();
			await altArrow("Left"); await altArrow("Right");
			await shot("panel-covered-window.png");
			console.log(`  floating window over the view: ${JSON.stringify(before)}, outline ${await page.$eval('[data-lh-panel="main"]', node => getComputedStyle(node, "::after").zIndex)}`);
			assert.equal(before.visible, false, "the view paints over floating windows, so the outline covers none");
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

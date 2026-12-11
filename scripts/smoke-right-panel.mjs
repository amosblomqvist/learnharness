/** Keyless browser proof of real sibling layout and native/plugin coexistence.
 * First run plugins:build-core and build plugins/ui-showcase. No model calls,
 * real profile, external browser traffic, or microphone capture. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

if (process.platform === "win32") throw new Error("Right-panel smoke requires POSIX owned process groups");
const root = path.resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to a local Chrome/Chromium binary");
assert.ok(fs.existsSync(path.join(root, "plugins/ui-showcase/dist/manifest.json")), "Build plugins/ui-showcase first");
assert.ok(fs.existsSync(path.join(root, "core-plugins")), "Run npm run plugins:build-core first");
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lh-right-panel-"));
let server, browser, logs = "", startupError;
try {
	const data = path.join(home, "data"), auth = path.join(home, "auth.json");
	fs.mkdirSync(path.join(data, "chats"), { recursive: true });
	fs.mkdirSync(path.join(data, "plugins/ui-showcase"), { recursive: true });
	fs.cpSync(path.join(root, "plugins/ui-showcase/dist"), path.join(data, "plugins/ui-showcase/dist"), { recursive: true });
	// A second test-only owner lets us launch a panel in New Draft (no top bar).
	const fixtureDir = path.join(data, "plugins/panel-proof/dist");
	fs.mkdirSync(fixtureDir, { recursive: true });
	fs.writeFileSync(path.join(fixtureDir, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "panel-proof", name: "Panel proof", version: "0.1.0", minAppVersion: "0.4.1", main: "main.js" }));
	fs.writeFileSync(path.join(fixtureDir, "main.js"), `export function activate(ctx) {
  let count=0;
  ctx.registerAction({id:'open',name:'Panel proof',run(){const n=++count;ctx.ui.openSidePanel({title:'Proof '+n+' — long reference title',content(container){const input=document.createElement('input');input.setAttribute('aria-label','Proof draft '+n);container.append(input)}},{signal:ctx.signal})}});
  ctx.placeAction({id:'open',actionId:'open',location:'sidebar'});
  ctx.registerAction({id:'cover',name:'Panel proof cover',run(){ctx.ui.openSurface({title:'Panel proof cover',content(container){container.textContent='Synthetic main cover'}},{signal:ctx.signal})}});
  ctx.placeAction({id:'cover',actionId:'cover',location:'sidebar'});
}`);
	fs.writeFileSync(auth, "{}");
	fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { "ui-showcase": true, "panel-proof": true }, communityEnabled: true }));
	fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ version: 1, graph: { rendering: true } }));
	const at = "2026-11-01T00:00:00.000Z";
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	for (const [id, kind] of [["chat_panel_teach", "teach"], ["chat_panel_practice", "practice"]]) {
		fs.writeFileSync(path.join(data, "chats", id + ".json"), JSON.stringify({ version: 1, id, title: `Panel ${kind}`, kind, createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
			{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
			{ id: "a", role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, content: [{ type: "text", text: "Synthetic explanation with a native Side Question entry." }], stopReason: "stop", timestamp: 2 },
		] }));
	}
	fs.writeFileSync(path.join(data, "chats/chat_panel_question.json"), JSON.stringify({ version: 1, id: "chat_panel_question", title: "Panel question", kind: "teach", createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
		{ id: "u", role: "user", content: "Synthetic question", timestamp: 1 },
		{ id: "a", role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, stopReason: "toolUse", timestamp: 2, content: [{ type: "toolCall", id: "probe_panel", name: "probe", arguments: { question: "What is one plus one?", options: [{ value: "two", label: "2" }, { value: "three", label: "3" }], correctAnswer: "two", explanation: "One plus one is two." } }] },
	] }));
	// Dedicated cramped-session fixtures carry a real completed plan tool
	// turn as well as phase/action chrome (the earlier native tests retain
	// their original, minimal transcript).
	const plan = { nodes: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }], edges: [{ from: 'a', to: 'b' }], version: 1 };
	for (const id of ['chat_panel_teach', 'chat_panel_practice', 'chat_panel_question']) {
		const chat = JSON.parse(fs.readFileSync(path.join(data, 'chats', `${id}.json`), 'utf8'));
		chat.id = `${id}_plan`; chat.title += ' with plan'; chat.tree = plan;
		chat.messages.splice(1, 0,
			{ id: 'm_plan', role: 'assistant', api: 'openai-completions', provider: 'custom', model: 'synthetic', usage, content: [{ type: 'toolCall', id: 'call_plan', name: 'plan_init', arguments: { tree: plan } }], stopReason: 'toolUse', timestamp: 1 },
			{ id: 'r_plan', role: 'toolResult', toolCallId: 'call_plan', toolName: 'plan_init', content: [{ type: 'text', text: 'ok' }], details: { ok: true, tree: plan }, isError: false, timestamp: 1 });
		fs.writeFileSync(path.join(data, 'chats', `${chat.id}.json`), JSON.stringify(chat));
	}
	const require = createRequire(import.meta.url);
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
	fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
	const listener = net.createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
	const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
	const origin = `http://127.0.0.1:${port}`;
	const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	server.on("error", error => { startupError = error; });
	server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
	const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
	const deadline = Date.now() + 60_000;
	while (!logs.includes("Ready in")) { if (startupError) throw startupError; if (server.exitCode !== null || Date.now() > deadline) throw new Error("Development server did not start"); await delay(100); }
	browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(home, "browser"), env, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"] });
	const page = await browser.newPage(); page.setDefaultTimeout(30_000);
	await page.setViewport({ width: 1440, height: 900 });
	const errors = [], forbidden = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.exposeFunction("__panelMicTripwire", () => forbidden.push("microphone"));
	await page.evaluateOnNewDocument(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { await window.__panelMicTripwire(); throw new Error("No microphone in this test"); }; });
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = new URL(request.url());
		if (url.origin !== origin) return request.abort();
		if (request.method() === "POST" && /\/api\/(chat|chats\/[^/]+\/side-chats|stt)/.test(url.pathname)) { forbidden.push(url.pathname); return request.abort(); }
		return request.continue();
	});
	const visible = selector => page.waitForSelector(selector, { visible: true });
	const click = async selector => { await visible(selector); await page.click(selector); };
	const goto = route => page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const panel = "[data-right-panel]:not([hidden])", action = '[aria-label="UI Showcase panel"]', helper = '[data-testid="side-thread-input"]';
	const selectOther = () => page.$eval('[role="tab"][aria-selected="false"]', element => element.click());
	const settleMotion = () => page.waitForFunction(() => !document.querySelector('[data-right-panel][data-right-panel-motion]'));
	const tabChord = async (...modifiers) => {
		for (const modifier of modifiers) await page.keyboard.down(modifier);
		try { await page.keyboard.press("Tab"); }
		finally { for (const modifier of modifiers.reverse()) await page.keyboard.up(modifier); }
	};
	const bounds = () => page.evaluate(() => {
		const panel = document.querySelector("[data-right-panel]:not([hidden])"), body = panel.parentElement;
		const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
		const main = [...body.children].find(element => element !== panel && !element.hasAttribute("data-session-surface-region") && !element.hasAttribute("data-right-panel-wco-probe") && getComputedStyle(element).position !== "fixed");
		return { panel: rect(panel), main: rect(main), body: rect(body), scroll: document.documentElement.scrollWidth, viewport: innerWidth };
	});
	const check = async label => {
		await visible(panel); await settleMotion(); await delay(150);
		const b = await bounds();
		assert.ok(Math.abs(b.main.right - b.panel.left) < 2, `${label}: adjacent real siblings ${JSON.stringify(b)}`);
		assert.ok(Math.abs(b.body.right - b.panel.right) < 2);
		assert.equal(b.panel.top, b.main.top, `${label}: full-height sibling starts at main chrome`);
		assert.equal(b.panel.bottom, b.main.bottom, `${label}: full-height sibling ends at main bottom`);
		assert.ok(b.panel.width > 0 && b.main.width > 0);
		assert.equal(b.scroll, b.viewport, `${label}: no document overflow`);
		console.log(label, b.panel.width, b.main.width);
		return b.panel.width;
	};
	// Synthetic renderer-side WCO rectangle, not a real Windows/Linux window.
	// Chromium env lengths are already CSS pixels, including browser zoom.
	const syntheticWco = width => page.evaluate(width => {
		document.documentElement.classList.toggle('lh-electron', width > 0);
		if (width) document.documentElement.style.setProperty('--lh-wco-right', `${width}px`);
		else document.documentElement.style.removeProperty('--lh-wco-right');
	}, width);
	const assertPanelChromeClear = async (overlay, selectors) => {
		for (const selector of selectors) {
			await page.$eval(selector, node => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
			await page.hover(selector); await delay(220);
			assert.ok(await page.$eval(selector, (node, width) => {
				const r = node.getBoundingClientRect(), p = document.querySelector('[data-right-panel]').getBoundingClientRect();
				return r.left >= p.left + 4 && r.right <= innerWidth - width + 0.5 && r.width > 0 && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
			}, overlay), `${selector} must be reachable between splitter and WCO`);
		}
	};
	const assertRevealClear = async (overlay, graph = false) => {
		await settleMotion();
		const result = await page.$eval('[data-right-panel-reveal]', (button, width, graph) => {
			const r = button.getBoundingClientRect();
			const rail = document.querySelector('[data-graph-right-chrome]')?.getBoundingClientRect();
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			const header = button.closest('header')?.getBoundingClientRect();
			return { ok: r.width > 0 && r.left >= 0 && r.right <= innerWidth - width && header && header.left >= 0 && header.right <= innerWidth + 0.5 && (!graph || (rail && rail.right < r.left)) && button.contains(hit), rect: r.toJSON(), header: header?.toJSON(), hit: hit?.outerHTML?.slice(0, 250), viewport: innerWidth, ancestors: (() => { const values = []; for(let e = button.closest('header'); e; e = e.parentElement) { const s = getComputedStyle(e); values.push({ cls: e.className, rect: e.getBoundingClientRect().toJSON(), width: s.width, minWidth: s.minWidth, maxWidth: s.maxWidth, display: s.display, flex: s.flex, paddingRight: s.paddingRight, boxSizing: s.boxSizing }); } return values; })() };
		}, overlay, graph);
		assert.ok(result.ok, `reveal hit and full header must clear synthetic native controls: ${JSON.stringify(result)}`);
	};
	// Native question still owns its own selection and rail, while real Showcase
	// controls inside the companion own their focused keys.
	await goto("/chat/chat_panel_question"); await visible(action);
	const dock = '[data-testid="question-dock"]';
	await click(`${dock} [data-kbdrow="0"]`);
	const nativeQuestionState = () => page.$eval(dock, root => ({ checked: [...root.querySelectorAll('[role="radio"]')].map(node => node.getAttribute('aria-checked')), rail: root.querySelector('[data-testid="confidence-slider"]')?.getAttribute('aria-valuetext') }));
	const nativeBefore = await nativeQuestionState();
	assert.equal(await page.$eval(`${dock} [data-kbdrow="0"] kbd`, e => e.textContent), "1", "native numeric hint preserved");
	assert.equal(await page.$eval(`${dock} [data-kbdrow="1"] kbd`, e => e.textContent), "2");
	await click(action);
	const activeEntry = "[data-right-panel-entry]:not([hidden])";
	const panelControl = id => `${activeEntry} [data-example="${id}"]`;
	const panelState = () => page.$eval(`${activeEntry} [data-state="panel-controls"]`, node => JSON.parse(node.textContent));
	await click(`${panelControl('panel-focus')} button`);
	assert.equal(await page.evaluate(() => document.activeElement.dataset.pluginChoice), "a");
	const panelBefore = await panelState();
	assert.equal(await page.$eval(panelControl('panel-options'), root => root.querySelectorAll('kbd').length), 0, "no native numeric hints on plugin choices");
	await page.keyboard.press("2");
	assert.deepEqual(await panelState(), panelBefore, "plugin choices do not acquire native digit selection");
	assert.deepEqual(await nativeQuestionState(), nativeBefore, "focused plugin digits never select a main question");
	await page.keyboard.press("ArrowDown");
	assert.equal(await page.evaluate(() => document.activeElement.dataset.pluginChoice), "b");
	await page.keyboard.press("Space");
	await page.focus(`${panelControl('panel-toggle')} [role="switch"]`); await page.keyboard.press("Space");
	await page.focus(`${panelControl('panel-confidence')} input`); await page.keyboard.press("ArrowRight");
	assert.deepEqual(await panelState(), { checked: true, selected: ["b"], confidence: 70 });
	assert.deepEqual(await nativeQuestionState(), nativeBefore, "panel keys leave the native question's answer and rail untouched");
	await page.focus(`${dock} [data-kbdrow="0"]`); await page.keyboard.press("ArrowRight");
	assert.notDeepEqual(await nativeQuestionState(), nativeBefore, "native rail still owns arrows when the native question is focused beside the panel");
	await page.keyboard.press("2");
	assert.equal(await page.$eval(`${dock} [data-kbdrow="1"]`, row => row.getAttribute('aria-checked')), "true", "native number selection remains available beside the panel");
	assert.deepEqual(await panelState(), { checked: true, selected: ["b"], confidence: 70 }, "native keys leave the panel's controlled values untouched");
	// The cover actually paints only the main body; panel-origin traversal and
	// Escape remain local even with a main view registered in the global stack.
	await click('[aria-label="UI Showcase surface"]');
	const cover = '[data-plugin-session-surface-frame][aria-label="UI Showcase surface"]';
	await visible(cover);
	assert.ok(await page.$eval(cover, e => {
		const r = e.getBoundingClientRect(), p = document.querySelector('[data-right-panel]').getBoundingClientRect();
		return Math.abs(r.right - p.left) < 2 && r.top > p.top;
	}), 'main cover ends at panel edge below main chrome');
	await page.focus(`${panelControl('panel-toggle')} [role="switch"]`); await page.keyboard.press('Space');
	assert.equal((await panelState()).checked, false);
	await page.keyboard.press('Tab');
	assert.ok(await page.evaluate(() => !!document.activeElement.closest('[data-right-panel]')), 'Tab remains inside active panel beside main cover');
	await page.keyboard.press('Escape'); await page.waitForSelector(panel, { hidden: true });
	assert.ok(await page.$(cover), 'panel Escape cannot close main cover');
	await click(`${cover} [aria-label="Close"]`); await page.waitForSelector(cover, { hidden: true });
	console.log("Native question and real panel controls own their local keys independently");
	await goto("/chat/chat_panel_teach"); await visible(action);
	await click('[data-testid="side-conversation-button"]'); await visible(helper); await page.type(helper, "Native retained draft");
	await click('[aria-label="Dock side conversation"]'); await visible('[data-testid="side-thread-panel"]');
	assert.equal(await check("Native-only split"), 352);
	assert.equal(await page.$eval('[data-right-panel-header]', e => e.getBoundingClientRect().height), 60);
	assert.equal(await page.$eval('[aria-label="Hide right panel"]', e => e.getBoundingClientRect().height), 36);
	assert.equal(await page.$eval('[data-right-panel-header] [role="tab"]', e => e.textContent), 'Side question');
	assert.equal(await page.$('[data-testid="side-thread-panel"] [data-testid="side-thread-header"]'), null);
	assert.equal(await page.$eval(helper, e => e.value), "Native retained draft");
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	assert.ok(await page.$eval('[data-right-panel]', e => e.hasAttribute('data-right-panel-motion') && e.inert && e.hidden && getComputedStyle(e).transitionDuration.includes('0.2s')));
	assert.deepEqual(await page.evaluate(() => {
		const timing = selector => getComputedStyle(document.querySelector(selector)).transitionTimingFunction;
		return [timing('aside.sidebar-motion'), timing('[data-right-panel]'), timing('[data-right-panel-reveal]')];
	}), Array(3).fill('cubic-bezier(0.4, 0, 0.2, 1)'), 'explicit motion uses the left sidebar easing on pane and reveal');
	await page.waitForFunction(() => { const w = document.querySelector('[data-right-panel]').getBoundingClientRect().width; return w > 1 && w < 352; });
	await settleMotion();
	assert.equal(await page.$eval('[data-right-panel]', e => e.getBoundingClientRect().width + parseFloat(getComputedStyle(e).marginLeft)), 0);
	assert.equal(await page.$eval(helper, e => e.value), 'Native retained draft');
	await click('[aria-label="Show right panel"]'); await visible(helper);
	assert.ok(await page.$eval('[data-right-panel]', e => e.hasAttribute('data-right-panel-motion') && !e.inert && !e.hidden));
	await page.waitForFunction(() => { const w = document.querySelector('[data-right-panel]').getBoundingClientRect().width; return w > 1 && w < 352; });
	await settleMotion();
	await click(action); await check("Native/plugin coexistence");
	assert.equal(await page.$eval('[data-right-panel-header]', e => e.getBoundingClientRect().height), 60);
	assert.equal(await page.$eval(helper, e => e.closest("[data-right-panel-entry]").hidden), true);
	const focusMenu = async () => {
		await page.$eval(activeEntry, root => [...root.querySelectorAll("button")].find(button => button.textContent === "Open menu (down)").click());
		await visible('[role="menuitem"]'); await page.focus('[role="menuitem"]');
	};
	const assertPanelFocus = async label => {
		await page.waitForSelector('[role="menu"]', { hidden: true });
		await page.waitForFunction(() => document.querySelector("[data-right-panel-entry]:not([hidden])")?.contains(document.activeElement));
		console.log(label, "focus retained in active panel");
	};
	// Programmatic clicks mimic an asynchronous action without first taking
	// focus away from the retiring portal (ordinary pointer clicks would).
	await focusMenu(); await page.$eval(action, e => e.click()); await assertPanelFocus("Open tab from popup focus");
	const activeId = await page.$eval('[role="tab"][aria-selected="true"]', e => e.dataset.rightPanelTab);
	const inactiveReaderClose = await page.evaluate(() => {
		const tab = [...document.querySelectorAll('[role="tab"][aria-selected="false"]')].find(e => e.textContent === 'Showcase reader');
		return `[data-right-panel-tab-close="${tab.dataset.rightPanelTab}"]`;
	});
	await page.hover(inactiveReaderClose); await click(inactiveReaderClose);
	assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', e => e.dataset.rightPanelTab), activeId, 'closing an inactive tab leaves active selection unchanged');
	await focusMenu(); await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent === "Side question").click());
	await assertPanelFocus("Select tab from popup focus");
	await selectOther(); await focusMenu(); await page.$eval('[aria-label="Close Showcase reader"]', e => e.click());
	await assertPanelFocus("Close tab from popup focus"); await click(action);
	await focusMenu(); await page.$eval('[aria-label="Hide right panel"]', e => e.click());
	await page.waitForSelector(panel, { hidden: true });
	await page.waitForSelector('[role="menu"]', { hidden: true });
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Show right panel');
	await click('[aria-label="Show right panel"]'); await check('Revealed split');
	assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', e => e.textContent), 'Showcase reader');
	assert.equal(await page.$eval(helper, e => e.value), 'Native retained draft');
	await page.focus('[aria-label="Resize right panel"]');
	await page.keyboard.press("Tab");
	assert.ok(await page.evaluate(() => document.activeElement.closest('[data-right-panel-header]') !== null), "forward traversal wraps locally");
	await tabChord("Shift");
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Resize right panel", "backward traversal wraps locally");
	await page.focus('[role="tab"][aria-selected="true"]');
	await tabChord("Control"); await visible(helper);
	assert.equal(await page.$eval(helper, e => e.value), "Native retained draft");
	assert.equal(await page.evaluate(() => document.activeElement.textContent), "Side question");
	await tabChord("Control", "Shift");
	await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Showcase reader");
	assert.equal(await page.evaluate(() => document.activeElement.textContent), "Showcase reader");
	await page.focus(`${panelControl('panel-toggle')} [role="switch"]`); await page.keyboard.press("Space");
	await tabChord("Control"); await visible(helper);
	assert.equal(await page.$eval('[data-example="panel-toggle"] button', e => { e.focus(); return e === document.activeElement; }), false, "hidden tab cannot be focused by DOM focus either");
	await tabChord("Control", "Shift");
	await visible(`${panelControl('panel-toggle')} [role="switch"]`);
	assert.equal((await panelState()).checked, true, "switching tabs retains widget state");
	const separator = await page.$eval('[aria-label="Resize right panel"]', e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + 100]; });
	await page.mouse.move(...separator); await page.mouse.down(); await page.mouse.move(separator[0] - 140, separator[1], { steps: 8 }); await page.mouse.up();
	const desired = await check("Dragged split"); assert.ok(desired > 450);
	await page.setViewport({ width: 640, height: 750 }); await check("Narrow split");
	await page.setViewport({ width: 1440, height: 900 }); await delay(500);
	assert.ok(Math.abs((await bounds()).panel.width - desired) < 2, "Temporary clamp never overwrites remembered width");
	await page.setViewport({ width: 928, height: 750 }); await syntheticWco(184);
	assert.ok(await check('Synthetic WCO multi-tab split') >= 408, 'WCO minimum takes precedence over ordinary narrow ratio');
	await assertPanelChromeClear(184, ['[aria-label="Hide right panel"]', '[aria-label="Close Showcase reader"]', '[aria-label="Close side conversation"]']);
	await click('[aria-label="Close Showcase reader"]');
	assert.ok(await check('Synthetic WCO native-only split') >= 408);
	await assertPanelChromeClear(184, ['[aria-label="Float side conversation"]', '[aria-label="Hide right panel"]', '[aria-label="Close side conversation"]']);
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 }); await click(action); await selectOther(); await click('[aria-label="Float side conversation"]'); await visible('[data-testid="side-thread-popover"]');
	assert.equal(await page.$eval(helper, e => e.value), "Native retained draft");
	await click('[aria-label="Close side conversation"]'); await page.waitForSelector('[data-testid="side-thread-popover"]', { hidden: true });
	await click('[aria-label="UI Showcase"]'); await page.waitForFunction(() => location.pathname.includes("/plugins/ui-showcase/gallery"));
	await page.waitForSelector(panel, { hidden: true }); await click(action);
	assert.ok(Math.abs(await check("Plugin view split") - desired) < 2);
	assert.equal(await page.$eval('[data-right-panel-header]', e => e.getBoundingClientRect().height), 60, 'single plugin panel uses shared header');
	assert.equal(await page.$eval('[data-right-panel-header] [role="tab"]', e => e.textContent), 'Showcase reader');
	await page.setViewport({ width: 928, height: 750 }); await syntheticWco(184);
	assert.ok(await check('Synthetic WCO plugin-only split') >= 408);
	await assertPanelChromeClear(184, ['[aria-label="Hide right panel"]', '[aria-label="Close Showcase reader"]']);
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	await click('[aria-label="Show right panel"]'); await check('Plugin view reveal');
	await click('[aria-label="Close Showcase reader"]'); await page.waitForSelector(panel, { hidden: true });
	assert.ok(await page.$eval('[data-right-panel]', e => !e.hasAttribute('data-right-panel-motion') && e.getBoundingClientRect().width === 0), 'last X close is immediate');
	assert.equal(await page.$eval('[aria-label="Show right panel"]', e => e.hidden), true);
	await click('a[href="/"]'); await page.waitForFunction(() => location.pathname === "/"); await click(action); await check("Graph split");
	await syntheticWco(138);
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	await assertRevealClear(138, true);
	await click('[aria-label="Show right panel"]'); await check('Graph reveal'); await syntheticWco(0);
	await goto("/chat/chat_panel_practice"); await click(action); await check("Practice split");
	await goto("/chat/new"); await click('[aria-label="Panel proof"]'); await check("New draft split");
	await syntheticWco(138);
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	await assertRevealClear(138);
	await click('[aria-label="Show right panel"]'); await check('New draft reveal'); await syntheticWco(0);
	// Many actual plugin mounts at normal and cramped panel widths. Tab
	// hover changes label truncation, not the allocated outer rectangles.
	await goto('/chat/chat_panel_teach'); await visible(action);
	await click('[data-testid="side-conversation-button"]'); await click('[aria-label="Dock side conversation"]'); await visible(panel);
	for (let n = 0; n < 4; n++) await click('[aria-label="Panel proof"]');
	await check('Many panel tabs');
	const slot = '[data-right-panel-tab-slot]:not([hidden])';
	const tabRects = () => page.$$eval(slot, nodes => nodes.map(node => ({ id: node.dataset.rightPanelTabSlot, x: node.getBoundingClientRect().x, width: node.getBoundingClientRect().width })));
	const inactiveTab = '[data-right-panel-tab-slot]:not([hidden]):has([role="tab"][aria-selected="false"][title*="reference"])';
	await page.mouse.move(5, 500);
	await delay(220);
	const beforeHover = await tabRects();
	const labelWidth = () => page.$eval(`${inactiveTab} [role="tab"] > span`, node => node.getBoundingClientRect().width);
	const beforeLabel = await labelWidth();
	assert.equal(await page.$eval(`${inactiveTab} [data-right-panel-tab-close]`, node => getComputedStyle(node).opacity), '0');
	await page.hover(inactiveTab); await delay(220);
	assert.deepEqual(await tabRects(), beforeHover, 'hover X never changes tab allocation');
	assert.equal(await page.$eval(`${inactiveTab} [data-right-panel-tab-close]`, node => getComputedStyle(node).opacity), '1');
	assert.ok((await labelWidth()) < beforeLabel, 'cramped label truncates beneath appearing X');
	assert.equal(await page.$eval(`${inactiveTab} [role="tab"] > span`, n => getComputedStyle(n).textOverflow), 'ellipsis');
	const activeTab = '[role="tab"][aria-selected="true"]';
	const activeTitle = () => page.$eval(activeTab, n => n.textContent);
	const retainedTitle = await activeTitle();
	await page.focus(`${activeEntry} input`); await page.keyboard.type('Retained overflow draft');
	await page.setViewport({ width: 640, height: 750 }); assert.equal(await check('Browser 352px frame with native and many plugin tabs'), 224);
	assert.ok(await page.$eval('[data-page-frame]', e => e.clientWidth === 352));
	await page.focus(activeTab); await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === 'Side question');
	assert.equal(await page.$eval('[data-right-panel-tab-strip]', n => n.scrollWidth), await page.$eval('[data-right-panel-tab-strip]', n => n.clientWidth));
	await page.setViewport({ width: 928, height: 750 }); await syntheticWco(137); await check('WCO 137px with native + overflow');
	const more = '[data-right-panel-more]', moreMenu = '[data-testid="right-panel-more-menu"]';
	await assertPanelChromeClear(137, ['[aria-label="Hide right panel"]', '[aria-label="Close side conversation"]', '[aria-label="Float side conversation"]', more]);
	const openMore = async () => { await click(more); await visible(moreMenu); };
	const dismissMore = async label => {
		await page.waitForSelector(moreMenu, { hidden: true, timeout: 2500 });
		assert.equal(await page.$eval(more, n => n.getAttribute('aria-expanded')), 'false', label);
	};
	const clickMainBody = async selector => {
		const point = await page.$eval(selector, n => {
			const r = n.getBoundingClientRect(), x = r.left + 24, y = r.top + 100;
			return { x, y, hit: n.contains(document.elementFromPoint(x, y)) };
		});
		assert.ok(point.hit, 'actual outside click lands in the main body, not More');
		await page.mouse.click(point.x, point.y);
	};
	const clickNativePanelField = async () => {
		await click(helper); await dismissMore('pointer on active panel field');
		assert.equal(await page.$eval(helper, n => n === document.activeElement), true, 'outside dismissal must not steal pointer focus');
	};
	await openMore(); await clickMainBody('[data-page-main-body]'); await dismissMore('outside main transcript');
	assert.equal(await activeTitle(), 'Side question');
	await openMore(); await clickNativePanelField();
	await openMore(); await click(more); await dismissMore('More trigger toggles itself');
	assert.equal(await page.$eval(more, n => n === document.activeElement), true);
	await openMore();
	// A main-only cover can be opened asynchronously without a pointer
	// dismissal. The portaled More keeps its exact panel origin, even
	// though the newer cover is at the top of the global interaction stack.
	const proofCover = '[data-plugin-session-surface-frame][aria-label="Panel proof cover"]';
	await page.$eval('[aria-label="Panel proof cover"]', n => n.click()); await visible(proofCover); await visible(moreMenu);
	await clickMainBody(proofCover); await dismissMore('outside newer main cover');
	assert.ok(await page.$(proofCover), 'outside dismissal never closes unrelated cover');
	await openMore(); await clickNativePanelField(); assert.ok(await page.$(proofCover));
	await click(`${proofCover} [aria-label="Close"]`); await page.waitForSelector(proofCover, { hidden: true });
	await openMore();
	const labels = await page.$$eval(`${moreMenu} [role="menuitem"]`, nodes => nodes.map(n => n.textContent));
	assert.deepEqual(labels, await page.$$eval('[data-right-panel-tab-slot][hidden] [role="tab"]', nodes => nodes.map(n => n.textContent)), 'overflow menu has exact hidden entries in order');
	await click(`${moreMenu} [role="menuitem"]`);
	await dismissMore('inside item pointer remains selectable');
	await page.waitForFunction(title => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === title, {}, labels[0]);
	await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === 'Side question');
	await openMore(); await page.keyboard.press('End'); await page.keyboard.press('Enter');
	await page.waitForFunction(title => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === title, {}, retainedTitle);
	assert.equal(await page.$eval(`${activeEntry} input`, e => e.value), 'Retained overflow draft');
	await tabChord('Control'); await page.waitForFunction(() => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === 'Side question');
	await tabChord('Control', 'Shift'); await page.waitForFunction(title => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === title, {}, retainedTitle);
	await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === 'Side question');
	await page.focus('[data-right-panel-native-pin]'); await tabChord('Control');
	await page.waitForFunction(() => document.querySelector('[data-right-panel-entry]:not([hidden])').contains(document.activeElement));
	await page.focus(activeTab); await page.keyboard.press('End'); await page.waitForFunction(title => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === title, {}, retainedTitle);
	await click(more); await visible(moreMenu); await page.keyboard.press('Escape'); await page.waitForSelector(moreMenu, { hidden: true });
	assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-right-panel-more')), true);
	await click(more); await visible(moreMenu); await page.$eval('[aria-label="Hide right panel"]', e => e.click()); await page.waitForSelector(moreMenu, { hidden: true });
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Show right panel');
	await settleMotion(); await click('[aria-label="Show right panel"]'); await check('Overflow reveal');
	const selectedClose = `${slot}:has([aria-selected="true"]) [data-right-panel-tab-close]`;
	await click(selectedClose); await page.waitForFunction(title => ![...document.querySelectorAll('[role="tab"]')].some(n => n.textContent === title), {}, retainedTitle);
	assert.equal(await activeTitle(), labels[0], 'close restores MRU entry, not overflow order');
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
	console.log('Persistent native header, no-scroll overflow, exact close, hover geometry, pointer dismissal and keyboard selection passed');
	// Sidebar suppression is Electron-specific; simulate its UA in a new
	// renderer and the smallest zoomed CSS viewport (640 physical / 2).
	await page.setUserAgent(`${await browser.userAgent()} Electron/fixture`);
	const mockExpansion = () => page.evaluate(() => {
		window.panelExpansionRequests = [];
		window.lh = { expandWindow(width) { window.panelExpansionRequests.push(width); } };
	});
	const requests = () => page.evaluate(() => window.panelExpansionRequests);
	const waitHidden = async () => { await page.waitForSelector(panel, { hidden: true }); await visible('[data-right-panel-reveal]:not([hidden])'); };
	await goto('/chat/chat_panel_teach'); await visible(action); await mockExpansion();
	await click('[data-testid="side-conversation-button"]'); await visible(helper); await page.type(helper, 'Retained at narrow desktop');
	await click('[aria-label="Dock side conversation"]'); await visible(panel);
	await click(action); await syntheticWco(184);
	await focusMenu(); await page.setViewport({ width: 928, height: 750 }); await waitHidden(); await delay(500);
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Show right panel');
	assert.equal(await page.$('[role="menu"]'), null);
	assert.deepEqual(await requests(), [], 'suppression does not request resize');
	// The probe is live while hidden: an overlay-only change can restore
	// the panel with no click and no frame resize.
	await syntheticWco(0); await check('Desktop overlay-only auto-restore');
	assert.deepEqual(await requests(), []);
	await syntheticWco(184); await waitHidden();
	await click('[aria-label="Show right panel"]'); assert.deepEqual(await requests(), [1020], 'expansion accounts for open sidebar plus WCO minimum and rounding margin');
	await waitHidden(); await page.setViewport({ width: 1020, height: 750 }); await check('Desktop minimum with sidebar');
	const minimum = await bounds(); assert.ok(minimum.main.width >= 319 && minimum.panel.width >= 407);
	await assertPanelChromeClear(184, ['[aria-label="Hide right panel"]', '[aria-label="Close Showcase reader"]', '[aria-label="Close side conversation"]']);
	await syntheticWco(69); await page.setViewport({ width: 320, height: 600 }); await waitHidden(); await delay(500);
	assert.ok(await page.$eval('[data-page-frame]', e => Math.abs(e.clientWidth - 320) < 2), 'Electron sidebar auto-collapses');
	assert.equal(await page.$eval('[data-right-panel-wco-probe]', e => e.getBoundingClientRect().width), 69, 'overlay stays measured even while hidden');
	await click('[aria-label="Show right panel"]'); assert.deepEqual(await requests(), [1020, 617]); await waitHidden();
	await page.setViewport({ width: 617, height: 600 }); await check('Desktop zoomed minimum without sidebar');
	const narrow = await bounds(); assert.ok(narrow.main.width >= 319 && narrow.panel.width >= 292);
	await selectOther(); await visible(helper);
	assert.equal(await page.$eval(helper, e => e.value), 'Retained at narrow desktop');
	await click('[aria-label="Hide right panel"]'); await waitHidden();
	await page.setViewport({ width: 320, height: 600 }); await delay(350);
	await page.setViewport({ width: 1440, height: 900 }); await delay(500); await waitHidden();
	await click('[aria-label="Show right panel"]'); await check('Explicit reopen after resize');
	assert.deepEqual(await requests(), [1020, 617], 'no autoresize loop or expansion when already ample');
	console.log('Desktop suppression retains content, user intent, focus and actual width minima');
	// At the same cramped geometry verify actual pointer hit priority, not
	// merely the rail's parent rect: its nonwrapping children may overflow.
	const narrowReveal = async (route, label, graph, session = false) => {
		await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
		await goto(route); await mockExpansion(); await click('[aria-label="Panel proof"]'); await visible(panel);
		if (session) {
			for (const selector of ['[data-testid="plan-chip"]', '[data-testid="phase-chip"]', '[data-testid="plugin-top-bar-actions"]']) await visible(selector);
		}
		await syntheticWco(69); await page.setViewport({ width: 320, height: 600 }); await waitHidden(); await delay(500);
		await assertRevealClear(69, graph);
		if (session) {
			// A retained plan/action button stays reachable by horizontal
			// scrolling without moving the reserved reveal slot.
			assert.ok(await page.$eval('[data-testid="plan-chip"]', button => {
				const rail = button.closest('[data-top-bar-flow]');
				button.scrollIntoView({ block: 'nearest', inline: 'center' });
				const r = button.getBoundingClientRect();
				return rail.scrollWidth > rail.clientWidth && rail.hasAttribute('data-top-bar-overflow') && getComputedStyle(rail).webkitAppRegion === 'no-drag' && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
			}), `${label}: overflow keeps plan reachable`);
			await assertRevealClear(69, graph);
		}
		await click('[aria-label="Show right panel"]'); assert.deepEqual(await requests(), [617]); await waitHidden();
		await page.setViewport({ width: 617, height: 600 }); await visible(panel);
		console.log(`${label} narrow reveal hit target passed`);
	};
	await narrowReveal('/', 'Graph', true);
	// Change only the scratch app's graph setting to exercise actual minimal
	// Home (not a mock rail), then re-enter with the same panel fixture.
	assert.equal(await page.evaluate(async () => (await fetch('/api/settings/graph', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rendering: false }) })).status), 200);
	await narrowReveal('/', 'Minimal Home', true);
	assert.ok(await page.$('[data-testid="open-chain-table"]'), 'minimal Home chrome mounted');
	await narrowReveal('/chat/new', 'New Draft', false);
	await narrowReveal('/plugins/ui-showcase/gallery', 'Plugin view', false);
	await narrowReveal('/chat/chat_panel_teach_plan', 'Teaching', false, true);
	await narrowReveal('/chat/chat_panel_practice_plan', 'Practice', false, true);
	await narrowReveal('/chat/chat_panel_question_plan', 'Question', false, true);
	// Exercise the entire desktop zoom ladder at the smallest native window
	// with worst-case shared chrome: native selected, More and pin visible,
	// Hide and exact active X at all supported WCO widths.
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
	await goto('/chat/chat_panel_teach'); await mockExpansion(); await visible(action);
	await click('[data-testid="side-conversation-button"]'); await click('[aria-label="Dock side conversation"]'); await visible(panel);
	for (let n = 0; n < 4; n++) await click('[aria-label="Panel proof"]');
	await page.focus(activeTab); await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement.matches('[role="tab"][aria-selected="true"]') && document.activeElement.textContent === 'Side question');
	for (const zoom of [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]) {
		const viewport = Math.floor(640 / zoom), overlay = zoom === 1.5 ? 90.65625 : 137 / zoom;
		await syntheticWco(overlay); await page.setViewport({ width: viewport, height: 600 }); await delay(350);
		if (await page.$(panel)) await click('[aria-label="Hide right panel"]');
		await waitHidden(); await assertRevealClear(overlay);
		const count = (await requests()).length;
		await click('[aria-label="Show right panel"]');
		const after = await requests();
		if (after.length > count) {
			assert.equal(after.length, count + 1);
			const width = after.at(-1); assert.ok(width > viewport);
			await waitHidden();
			// WCO may reround by one native DIP when the outer width changes
			// (real Windows at 1.5x: 90.65625 → 91.3229 CSS px).
			// Simulate that plus a one-CSS-pixel viewport/frame shortfall.
			await syntheticWco(overlay + 1 / zoom);
			if (zoom === 2) {
				await page.setViewport({ width: 512, height: 600 }); await delay(350); await waitHidden();
				assert.equal((await requests()).length, after.length, 'impossible screen cap retains reveal without automatic retry');
			}
			await page.setViewport({ width: width - 1, height: 600 });
		}
		await visible(panel); await settleMotion();
		const liveOverlay = await page.$eval('[data-right-panel-wco-probe]', n => n.getBoundingClientRect().width);
		await assertPanelChromeClear(liveOverlay, ['[aria-label="Hide right panel"]', '[aria-label="Close side conversation"]', '[aria-label="Float side conversation"]', more]);
		assert.ok(await page.$eval('[data-right-panel-tab-strip]', n => n.clientWidth >= 104 && n.scrollWidth === n.clientWidth), 'full useful tab and More fit at this zoom');
	}
	console.log('Reveal, worst-case native+More panel header and rerounding margin pass every synthetic desktop zoom');
	// At ordinary width, a visible reveal must not turn the blank strip into
	// a no-drag area, even after previously overflowing at high zoom.
	await syntheticWco(138); await page.setViewport({ width: 1440, height: 900 }); await delay(500);
	await click('[aria-label="Hide right panel"]'); await waitHidden();
	await page.waitForFunction(() => {
		const rail = document.querySelector('[data-top-bar-flow]');
		return rail && rail.clientWidth > 0 && rail.scrollWidth === rail.clientWidth && !rail.hasAttribute('data-top-bar-overflow') && getComputedStyle(rail).webkitAppRegion === 'drag';
	});
	assert.deepEqual(forbidden, []); assert.deepEqual(errors, []);
	console.log("Right-panel browser proof passed.");
} catch (error) { console.error(logs.slice(-12_000)); throw error; }
finally {
	// Retain only the owned spawn/browser handles. A hung Chrome close must
	// not prevent server group retirement or leave a scratch browser live.
	const browserProcess = browser?.process();
	const cleanup = await Promise.allSettled([
		server?.pid ? stopOwnedSmokeServer(server) : Promise.resolve(),
		(async () => {
			const closed = await boundedSmokeOperation(async () => { await browser?.close(); return true; }, 3000, false);
			if (!closed && browserProcess && browserProcess.exitCode === null && browserProcess.signalCode === null) {
				const exited = await boundedSmokeOperation(async () => {
					const exit = once(browserProcess, "exit");
					browserProcess.kill("SIGKILL");
					await exit;
					return true;
				}, 3000, false);
				if (!exited) throw new Error("Owned right-panel smoke browser did not exit");
			}
		})(),
	]);
	server?.stdout.destroy(); server?.stderr.destroy();
	const failed = cleanup.find(result => result.status === "rejected");
	if (failed) { console.error(`Cleanup incomplete; preserving scratch ${home}`); throw failed.reason; }
	fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

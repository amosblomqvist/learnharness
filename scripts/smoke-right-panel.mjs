/** Keyless browser proof of real sibling layout and native/plugin coexistence.
 * First run plugins:build-core and build plugins/ui-showcase. No model calls,
 * real profile, external browser traffic, or microphone capture.
 * Set LH_RIGHT_PANEL_SMOKE_PORT to use a specific loopback port.
 * Set LH_PLAN_SCREENSHOTS_DIR to capture optional Plan screenshots, and
 * LH_SPLIT_SCREENSHOT to a file for one of the split panel. */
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
	const codingPlugin = path.join(root, "plugins/coding-questions");
	const { build } = createRequire(path.join(codingPlugin, "package.json"))("esbuild");
	await build({ entryPoints: [path.join(codingPlugin, "tests/editor-tab-fixture.ts")], outfile: path.join(fixtureDir, "assets/editor-tab.js"), bundle: true, format: "esm" });
	fs.writeFileSync(path.join(fixtureDir, "main.js"), `import { mountEditorTabFixture } from './assets/editor-tab.js';
export function activate(ctx) {
  ctx.registerView({id:'editor-tab',name:'Editor Tab proof',mount:(root,signal)=>mountEditorTabFixture(root,ctx.ui,signal)});
  let count=0;
  ctx.registerAction({id:'open',name:'Panel proof',run(){const n=++count;ctx.ui.openSidePanel({title:'Proof '+n+' — long reference title',content(container){const input=document.createElement('input');input.setAttribute('aria-label','Proof draft '+n);container.append(input)}},{signal:ctx.signal})}});
  ctx.placeAction({id:'open',actionId:'open',location:'sidebar'});
  ctx.registerAction({id:'cover',name:'Panel proof cover',run(){ctx.ui.openSurface({title:'Panel proof cover',content(container){container.textContent='Synthetic main cover'}},{signal:ctx.signal})}});
  ctx.placeAction({id:'cover',actionId:'cover',location:'sidebar'});
  ctx.registerAction({id:'modal',name:'Panel proof modal',run(){ctx.ui.openDialog({title:'Panel proof modal',content:document.createElement('input')},{signal:ctx.signal})}});
  ctx.placeAction({id:'modal',actionId:'modal',location:'sidebar'});
  const reading=ctx.registerSidePanel({id:'reading',title:'Saved reading',mount(container,context){const input=document.createElement('input');input.setAttribute('aria-label','Saved reading draft');container.append(input);container.dataset.savedSurface=context.surface}});
  const notes=ctx.registerSidePanel({id:'notes',title:'Saved notes',mount(container){container.textContent='Fresh notes mount'}});
  ctx.registerAction({id:'remember',name:'Remembered panels',run(){reading.open();notes.open();reading.open()}});
  ctx.placeAction({id:'remember',actionId:'remember',location:'sidebar'});
  ctx.registerView({id:'anchors',name:'Anchor proof',mount(root,signal){
    const rail=document.createElement('div'), spacer=document.createElement('span'), anchor=document.createElement('button');
    rail.style.cssText='display:flex;width:640px'; spacer.style.cssText='flex:none;width:80px';
    anchor.style.cssText='flex:none;width:64px;height:24px'; anchor.textContent='Open anchor proof';
    rail.dataset.anchorProof=''; spacer.dataset.anchorSpacer=''; anchor.dataset.anchorButton='';
    rail.dataset.cleanups='0'; rail.dataset.notices='0';
    rail.append(spacer,anchor); root.append(rail);
    anchor.onclick=()=>ctx.ui.openPopover(anchor,{align:'left',title:'Anchor position proof',content(container){
      const input=document.createElement('input'); input.setAttribute('aria-label','Anchor proof field'); container.append(input);
      return ()=>{rail.dataset.cleanups=String(Number(rail.dataset.cleanups)+1)};
    },onClose(){rail.dataset.notices=String(Number(rail.dataset.notices)+1)}},{signal});
    for (const [kind,open] of [['modal',ctx.ui.openDialog],['view',ctx.ui.openSurface]]) {
      const cover=document.createElement('button'); cover.textContent='Cover '+kind; cover.dataset.anchorCover=kind;
      cover.onclick=()=>open({title:'Anchor cover '+kind,content:document.createElement('input')},{signal});
      rail.append(cover);
    }
  }});
}`);
	fs.writeFileSync(auth, "{}");
	fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { "ui-showcase": true, "panel-proof": true }, communityEnabled: true }));
	fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ version: 1, graph: { rendering: true } }));
	const at = "2026-11-01T00:00:00.000Z";
	// One proposition is enough to mount the graph's folder filter.
	fs.mkdirSync(path.join(data, "graph"));
	fs.writeFileSync(path.join(data, "graph/nodes.jsonl"), JSON.stringify({ id: "n_panel_proof", name: "Synthetic node", statement: "A known proposition", aliases: [], createdAt: at, provenance: [] }) + "\n");
	fs.writeFileSync(path.join(data, "graph/positions.json"), JSON.stringify({ positions: { n_panel_proof: { x: 0, y: 0 } }, updatedAt: at }));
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
	const outlineMessages = Array.from({ length: 60 }, (_, i) => {
		const id = `probe${i}`;
		const question = `Question ${i}: what is $x^2$?${i === 0 ? " This extra text makes the first question long enough that it would wrap several times if the outline did not clamp it." : ""}`;
		return { type: "toolCall", id, name: "probe", arguments: { question, options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], correctAnswer: "a", explanation: "A is correct." } };
	});
	fs.writeFileSync(path.join(data, "chats/chat_panel_outline.json"), JSON.stringify({
		version: 1, id: "chat_panel_outline", title: "Long outline", kind: "teach", createdAt: at, updatedAt: at, tree: { nodes: [], edges: [], version: 1 }, messages: [
			{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
			{ id: "a", role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, content: outlineMessages, stopReason: "toolUse", timestamp: 2 },
		],
	}));
	// Dedicated cramped-session fixtures carry a completed plan tool turn
	// to exercise the header controls. The earlier native tests retain
	// their original, minimal transcript.
	const planNodes = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta'].map((title, i) => ({ id: `node${i}`, title }));
	const plan = { nodes: planNodes, edges: planNodes.slice(1).map((node, i) => ({ from: planNodes[i].id, to: node.id })), version: 1 };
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
	const requestedPort = Number(process.env.LH_RIGHT_PANEL_SMOKE_PORT ?? 0);
	assert.ok(![3000, 3100, 3111, 3114].includes(requestedPort) && (requestedPort < 3102 || requestedPort > 3109), "Smoke must stay off reserved app ports");
	const listener = net.createServer(); listener.listen(requestedPort, "127.0.0.1"); await once(listener, "listening");
	const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
	const origin = `http://127.0.0.1:${port}`;
	const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	server.on("error", error => { startupError = error; });
	server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
	const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
	const deadline = Date.now() + 60_000;
	while (!logs.includes("Ready in")) { if (startupError) throw startupError; if (server.exitCode !== null || Date.now() > deadline) throw new Error("Development server did not start"); await delay(100); }
	browser = await puppeteer.launch({ executablePath: chrome, headless: true, pipe: true, userDataDir: path.join(home, "browser"), env, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"] });
	const page = await browser.newPage(); page.setDefaultTimeout(30_000);
	await page.setViewport({ width: 1440, height: 900 });
	const errors = [], forbidden = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.exposeFunction("__panelMicTripwire", () => forbidden.push("microphone"));
	await page.evaluateOnNewDocument(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { await window.__panelMicTripwire(); throw new Error("No microphone in this test"); }; });
	const practiceSideChats = '/api/chats/chat_panel_practice/side-chats';
	let holdSideChats = false;
	const heldSideChats = [];
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = new URL(request.url());
		if (url.origin !== origin) return request.abort();
		if (request.method() === "POST" && /\/api\/(chat|chats\/[^/]+\/side-chats|stt)/.test(url.pathname)) { forbidden.push(url.pathname); return request.abort(); }
		if (holdSideChats && request.method() === 'GET' && url.pathname === practiceSideChats) { heldSideChats.push(request); return; }
		return request.continue();
	});
	const visible = selector => page.waitForSelector(selector, { visible: true });
	const click = async selector => { await visible(selector); await page.click(selector); };
	const goto = route => page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const panel = "[data-right-panel]:not([hidden])", action = '[aria-label="UI Showcase panel"]', helper = '[data-testid="side-thread-input"]';
	const moreActions = '[data-testid="plugin-top-bar-actions"] button[aria-label="More plugin actions"]';
	const calculator = '[data-plugin-top-bar-item="ui-showcase/calculator"] button';
	const calculatorPopup = '[data-testid="plugin-popover"][aria-label="Showcase calculator"]';
	const actionReady = () => visible(`${action}, ${moreActions}`);
	const clickPanelAction = async () => {
		await actionReady();
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		if (!(await page.$(action))) await page.locator(moreActions).click();
		await page.locator(action).click();
	};
	const selectOther = () => page.$eval('[role="tab"][aria-selected="false"]', element => element.click());
	const selectTab = title => page.evaluate(title => [...document.querySelectorAll('[data-right-panel] [role="tab"]')].find(tab => tab.textContent === title).click(), title);
	const tabTitles = () => page.$$eval('[data-right-panel] [role="tab"]', tabs => tabs.map(tab => tab.textContent));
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
	const assertCoverCloseClear = async (selector, overlay = 0, reveal = false) => {
		const result = await page.$eval(selector, (button, overlay, reveal) => {
			const r = button.getBoundingClientRect(), frame = button.closest('[data-page-surface-frame]').getBoundingClientRect();
			const shown = document.querySelector('[data-right-panel-reveal]:not([hidden])')?.getBoundingClientRect();
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			return { ok: Math.abs(frame.top + rem / 2 - r.top) < 1 && Math.abs(frame.right - r.right - (rem / 2 + overlay + (reveal ? 3 * rem : 0))) < 1 &&
				r.left >= frame.left && r.width > 0 && button.contains(hit) && (!reveal || (shown && r.right < shown.left)),
				close: r.toJSON(), frame: frame.toJSON(), reveal: shown?.toJSON(), hit: hit?.outerHTML?.slice(0, 250) };
		}, overlay, reveal);
		assert.ok(result.ok, `${selector} has its own reachable corner slot: ${JSON.stringify(result)}`);
	};
	const planFrame = '[data-testid="plan-popup"]', planCanvas = `${planFrame} [data-plan-viewport]`, planClose = '[data-testid="plan-popup-close"]';
	const planSvg = `${planCanvas} svg[aria-label="Plan diagram"]`;
	const planTransform = () => page.$eval(planSvg, svg => {
		const { a, e, f } = new DOMMatrix(getComputedStyle(svg.parentElement).transform);
		return [a, e, f];
	});
	const assertPlanFit = async () => {
		await assertCoverCloseClear(planClose);
		// Wait for real font measurement, ResizeObserver and animated fit.
		await page.waitForFunction(selector => {
			const svg = document.querySelector(selector);
			if (!svg || getComputedStyle(svg.parentElement).opacity !== '1') return false;
			const rect = svg.getBoundingClientRect(), canvas = svg.closest('[data-plan-viewport]').getBoundingClientRect();
			return rect.width > 0 && rect.height > 0 && Math.abs(rect.x + rect.width / 2 - canvas.x - canvas.width / 2) < 1 && Math.abs(rect.y + rect.height / 2 - canvas.y - canvas.height / 2) < 1;
		}, {}, planSvg);
		const result = await page.$eval(planFrame, frame => {
			const canvas = frame.querySelector('[data-plan-viewport]'), style = getComputedStyle(canvas);
			const svg = canvas.querySelector('svg[aria-label="Plan diagram"]'), ink = svg.getBoundingClientRect(), area = canvas.getBoundingClientRect();
			const outer = frame.getBoundingClientRect();
			const hint = [...frame.querySelectorAll('span')].find(span => span.textContent === 'Drag to pan · scroll to zoom');
			const buttons = [...frame.querySelectorAll('button')];
			const inside = r => r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom;
			const fit = inside(ink) && ink.left > area.left && ink.right < area.right && ink.top > area.top && ink.bottom < area.bottom;
			const hintRect = hint?.getBoundingClientRect();
			const hintHit = hintRect && document.elementFromPoint(hintRect.x + hintRect.width / 2, hintRect.y + hintRect.height / 2);
			const obstructed = buttons.filter(button => {
				const r = button.getBoundingClientRect();
				return r.width <= 0 || !inside(r) || !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
			}).map(button => button.getAttribute('aria-label'));
			return { fit, ink: ink.toJSON(), canvas: area.toJSON(), frame: outer.toJSON(), obstructed,
				unboxed: style.borderWidth === '0px' && style.borderRadius === '0px',
				edgeToEdge: ['left', 'top', 'right', 'bottom'].every(edge => Math.abs(area[edge] - outer[edge]) < 0.5),
				named: frame.getAttribute('role') === 'region' && frame.getAttribute('aria-label') === 'The full plan',
				headerless: !frame.textContent.includes('live — statuses derive from your check outcomes') && ![...frame.querySelectorAll('span,h1,h2,h3')].some(node => node.textContent === 'The plan'),
				controlsHit: buttons.length === 5 && buttons.some(button => button.hasAttribute('data-page-widget-pin')) && !obstructed.length,
				hintPassthrough: !!hintRect && inside(hintRect) && canvas.contains(hintHit) && !hint.contains(hintHit) };
		});
		assert.ok(result.fit && result.unboxed && result.edgeToEdge && result.named && result.headerless && result.controlsHit && result.hintPassthrough, `Plan fits its full surface with hittable overlays and a passive hint: ${JSON.stringify(result)}`);
	};
	const assertPlanInteraction = async () => {
		const floor = await planTransform();
		const blank = await page.$eval(planCanvas, canvas => {
			const r = canvas.getBoundingClientRect(), x = r.left + 1, y = r.top + r.height / 2;
			return { x, y, blank: document.elementFromPoint(x, y) === canvas };
		});
		assert.equal(blank.blank, true, 'the fit leaves grabbable blank canvas');
		await page.mouse.click(blank.x, blank.y); await visible(planFrame);
		const zoomIn = `${planFrame} [aria-label="Zoom in"]`, fit = '[data-testid="plan-popup-fit"]';
		await page.focus(zoomIn); await page.keyboard.press('Space'); await delay(250);
		const zoomed = await planTransform(); assert.ok(zoomed[0] > floor[0], 'keyboard activation zooms');
		const fitButton = await page.$(fit);
		const p = await fitButton.clickablePoint();
		await page.mouse.move(p.x, p.y); await page.mouse.down();
		await page.mouse.move(p.x - 40, p.y - 40, { steps: 5 }); await page.mouse.up();
		assert.deepEqual(await planTransform(), zoomed, 'dragging from a zoom control does not pan');
		await page.mouse.move(blank.x + 25, blank.y); await page.mouse.down();
		await page.mouse.move(blank.x + 65, blank.y + 35, { steps: 5 }); await page.mouse.up(); await visible(planFrame);
		const panned = await planTransform(); assert.ok(panned[1] > zoomed[1] + 20 && panned[2] > zoomed[2] + 20, 'drag pans without dismissing Plan');
		await page.mouse.wheel({ deltaY: -200 }); await delay(250);
		assert.ok((await planTransform())[0] > panned[0], 'wheel zoom remains live');
		await click(`${planFrame} [aria-label="Zoom out"]`); await delay(250);
		const beforeControlWheel = await planTransform();
		await page.hover(fit); await page.mouse.wheel({ deltaY: -120 }); await delay(250);
		assert.ok((await planTransform())[0] > beforeControlWheel[0], 'wheel zoom is also retained over the controls');
		const cursor = await page.$eval(planClose, (button, canvas) => {
			const r = button.getBoundingClientRect(), v = document.querySelector(canvas).getBoundingClientRect();
			const x = r.x + r.width / 2, y = r.y + r.height / 2;
			return { x, y, localX: x - v.left, localY: y - v.top, hitsX: button.contains(document.elementFromPoint(x, y)) };
		}, planCanvas);
		assert.ok(cursor.hitsX, 'wheel really targets the floating X');
		const [k0, x0, y0] = await planTransform();
		await page.mouse.move(cursor.x, cursor.y); await page.mouse.wheel({ deltaY: -120 }); await delay(250);
		const [k1, x1, y1] = await planTransform();
		assert.ok(k1 > k0, 'wheel zoom also works over the floating X');
		assert.ok(Math.abs(x1 + (cursor.localX - x0) * k1 / k0 - cursor.localX) < 1 &&
			Math.abs(y1 + (cursor.localY - y0) * k1 / k0 - cursor.localY) < 1, 'wheel over X keeps the viewport point under the cursor fixed');
		// No keyboard route leads to these controls, so Space presses them: Enter
		// presses a control only when the keyboard put focus on it.
		await page.focus(fit); await page.keyboard.press('Space'); await delay(250); await assertPlanFit();
		const fitted = await planTransform(); assert.ok(fitted.every((value, i) => Math.abs(value - floor[i]) < 0.5), 'Fit returns to the centered floor');
	};
	const coverMotionFailures = [];
	const assertCoverShowMotionClear = async (selector, overlay, label, reverse = false) => {
		const samples = await page.$eval(selector, async (button, overlay, reverse) => {
			const panel = document.querySelector('[data-right-panel]');
			const reveal = document.querySelector('[data-right-panel-reveal]');
			const samples = [], start = performance.now();
			let phase = 'before';
			const sample = () => {
				const r = button.getBoundingClientRect(), frame = button.closest('[data-page-surface-frame]').getBoundingClientRect();
				const motion = panel.hasAttribute('data-right-panel-motion');
				const value = { phase, ms: Math.round(performance.now() - start), motion, hidden: panel.hidden, panelWidth: panel.getBoundingClientRect().width,
					closeLeft: r.left, closeRight: r.right, nativeLeft: innerWidth - overlay,
					ok: r.left >= frame.left && r.right <= innerWidth - overlay + 0.5 && r.width > 0 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
				samples.push(value);
				return value;
			};
			const next = async () => { await new Promise(resolve => requestAnimationFrame(resolve)); return sample(); };
			// Sample before and immediately after Show, then every paint. A DOM
			// hit test alone cannot see the synthetic native controls.
			sample(); phase = 'show'; reveal.click(); let value = sample();
			if (reverse) {
				while (value.motion && value.panelWidth < overlay / 2 && performance.now() - start < 1000) value = await next();
				if (value.motion) {
					const peak = value.panelWidth;
					phase = 'hide'; panel.querySelector('[aria-label="Hide right panel"]').click(); value = sample();
					while (value.motion && value.panelWidth > peak - 4 && performance.now() - start < 1000) value = await next();
					if (value.motion) { phase = 'reshow'; reveal.click(); value = sample(); }
				}
			}
			while (value.motion && performance.now() - start < 1000) value = await next();
			return samples;
		}, overlay, reverse);
		assert.ok(samples.some(s => s.motion && s.panelWidth < overlay) && samples.some(s => s.motion && s.panelWidth >= overlay) && !samples.at(-1).motion && !samples.at(-1).hidden,
			`${label}: proof must span the actual split motion through its settled width: ${JSON.stringify(samples)}`);
		if (reverse) assert.ok(samples.some(s => s.phase === 'hide' && s.motion && s.hidden) && samples.some(s => s.phase === 'reshow' && s.motion && !s.hidden && s.ms >= 220),
			`${label}: reversal must preserve the new motion marker past the original Show timer: ${JSON.stringify(samples)}`);
		const startJumps = samples.filter((s, i) => i > 0 && ['show', 'reshow'].includes(s.phase) && s.phase !== samples[i - 1].phase && s.closeRight > samples[i - 1].closeRight + 0.5);
		if (samples.some(s => !s.ok) || startJumps.length) {
			coverMotionFailures.push(label);
			console.error(`${label}: unsafe corner or rightward jump at Show start: ${JSON.stringify(samples)}`);
		} else console.log(`${label} corner clear throughout ${samples.length} motion samples, no rightward Show jump`);
	};
	await goto('/chat/chat_panel_teach');
	await click('[aria-label="Panel proof"]'); await visible(panel);
	// CSS zoom reproduces Chromium's fractional border snapping in layout.
	// A deviceScaleFactor override alone only changes the output scale.
	await page.$eval(panel, e => { e.style.zoom = '1.25'; });
	await click('[aria-label="Hide right panel"]'); await settleMotion();
	const hiddenBounds = await page.$eval('[data-right-panel][hidden][data-right-panel-retained]', e => {
		const frame = e.parentElement, root = document.documentElement;
		return {
			// The document's integer scrollWidth can round away the overhang.
			overhang: frame.firstElementChild.getBoundingClientRect().right - frame.getBoundingClientRect().right,
			viewport: [root.clientWidth, root.clientHeight],
			page: [root.scrollWidth, root.scrollHeight],
		};
	});
	assert.equal(hiddenBounds.overhang, 0, 'main column ends at the frame edge with the retained panel hidden at fractional zoom');
	assert.deepEqual(hiddenBounds.page, hiddenBounds.viewport, 'hiding the panel does not add page overflow');
	console.log('Retained panel does not overflow the page at fractional zoom');

	await page.evaluate(() => localStorage.setItem('lh:keymap', JSON.stringify({ 'open-session-structure': 'mod+alt+u' })));
	await goto('/chat/chat_panel_outline');
	await visible('[data-testid="session-structure-chip"]:enabled');
	assert.equal(await page.$('[data-session-structure]'), null, 'the tab starts closed');
	const openStructureByKey = async () => {
		await page.keyboard.down('Control');
		await page.keyboard.down('Alt');
		try { await page.keyboard.press('u'); } finally {
			await page.keyboard.up('Alt');
			await page.keyboard.up('Control');
		}
		await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'You: Synthetic lesson');
	};
	await openStructureByKey();
	const outlineScroll = '[data-session-structure] .lh-overlay-scroll';
	await visible(`${outlineScroll} .katex`);
	const outlineBounds = await page.$eval(outlineScroll, scroller => {
		const root = document.scrollingElement;
		const lines = [...scroller.querySelectorAll("ol .lh-structure-markdown")].map(row => row.clientHeight);
		return { clips: scroller.scrollHeight > scroller.clientHeight, page: root.scrollHeight, viewport: root.clientHeight, lines };
	});
	assert.ok(outlineBounds.clips, 'the long outline must overflow its scroller to exercise the regression');
	assert.equal(outlineBounds.page, outlineBounds.viewport, 'the long outline must not add an outer page scrollbar');
	assert.equal(outlineBounds.lines.length, 60);
	assert.equal(outlineBounds.lines[0], outlineBounds.lines[1], 'a long question with inline math stays on one line');
	console.log('Long Session Structure scrolls within its own panel');
	assert.equal(await page.$eval('[data-session-find-transcript]', col => col.textContent.includes('Synthetic lesson')), false, 'the initial learner row is not mounted');
	await click('[data-session-structure] [aria-label="You: Synthetic lesson"]');
	const arrival = '.lh-source-highlight';
	await visible(arrival);
	const band = await page.$eval(arrival, element => {
		const r = element.getBoundingClientRect(), parent = element.parentElement;
		const style = getComputedStyle(element);
		return { fillsWidth: r.width === parent.clientWidth, radius: style.borderRadius, duration: style.animationDuration, opacity: Number(style.opacity) };
	});
	assert.ok(band.fillsWidth);
	assert.equal(band.radius, '0px');
	assert.equal(band.duration, '0.65s');
	await page.waitForFunction(opacity => {
		const band = document.querySelector('.lh-source-highlight');
		return band && Number(getComputedStyle(band).opacity) < opacity;
	}, {}, band.opacity);
	await page.waitForSelector(arrival, { hidden: true });
	const switchSession = async id => {
		await click(`[data-session-id="${id}"]`);
		await page.waitForFunction(id => location.pathname === `/chat/${id}`, {}, id);
		await visible('[data-testid="session-structure-chip"]:enabled');
	};
	await switchSession('chat_panel_teach');
	await page.waitForSelector('[data-session-structure]', { hidden: true });
	await switchSession('chat_panel_outline');
	const structureTab = '[role="tab"][title="Session structure"][aria-selected="true"]';
	await visible(structureTab);
	await page.focus(structureTab);
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'You: Synthetic lesson');
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.includes('Question 0:'));
	await click('[aria-label="Hide right panel"]');
	await page.waitForSelector('[data-right-panel][hidden]');
	await switchSession('chat_panel_teach');
	await switchSession('chat_panel_outline');
	await page.waitForSelector(`[data-right-panel][hidden] ${structureTab}`);
	assert.equal(await page.$('[data-session-structure]'), null, 'restoring a hidden tab defers building the outline');
	await click('[data-testid="session-structure-chip"]:enabled');
	await visible('[data-session-structure]');

	const filterButtons = '[aria-label="Show in session structure"] button';
	const shownTypes = () => page.$$eval(filterButtons, buttons => buttons.map(button => `${button.textContent}=${button.getAttribute('aria-pressed')}`));
	const toggleQuestions = () => page.$$eval(filterButtons, buttons => buttons.find(button => button.textContent === 'Questions').click());
	const untouched = await shownTypes();
	await toggleQuestions();
	const chosen = await shownTypes();
	assert.notDeepEqual(chosen, untouched);
	await switchSession('chat_panel_teach');
	await click('[data-testid="session-structure-chip"]:enabled');
	await visible('[data-session-structure]');
	assert.deepEqual(await shownTypes(), untouched, 'another session keeps the default filters');
	await click(`${structureTab} + button`);
	await switchSession('chat_panel_outline');
	await visible('[data-session-structure]');
	assert.deepEqual(await shownTypes(), chosen, 'filters survive leaving the session');
	await page.reload({ waitUntil: 'domcontentloaded' });
	await visible('[data-session-structure]');
	assert.deepEqual(await shownTypes(), chosen, 'filters survive a reload');
	await toggleQuestions();
	assert.deepEqual(errors, [], 'restoring filters raises no hydration or page error');
	console.log('Session Structure keeps its filters per session across navigation and reload');

	await goto('/chat/chat_panel_teach_plan');
	await click('[data-testid="plan-chip"]');
	await click('[data-page-widget-pin]');
	const planTab = '[role="tab"][title="Plan"]';
	await visible(planTab);
	await page.focus(planTab);
	await openStructureByKey();
	await visible(structureTab);
	await click(`${structureTab} + button`);
	await click(`${planTab} + button`);
	console.log('Session Structure restores the saved tab and hidden state, supports keyboard entry, and fades arrivals across the transcript');

	// Keep the anchor's size, viewport and page size stable: only its x moves.
	await goto('/plugins/panel-proof/editor-tab');
	const tabEditor = '[data-tab-editor]', plainTab = '[data-plain-tab]';
	await visible(tabEditor); await page.focus(tabEditor);
	const tabCounts = () => page.$eval('[data-field-cycles]', e => [Number(e.dataset.fieldCycles), Number(e.dataset.thinkingCycles)]);
	const editorText = () => page.$eval(tabEditor, e => e.textContent);
	await tabChord(); assert.equal(await editorText(), '  word');
	await tabChord('Shift'); assert.equal(await editorText(), 'word');
	assert.ok(await page.$eval(tabEditor, e => document.activeElement === e));
	assert.deepEqual(await tabCounts(), [0, 0], 'CodeMirror claims both keys before any host Tab action');
	for (const mode of ['unclaimed', 'stop', 'stop-immediate', 'cancel-bubble', 'claim', 'throw', 'prevent-only']) {
		const beforeCounts = await tabCounts();
		await page.$eval(plainTab, (e, mode) => { e.dataset.mode = mode; e.focus(); }, mode);
		for (const modifiers of [[], ['Shift']]) {
			await tabChord(...modifiers);
			assert.ok(await page.$eval(plainTab, e => e === document.activeElement), `${mode}: native ${modifiers.length ? 'Shift+Tab' : 'Tab'} cannot move focus`);
		}
		const fallsThrough = mode === 'unclaimed' || mode === 'prevent-only';
		assert.deepEqual(await tabCounts(), beforeCounts.map(count => count + Number(fallsThrough)), `${mode}: correct host dispatch`);
	}
	console.log('Editor Tab proof: CodeMirror indent/outdent and 14 native traversal assertions passed');
	await goto('/plugins/panel-proof/anchors');
	const anchorFixture = '[data-anchor-proof]', exactAnchor = '[data-anchor-button]';
	const anchorPopup = '[data-testid="plugin-popover"][aria-label="Anchor position proof"]';
	const anchorCounts = () => page.$eval(anchorFixture, node => [Number(node.dataset.cleanups), Number(node.dataset.notices)]);
	const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	const isAligned = (anchor, popup) => {
		const a = document.querySelector(anchor)?.getBoundingClientRect(), p = document.querySelector(popup)?.getBoundingClientRect();
		return !!a && !!p && Math.abs(a.left - p.left) < 1;
	};
	await click(exactAnchor); await visible(anchorPopup); await paint();
	const initialCounts = await anchorCounts(), originalAnchor = await page.$eval(exactAnchor, node => node.getBoundingClientRect().toJSON());
	assert.ok(await page.evaluate(isAligned, exactAnchor, anchorPopup));
	await page.$eval('[data-anchor-spacer]', node => { node.style.width = '280px'; });
	const movedAnchor = await page.$eval(exactAnchor, node => node.getBoundingClientRect().toJSON());
	assert.equal(movedAnchor.width, originalAnchor.width); assert.equal(movedAnchor.x - originalAnchor.x, 200);
	await page.waitForFunction(isAligned, { timeout: 2000 }, exactAnchor, anchorPopup).catch(error => { throw new Error('position-only sibling growth must move the live popup', { cause: error }); });
	assert.deepEqual(await anchorCounts(), initialCounts, 'position-only layout moves without remounting');
	for (const kind of ['modal', 'view']) {
		// No pointerdown reaches the popup: exercise actual host-layer coverage,
		// not an unrelated outside click. Escape must close only that cover.
		await page.$eval(`[data-anchor-cover="${kind}"]`, node => node.click());
		const cover = `${kind === 'view' ? '[data-plugin-session-surface-frame]' : '[aria-modal="true"]'}[aria-label="Anchor cover ${kind}"]`;
		await visible(cover); await paint();
		assert.ok(await page.$eval(cover, node => node.contains(document.activeElement)), `${kind} cover owns focus`);
		assert.ok(await page.$(anchorPopup), `${kind} cover retains the exact popup mount`);
		assert.deepEqual(await anchorCounts(), initialCounts);
		await page.keyboard.press('Escape'); await page.waitForSelector(cover, { hidden: true }); await visible(anchorPopup);
		assert.deepEqual(await anchorCounts(), initialCounts);
	}
	const otherFocus = '[data-anchor-cover="view"]';
	await page.focus(otherFocus);
	await page.$eval('[data-anchor-spacer]', node => { node.style.width = '200px'; });
	await page.waitForFunction(isAligned, { timeout: 2000 }, exactAnchor, anchorPopup);
	assert.ok(await page.$eval(otherFocus, node => node === document.activeElement), 'remeasure does not steal focus on a retained popup');
	await page.$eval(exactAnchor, node => { node.hidden = true; });
	await page.waitForFunction(selector => !document.querySelector(selector), { timeout: 2000 }, anchorPopup);
	assert.deepEqual(await anchorCounts(), [initialCounts[0] + 1, 0], 'locally hidden anchor expires silently');
	await page.$eval(exactAnchor, node => { node.hidden = false; }); await paint();
	assert.equal(await page.$(anchorPopup), null, 'revealing a retained DOM node does not reopen expired content');
	await click(exactAnchor); await visible(anchorPopup); await paint();
	const beforeCoveredHide = await anchorCounts();
	await page.$eval('[data-anchor-cover="modal"]', node => node.click());
	const coverModal = '[role="dialog"][aria-label="Anchor cover modal"]';
	await visible(coverModal); await paint();
	await page.$eval(exactAnchor, node => { node.style.visibility = 'hidden'; });
	await page.keyboard.press('Escape'); await page.waitForSelector(coverModal, { hidden: true });
	await page.waitForFunction(selector => !document.querySelector(selector), { timeout: 2000 }, anchorPopup);
	assert.deepEqual(await anchorCounts(), [beforeCoveredHide[0] + 1, 0], 'cover dismissal cannot restore an invalid anchor');
	await page.$eval(exactAnchor, node => { node.style.visibility = ''; }); await paint();
	assert.equal(await page.$(anchorPopup), null, 'visibility reveal must not revive the covered stale popup');
	await click(exactAnchor); await visible(anchorPopup); await paint();
	const beforeEscape = await anchorCounts();
	await page.keyboard.press('Escape'); await page.waitForSelector(anchorPopup, { hidden: true });
	assert.deepEqual(await anchorCounts(), [beforeEscape[0] + 1, 1]);
	console.log('Anchors follow position-only moves, retain across exact host covers, and silently expire on local hiding');

	// The coverage card must follow its ring when the adjacent plugin actions
	// change width without changing the viewport, header or ring dimensions.
	const coverageRing = '[data-testid="coverage-ring"]', coverageCard = '[data-testid="coverage-ring-popover"]';
	const pluginActions = '[data-testid="plugin-top-bar-actions"]';
	const widenPluginActions = () => page.$eval(pluginActions, node => { node.style.paddingInlineEnd = '48px'; });
	const coverageGeometry = () => {
		const trigger = document.querySelector('[data-testid="coverage-ring"]');
		const card = document.querySelector('[data-testid="coverage-ring-popover"]');
		const a = trigger.getBoundingClientRect(), c = card.getBoundingClientRect();
		return { anchorRight: a.right, cardRight: c.right, gap: c.top - a.bottom, cardWidth: c.width, anchorWidth: a.width,
			headerWidth: trigger.closest('header').getBoundingClientRect().width, viewport: innerWidth, focused: document.activeElement === trigger };
	};
	for (const width of [1440, 640]) {
		await page.setViewport({ width, height: 900 }); await goto('/chat/chat_panel_teach');
		await visible(pluginActions);
		await click(coverageRing); await visible(coverageCard); await paint();
		const before = await page.evaluate(coverageGeometry);
		assert.ok(Math.abs(before.anchorRight - before.cardRight) <= 1, `Coverage starts aligned at ${width}: ${JSON.stringify(before)}`);
		await widenPluginActions();
		await paint();
		const after = await page.evaluate(coverageGeometry);
		assert.deepEqual([after.anchorWidth, after.headerWidth, after.viewport], [before.anchorWidth, before.headerWidth, width], 'only position changes for the anchor');
		assert.ok(Math.abs(after.anchorRight - before.anchorRight) >= 24, `The plugin action reflow must actually move the ring at ${width}: ${JSON.stringify({ before, after })}`);
		assert.ok(Math.abs(after.anchorRight - after.cardRight) <= 1, `Coverage follows the ring at ${width} without a scroll/resize: ${JSON.stringify({ before, after })}`);
		assert.deepEqual([after.cardWidth, after.gap, after.focused], [256, 6, true], 'native width, gap and passive focus survive reflow');
		await click(coverageRing); await page.waitForSelector(coverageCard, { hidden: true });
	}
	await page.setViewport({ width: 1440, height: 900 });
	console.log('Native extraction coverage follows adjacent plugin action reflow at 1440px and 640px');

	// Identify only the recurring frame that reads this exact ring's rect;
	// unrelated app and test frames don't count toward the modal cadence.
	await goto('/chat/chat_panel_teach'); await visible(coverageRing); await visible(pluginActions);
	await page.$eval(coverageRing, ring => {
		const request = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
		const pending = new Map(), trackers = new Set(), rect = ring.getBoundingClientRect.bind(ring);
		let active, runs = 0;
		ring.getBoundingClientRect = () => { if (active) trackers.add(active); return rect(); };
		window.requestAnimationFrame = callback => {
			const id = request(time => {
				pending.delete(id);
				if (trackers.has(callback)) runs++;
				active = callback;
				try { callback(time); } finally { active = undefined; }
			});
			pending.set(id, callback);
			return id;
		};
		window.cancelAnimationFrame = id => { pending.delete(id); cancel(id); };
		window.__coverageCadence = () => ({ pending: [...pending.values()].filter(fn => trackers.has(fn)).length, runs });
	});
	await click(coverageRing); await visible(coverageCard); await paint();
	const savedRing = await page.$(coverageRing), savedCard = await page.$(coverageCard);
	const savedRingParent = await savedRing.evaluateHandle(node => node.parentElement);
	const cadence = () => page.evaluate(() => window.__coverageCadence());
	const ringPresentation = () => savedCard.evaluate(node => {
		const r = node.getBoundingClientRect();
		return { connected: node.isConnected, painted: getComputedStyle(node).visibility === 'visible', inert: node.inert,
			hits: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
	});
	const shownCard = { connected: true, painted: true, inert: false, hits: true };
	const parkedCard = { connected: true, painted: false, inert: true, hits: false };
	assert.equal((await cadence()).pending, 1, 'visible ring has one recurring geometry frame');
	assert.deepEqual(await ringPresentation(), shownCard);
	const beforeModal = await page.evaluate(coverageGeometry);
	// Programmatic opens model host layer changes, not outside pointer dismissal.
	const ringModal = '[aria-modal="true"][aria-label="Panel proof modal"]';
	await page.$eval('[aria-label="Panel proof modal"]', button => button.click()); await visible(ringModal); await paint();
	assert.deepEqual(await ringPresentation(), parkedCard);
	await widenPluginActions();
	const coveredCadence = await cadence(); await paint(); await paint(); const coveredLater = await cadence();
	await page.keyboard.press('Escape'); await visible(coverageCard);
	assert.deepEqual(await ringPresentation(), shownCard, 'modal cover retains the card');
	const afterModal = await page.evaluate(coverageGeometry);
	assert.ok(Math.abs(afterModal.anchorRight - beforeModal.anchorRight) >= 24, 'ring moved while covered');
	assert.ok(Math.abs(afterModal.anchorRight - afterModal.cardRight) <= 1, 'uncover places the native card at the live anchor');
	await paint(); assert.equal((await cadence()).pending, 1, 'exact uncover resumes the geometry frame');
	assert.equal(await savedCard.evaluate(node => node.contains(document.activeElement)), false, 'uncover never focuses the native card');
	const bodyCover = '[data-plugin-session-surface-frame][aria-label="Panel proof cover"]';
	await page.$eval('[aria-label="Panel proof cover"]', button => button.click()); await visible(bodyCover); await paint();
	assert.deepEqual(await ringPresentation(), shownCard, 'body cover does not cover the header origin');
	assert.equal((await cadence()).pending, 1, 'body cover does not suspend header geometry');
	await page.$eval(`${bodyCover} [aria-label^="Close"]`, button => button.click()); await page.waitForSelector(bodyCover, { hidden: true });
	await savedRing.evaluate(node => { node.hidden = true; }); await paint();
	const hiddenRing = await ringPresentation();
	await page.keyboard.press('Escape'); await paint();
	assert.equal(await savedCard.evaluate(node => node.isConnected), true, 'unavailable native card does not consume Escape or expire');
	await savedRing.evaluate(node => { node.hidden = false; }); await paint();
	assert.deepEqual(await ringPresentation(), shownCard, 'the same card can repaint when its native origin returns');
	await savedRing.evaluate(node => node.remove()); await paint();
	const detachedRing = await ringPresentation();
	await savedRingParent.evaluate((parent, node) => parent.append(node), savedRing); await paint();
	assert.deepEqual(await ringPresentation(), shownCard, 'reattaching the same origin keeps native lifecycle unchanged');
	await page.keyboard.press('Escape'); await page.waitForSelector(coverageCard, { hidden: true }); await paint();
	assert.equal((await cadence()).pending, 0, 'native close retires the scheduled geometry frame');
	assert.deepEqual({ hiddenRing, detachedRing, coveredFrames: [coveredCadence.pending, coveredLater.pending], coveredRuns: coveredLater.runs - coveredCadence.runs },
		{ hiddenRing: parkedCard, detachedRing: parkedCard, coveredFrames: [0, 0], coveredRuns: 0 }, 'Unavailable ring cards park without expiration; a modal stops native geometry frames');
	console.log('Native coverage hides without expiring for hidden/detached anchors; geometry pauses only under modal cover');

	// Native question still owns its own selection and rail, while real Showcase
	// controls inside the companion own their focused keys.
	await goto("/chat/chat_panel_question"); await actionReady();
	const dock = '[data-testid="question-dock"]';
	await click(`${dock} [data-kbdrow="0"]`);
	const nativeQuestionState = () => page.$eval(dock, root => ({ checked: [...root.querySelectorAll('[role="radio"]')].map(node => node.getAttribute('aria-checked')), rail: root.querySelector('[data-testid="confidence-slider"]')?.getAttribute('aria-valuetext') }));
	const nativeBefore = await nativeQuestionState();
	assert.equal(await page.$eval(dock, root => root.querySelectorAll('[data-kbdrow] kbd').length), 0, "no visible number hints on native question rows");
	await visible(calculator);
	const blurOnKey = key => page.$eval(calculator, (button, key) => {
		button.focus();
		button.addEventListener('keydown', event => {
			if (event.key !== key) return;
			button.blur();
			button.dataset.blurredOnKey = button !== document.activeElement ? key : 'not-blurred';
		}, { once: true });
	}, key);
	await blurOnKey('2'); await page.keyboard.press('2');
	assert.equal(await page.$eval(calculator, button => button.dataset.blurredOnKey), '2');
	const afterBlurDigit = await nativeQuestionState();
	await click(`${dock} [data-kbdrow="0"]`);
	const blockedBefore = forbidden.length;
	await blurOnKey(' '); await page.keyboard.press('Space'); await paint();
	assert.equal(await page.$eval(calculator, button => button.dataset.blurredOnKey), ' ');
	assert.equal(forbidden.length, blockedBefore, 'a leaf that blurs on Space cannot attempt a native request');
	assert.deepEqual(afterBlurDigit, nativeBefore, 'a leaf that blurs on a digit cannot select a native answer');
	assert.deepEqual(await nativeQuestionState(), nativeBefore, 'self-blur keys cannot advance the native question');
	console.log('Custom top-bar leaf self-blur neither changes the native answer nor attempts a submit request');
	if (await page.$(calculatorPopup)) { await page.keyboard.press('Escape'); await page.waitForSelector(calculatorPopup, { hidden: true }); }
	await page.focus(calculator);
	await page.keyboard.press('2'); await page.keyboard.press('ArrowRight');
	assert.deepEqual(await nativeQuestionState(), nativeBefore, 'focused top-bar custom control leaves question keys alone');
	await page.keyboard.press('Space'); await visible(calculatorPopup);
	assert.deepEqual(await nativeQuestionState(), nativeBefore, 'Space opens the custom control rather than changing the selected answer');
	await page.keyboard.press('Escape'); await page.waitForSelector(calculatorPopup, { hidden: true });
	await clickPanelAction();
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
	for (const control of [`${panelControl('panel-toggle')} [role="switch"]`, `${panelControl('panel-confidence')} input`]) {
		await click(`${dock} [data-kbdrow="1"]`);
		await page.focus(control); await page.keyboard.press("1");
		assert.equal(await page.$eval(`${dock} [data-kbdrow="0"]`, row => row.getAttribute('aria-checked')), "true", "a control that ignores digits leaves them to the question");
	}
	await click(`${dock} [data-kbdrow="1"]`);
	assert.deepEqual(await panelState(), { checked: true, selected: ["b"], confidence: 70 }, "those digits change nothing in the panel");
	// The cover paints only the main body. Tab does not move panel focus,
	// and Escape stays local even with a main view in the global stack.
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
	assert.ok(await page.$eval(`${panelControl('panel-toggle')} [role="switch"]`, e => document.activeElement === e), 'Tab leaves panel focus alone beside main cover');
	await page.keyboard.press('Escape'); await page.waitForSelector(panel, { hidden: true });
	assert.ok(await page.$(cover), 'panel Escape cannot close main cover');
	await click(`${cover} [aria-label="Close"]`); await page.waitForSelector(cover, { hidden: true });
	console.log("Native question and real panel controls own their local keys independently");
	await goto("/chat/chat_panel_teach"); await actionReady();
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
	assert.equal(await page.$eval(helper, e => e.value), 'Native retained draft');
	await click('[aria-label="Show right panel"]'); await visible(helper);
	assert.ok(await page.$eval('[data-right-panel]', e => e.hasAttribute('data-right-panel-motion') && !e.inert && !e.hidden));
	await page.waitForFunction(() => { const w = document.querySelector('[data-right-panel]').getBoundingClientRect().width; return w > 1 && w < 352; });
	await settleMotion();
	await clickPanelAction(); await check("Native/plugin coexistence");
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
	await focusMenu(); await page.$eval('[aria-label="Panel proof"]', e => e.click()); await assertPanelFocus("Open tab from popup focus");
	const proofTab = await page.$eval('[role="tab"][aria-selected="true"]', e => ({ id: e.dataset.rightPanelTab, title: e.textContent }));
	const inactiveReaderClose = await page.evaluate(() => {
		const tab = [...document.querySelectorAll('[role="tab"][aria-selected="false"]')].find(e => e.textContent === 'Showcase reader');
		return `[data-right-panel-tab-close="${tab.dataset.rightPanelTab}"]`;
	});
	await page.hover(inactiveReaderClose); await click(inactiveReaderClose);
	assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', e => e.dataset.rightPanelTab), proofTab.id, 'closing an inactive tab leaves active selection unchanged');
	await click(`[aria-label="Close ${proofTab.title}"]`); await clickPanelAction();
	await focusMenu(); await selectTab('Side question');
	await assertPanelFocus("Select tab from popup focus");
	await selectOther(); await focusMenu(); await page.$eval('[aria-label="Close Showcase reader"]', e => e.click());
	await assertPanelFocus("Close tab from popup focus"); await clickPanelAction();
	await focusMenu(); await page.$eval('[aria-label="Hide right panel"]', e => e.click());
	await page.waitForSelector(panel, { hidden: true });
	await page.waitForSelector('[role="menu"]', { hidden: true });
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Show right panel');
	await click('[aria-label="Show right panel"]'); await check('Revealed split');
	assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', e => e.textContent), 'Showcase reader');
	assert.equal(await page.$eval(helper, e => e.value), 'Native retained draft');
	await page.focus('[aria-label="Resize right panel"]');
	await page.keyboard.press("Tab");
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Resize right panel", "Tab does not move focus into the header");
	await tabChord("Shift");
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Resize right panel", "Shift+Tab does not move focus either");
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
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 }); await clickPanelAction(); await selectOther(); await click('[aria-label="Float side conversation"]'); await visible('[data-testid="side-thread-popover"]');
	assert.equal(await page.$eval(helper, e => e.value), "Native retained draft");
	await click('[aria-label="Close side conversation"]'); await page.waitForSelector('[data-testid="side-thread-popover"]', { hidden: true });
	await click('[aria-label="UI Showcase"]'); await page.waitForFunction(() => location.pathname.includes("/plugins/ui-showcase/gallery"));
	await page.waitForSelector(panel, { hidden: true }); await clickPanelAction();
	assert.equal(await check("Plugin view split"), 352, 'a fresh exact view uses its own default width');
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
	// Use the runnable Showcase, not the proof fixture, for the authoring lifecycle.
	const openGalleryPanel = id => `[data-showcase="gallery"] [data-example="${id}"] button`;
	const activeDraft = `${activeEntry} [data-example="panel-draft-retained-field"] input`;
	const typePanelDraft = async text => {
		await click(activeDraft);
		await page.keyboard.press('Home'); await page.keyboard.down('Shift'); await page.keyboard.press('End'); await page.keyboard.up('Shift');
		await page.type(activeDraft, text); await page.keyboard.press('Enter');
		assert.equal(await page.$eval(activeDraft, e => e.value), text);
	};
	await click(openGalleryPanel('open-panel')); await typePanelDraft('Reader draft this visit');
	await clickPanelAction();
	assert.deepEqual(await tabTitles(), ['Showcase reader'], 'gallery and top bar open the same registered Reader');
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Reader draft this visit');
	await click(openGalleryPanel('open-second-panel')); await typePanelDraft('Notes draft this visit');
	await click(openGalleryPanel('open-temporary-panel')); await typePanelDraft('Temporary draft this visit');
	assert.deepEqual(await tabTitles(), ['Showcase reader', 'Showcase notes', 'Showcase temporary panel']);
	await selectTab('Showcase reader');
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Reader draft this visit');
	await selectTab('Showcase notes');
	await click('[aria-label="Hide right panel"]'); await settleMotion();
	await click('[aria-label="Show right panel"]'); await settleMotion();
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Notes draft this visit');
	await selectTab('Showcase temporary panel');
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Temporary draft this visit');
	await selectTab('Showcase notes');
	await click('[aria-label="Hide right panel"]'); await settleMotion();
	await click('a[href="/"]'); await page.waitForFunction(() => location.pathname === "/");
	assert.deepEqual(await tabTitles(), [], 'gallery panels cannot appear in another exact view');
	await click('[aria-label="UI Showcase"]'); await page.waitForFunction(() => location.pathname.includes('/plugins/ui-showcase/gallery'));
	await visible('[aria-label="Show right panel"]');
	assert.deepEqual(await tabTitles(), ['Showcase reader', 'Showcase notes']);
	assert.equal(await page.$eval('[data-right-panel]', e => e.hidden), true);
	await click('[aria-label="Show right panel"]'); await settleMotion();
	assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', e => e.textContent), 'Showcase notes');
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Retained local text');
	await typePanelDraft('Notes draft before reload');
	await click(openGalleryPanel('open-temporary-panel'));
	await selectTab('Showcase notes');
	await page.reload({ waitUntil: 'domcontentloaded' }); await visible(activeDraft);
	assert.deepEqual(await tabTitles(), ['Showcase reader', 'Showcase notes']);
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Retained local text');
	await click('[aria-label="Close Showcase notes"]');
	await page.reload({ waitUntil: 'domcontentloaded' }); await visible(activeDraft);
	assert.deepEqual(await tabTitles(), ['Showcase reader'], 'an explicit close forgets only its own registered tab');
	assert.equal(await page.$eval(activeDraft, e => e.value), 'Retained local text');
	await click('[aria-label="Close Showcase reader"]');
	console.log('Showcase restores exact per-view tabs and fresh content, keeps same-visit drafts, and forgets temporary/closed tabs');
	const folderFilter = '[data-testid="graph-folder-filter"]', filterPanel = '[data-testid="graph-folder-filter-panel"]';
	const camera = { x: 120, y: 10, k: 1 };
	// At this camera position the real node card overlaps the filter trigger
	// and dropdown. Mount with the sidebar closed so its initial reveal can't
	// move the canvas center away from the fixture's camera position.
	await page.evaluate(camera => {
		localStorage.setItem('lh:sidebar-open', '0');
		localStorage.setItem('lh.graph.camera.v1', JSON.stringify(camera));
	}, camera);
	await goto('/'); await visible(folderFilter);
	const nodePoint = await page.$eval('main canvas', (canvas, camera) => {
		const rect = canvas.getBoundingClientRect();
		return { x: rect.x + camera.x, y: rect.y + camera.y };
	}, camera);
	await page.mouse.move(nodePoint.x, nodePoint.y);
	await page.waitForFunction(() => document.querySelector('main canvas').style.cursor === 'pointer');
	await page.mouse.click(nodePoint.x, nodePoint.y);
	await page.waitForFunction(() => [...document.querySelectorAll('main .lh-no-drag')].some(card => card.textContent.includes('Synthetic node')));
	const triggerHits = (selector, text) => page.$eval(folderFilter, (trigger, selector, text) => {
		const r = trigger.getBoundingClientRect();
		const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(selector);
		return !!hit && (!text || hit.textContent.includes(text));
	}, selector, text);
	const cardWins = await triggerHits('main .lh-no-drag', 'Synthetic node');
	await page.focus(folderFilter); await page.keyboard.press('ArrowDown'); await visible(filterPanel);
	assert.ok(await page.$eval(filterPanel, popup => {
		const r = popup.getBoundingClientRect();
		return popup.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
	}), 'the open folder popup still wins hits over the node card');
	await page.keyboard.press('Escape'); await page.waitForSelector(filterPanel, { hidden: true });
	await page.mouse.click(nodePoint.x + 400, nodePoint.y + 200);
	// The macOS traffic-light gutter moves the trigger into Search nodes
	// at narrow widths. The synthetic window chrome must not change who wins.
	await page.setViewport({ width: 560, height: 720 });
	await page.evaluate(() => {
		document.documentElement.classList.add('lh-electron');
		document.documentElement.dataset.lhPlatform = 'darwin';
	});
	const search = '[aria-label="Search nodes"]';
	await visible(search);
	await delay(250); // The synthetic gutter animates in with the toggle's margin.
	const searchWins = await triggerHits(search);
	assert.deepEqual({ cardWins, searchWins }, { cardWins: true, searchWins: true }, 'the filter trigger yields hits to the node card and narrow graph search');
	await page.evaluate(() => {
		document.documentElement.classList.remove('lh-electron');
		delete document.documentElement.dataset.lhPlatform;
	});
	await page.setViewport({ width: 1440, height: 900 });
	await click('[aria-label="Open sidebar"]');
	await clickPanelAction(); await check('Graph split');
	await click(folderFilter); await visible(filterPanel);
	// Open without pointerdown so the filter panel isn't already dismissed
	// by an outside click. A painted cover must win both hit tests.
	await page.$eval('[aria-label="Panel proof cover"]', button => button.click()); await visible(bodyCover);
	const filterPoint = await page.$eval(folderFilter, (trigger, panel, cover) => {
		const underneath = node => {
			const rect = node.getBoundingClientRect();
			const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
			return { x, y, covered: !!document.elementFromPoint(x, y)?.closest(cover) };
		};
		trigger.focus();
		return { ...underneath(trigger), panelCovered: underneath(document.querySelector(panel)).covered, focused: document.activeElement === trigger };
	}, filterPanel, bodyCover);
	assert.ok(filterPoint.covered && filterPoint.panelCovered && !filterPoint.focused, 'graph filter and open panel stay behind the cover, without focus');
	await page.mouse.click(filterPoint.x, filterPoint.y);
	await visible(bodyCover);
	assert.equal(await page.$eval(folderFilter, trigger => trigger.getAttribute('aria-expanded')), 'true', 'covered click cannot toggle the filter');
	await page.keyboard.press('Escape'); await page.waitForSelector(bodyCover, { hidden: true });
	await click(folderFilter); await page.waitForSelector(filterPanel, { hidden: true });
	console.log('Graph folder filter and open panel yield paint, clicks and focus to the page cover');
	await syntheticWco(138);
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	await assertRevealClear(138, true);
	await click('[aria-label="Show right panel"]'); await check('Graph reveal');
	const checkCoverWithoutCompanion = async closeLabel => {
		const close = '[data-page-surface-frame][aria-label="Panel proof cover"] [data-page-surface-corner-close]';
		await click('[aria-label="Panel proof cover"]'); await visible(close);
		await assertCoverCloseClear(close); // the visible split owns the native right edge
		await click(`[aria-label="${closeLabel}"]`); await page.waitForSelector(panel, { hidden: true });
		assert.equal(await page.$('[data-right-panel-motion]'), null, 'last X beside a cover closes without motion');
		assert.equal(await page.$eval('[data-right-panel-reveal]', e => e.hidden), true);
		await assertCoverCloseClear(close, 138); // WCO only, no phantom reveal offset
		await click(close); await page.waitForSelector(close, { hidden: true });
	};
	await checkCoverWithoutCompanion('Close Showcase reader'); await syntheticWco(0);
	await goto("/chat/chat_panel_practice"); await clickPanelAction(); await check("Practice split"); await click('[aria-label="Close Showcase reader"]');
	await goto("/chat/new"); await click('[aria-label="Panel proof"]'); await check("New draft split");
	await syntheticWco(138);
	await click('[aria-label="Hide right panel"]'); await page.waitForSelector(panel, { hidden: true });
	await assertRevealClear(138);
	await click('[aria-label="Show right panel"]'); await check('New draft reveal');
	await checkCoverWithoutCompanion(`Close ${await page.$eval('[role="tab"][aria-selected="true"]', tab => tab.textContent)}`); await syntheticWco(0);
	// Many actual plugin mounts at normal and cramped panel widths. Tab
	// hover changes label truncation, not the allocated outer rectangles.
	await goto('/chat/chat_panel_teach'); await actionReady();
	await visible(activeDraft);
	assert.deepEqual(await tabTitles(), ['Showcase reader'], 'the native action remembers its exact session opening');
	assert.deepEqual(await panelState(), { checked: false, selected: ['a'], confidence: 50 }, 'returning mounts fresh reader controls');
	await click('[aria-label="Close Showcase reader"]');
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
	// The Plan was pinned earlier, so it would open as a tab again. The checks
	// from here on are for its cover.
	assert.equal(await page.evaluate(key => {
		const saved = localStorage.getItem(key); if (saved === 'docked') localStorage.removeItem(key); return saved;
	}, 'lh:page-widget-dock:["native-plan"]'), 'docked', 'closing the pinned Plan keeps the Pin choice');
	// Unlike the desktop, a browser can retain a companion in a very narrow
	// split. Fit and the wrapping Plan controls must remain reachable there.
	await goto('/chat/chat_panel_teach_plan'); await click('[aria-label="Panel proof"]'); await settleMotion();
	await click('[data-testid="plan-chip"]'); await visible(planClose); await assertPlanFit();
	await page.setViewport({ width: 640, height: 750 }); await check('Plan narrow browser split');
	assert.ok((await bounds()).main.width <= 128.5, 'cramped main pane exercises wrapping controls');
	await assertPlanFit();
	await page.setViewport({ width: 1440, height: 900 }); await check('Plan restored browser split'); await assertPlanFit();
	await click(planClose); await page.waitForSelector(planFrame, { hidden: true });
	// Sidebar suppression is Electron-specific; simulate its UA in a new
	// renderer and the smallest zoomed CSS viewport (640 physical / 2).
	await page.setUserAgent(`${await browser.userAgent()} Electron/fixture`);
	const mockExpansion = () => page.evaluate(() => {
		window.panelExpansionRequests = [];
		window.lh = { expandWindow(width) { window.panelExpansionRequests.push(width); } };
	});
	const requests = () => page.evaluate(() => window.panelExpansionRequests);
	const waitHidden = async () => { await page.waitForSelector(panel, { hidden: true }); await visible('[data-right-panel-reveal]:not([hidden])'); };
	await goto('/chat/chat_panel_teach'); await actionReady(); await mockExpansion();
	// A full reload restores the previously docked native identity, not its
	// unsent draft or the ephemeral proof tabs. Width belongs to this view.
	await visible('[data-testid="side-thread-panel"]'); await visible(helper);
	assert.equal(await page.$eval(helper, e => e.value), '');
	assert.equal(await page.$$eval('[data-right-panel-entry]', entries => entries.length), 1);
	assert.ok(Math.abs(await check('Reloaded native split') - desired) < 2);
	await page.type(helper, 'Retained at narrow desktop');
	await clickPanelAction(); await syntheticWco(184);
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
		const coverClose = '[data-page-surface-frame][aria-label="Panel proof cover"] [data-page-surface-corner-close]';
		const proofDraft = `${activeEntry} input[aria-label^="Proof draft "]`;
		const chromeLess = route === '/' || route === '/chat/new';
		if (chromeLess) {
			await click('[aria-label="Panel proof cover"]'); await visible(coverClose);
			await assertCoverCloseClear(coverClose);
			await click(proofDraft); await page.type(proofDraft, 'Still interactive beside cover');
			await syntheticWco(138);
			await click('[aria-label="Hide right panel"]'); await assertRevealClear(138, graph);
			await assertCoverCloseClear(coverClose, 138, true);
			await assertCoverShowMotionClear(coverClose, 138, label);
			await assertCoverCloseClear(coverClose); // no reservation once settled
			if (label === 'Graph') {
				await click('[aria-label="Hide right panel"]'); await assertRevealClear(138, graph);
				await assertCoverShowMotionClear(coverClose, 138, `${label} Show/Hide/Show`, true);
				await assertCoverCloseClear(coverClose);
			}
		}
		if (session) {
			await visible('[data-testid="plan-chip"]'); await visible(pluginActions);
			await click('[data-testid="plan-chip"]'); await visible(planClose); await settleMotion(); await assertPlanFit();
			if (label === 'Teaching') {
				await assertPlanInteraction();
				await click('[aria-label="Panel proof cover"]'); await visible(coverClose);
				assert.ok(await page.$eval(planFrame, frame => frame.inert), 'a later cover retains but blocks Plan');
				await click(proofDraft); await page.type(proofDraft, 'Interactive companion beside Plan');
				await click(coverClose); await page.waitForSelector(coverClose, { hidden: true });
				await assertPlanFit();
			}
			await click(planClose); await page.waitForSelector(planFrame, { hidden: true });
			// Force real rail overflow in the cramped case even as session chrome changes.
			await page.$eval('[data-testid="plan-chip"]', node => { node.style.minWidth = `${node.getBoundingClientRect().width + 72}px`; });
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
			// The native cover has the same pinned close, below main chrome,
			// so no floating-header/WCO offset is needed even at high zoom.
			await click('[data-testid="plan-chip"]'); await visible(planClose); await assertPlanFit();
			const corners = await page.$eval(planCanvas, canvas => {
				const r = canvas.getBoundingClientRect();
				return [r.left + 2, r.right - 2].flatMap(x => [r.top + 2, r.bottom - 2].map(y =>
					({ x, y, hitsCanvas: document.elementFromPoint(x, y) === canvas })));
			});
			for (const { x, y, hitsCanvas } of corners) {
				assert.equal(hitsCanvas, true, 'the canvas receives clicks right up to each corner');
				await page.mouse.click(x, y);
				assert.ok(await page.$(planFrame), 'edge clicks never dismiss the Plan');
			}
			await page.keyboard.press('Escape'); await page.waitForSelector(planFrame, { hidden: true });
			if (label === 'Teaching') {
				const ring = '[data-testid="coverage-ring"]', detail = '[data-testid="coverage-ring-popover"]';
				await click(ring); await visible(detail);
				assert.ok(await page.$eval(detail, node => {
					const b = node.getBoundingClientRect();
					return b.width === 256 && node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
				}), 'the same 256px native coverage card paints outside the clipped header rail');
				assert.ok(await page.$eval(ring, button => document.activeElement === button), 'coverage does not autofocus content');
				await click(ring); await page.waitForSelector(detail, { hidden: true });
			}
			const mixed = '[data-testid="plugin-top-bar-popover"]';
			const popup = calculatorPopup;
			assert.equal(await page.$(calculator), null, 'overflowed control has no hidden duplicate mount');
			await click(moreActions); await visible(mixed);
			await click(`${mixed} ${calculator}`); await visible(popup);
			await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), {}, `${popup} input`);
			await page.keyboard.type('12 * 8'); await page.keyboard.press('Enter');
			assert.equal(await page.$eval(`${popup} output`, output => output.value), '96');
			assert.ok(await page.$eval(popup, node => {
				const b = node.getBoundingClientRect();
				return b.x >= 7 && b.right <= innerWidth - 7 && b.y >= 7 && b.bottom <= innerHeight - 7 &&
					node.contains(document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2));
			}), `${label}: calculator remains painted and within narrow viewport`);
			await page.keyboard.press('Escape'); await page.waitForSelector(popup, { hidden: true });
			assert.ok(await page.$(mixed), 'one Escape closes only the child popup');
			await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), {}, `${mixed} ${calculator}`);
			await page.keyboard.press('Escape'); await page.waitForSelector(mixed, { hidden: true });
			await assertRevealClear(69, graph);
		}
		if (chromeLess) await assertCoverCloseClear(coverClose, 69, true);
		await click('[aria-label="Show right panel"]'); assert.deepEqual(await requests(), [617]); await waitHidden();
		if (chromeLess) {
			await click(coverClose); await page.waitForSelector(coverClose, { hidden: true });
			await assertRevealClear(69, graph);
		}
		await page.setViewport({ width: 617, height: 600 }); await visible(panel);
		if (chromeLess) assert.equal(await page.$eval(proofDraft, e => e.value), 'Still interactive beside cover');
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
	assert.deepEqual(coverMotionFailures, [], 'all chrome-less covers must stay clear of WCO throughout Show motion');
	// Exercise the entire desktop zoom ladder at the smallest native window
	// with worst-case shared chrome: native selected, More and pin visible,
	// Hide and exact active X at all supported WCO widths.
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
	await goto('/chat/chat_panel_teach'); await mockExpansion(); await actionReady();
	await visible('[data-testid="side-thread-panel"]'); await visible(panel);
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
	// A separate view opens two opt-in factories, one old-style ephemeral
	// tab and a local draft. Only the registered layout survives a reload.
	await syntheticWco(0); await page.setViewport({ width: 1440, height: 900 });
	await goto('/chat/chat_panel_practice'); await click('[aria-label="Remembered panels"]');
	await visible('[aria-label="Saved reading draft"]');
	await page.type('[aria-label="Saved reading draft"]', 'Do not persist this');
	await click('[aria-label="Panel proof"]');
	await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent === 'Saved reading').click());
	await visible('[aria-label="Saved reading draft"]');
	const rememberedWidth = await check('Registered split before reload');
	await click('[aria-label="Hide right panel"]'); await settleMotion();
	await goto('/chat/chat_panel_practice'); await waitHidden();
	await page.waitForFunction(() => document.querySelectorAll('[data-right-panel-entry]').length === 2);
	assert.deepEqual(await page.$$eval('[role="tab"]', nodes => nodes.map(n => n.textContent)), ['Saved reading', 'Saved notes']);
	assert.equal(await activeTitle(), 'Saved reading');
	assert.equal(await page.$eval('[aria-label="Saved reading draft"]', e => e.value), '');
	assert.equal(await page.$eval('[data-saved-surface]', e => e.dataset.savedSurface), 'session');
	await click('[aria-label="Show right panel"]');
	assert.ok(Math.abs(await check('Registered split after reload') - rememberedWidth) < 2);
	await click('[aria-label="Close Saved reading"]'); await click('[aria-label="Close Saved notes"]');
	await goto('/chat/chat_panel_practice'); await actionReady();
	assert.equal(await page.$('[data-right-panel-entry]'), null);
	// Reopen with a saved active native dock and hold its validation GET.
	// Chrome must preserve real keyboard focus in an already-used fallback.
	const reading = '[aria-label="Saved reading draft"]', docked = '[data-testid="side-thread-panel"]';
	await click('[aria-label="Remembered panels"]'); await visible(reading);
	// The last explicit Pin earlier in this proof remains the preferred mode, even across sessions.
	await click('[data-testid="side-conversation-button"]'); await visible(docked);
	assert.equal(await activeTitle(), 'Side question');
	const savedPracticeSelection = () => page.evaluate(() => {
		const { active, recent } = JSON.parse(localStorage.getItem('lh:right-panel-layout')).views.find(view => view.key[1] === 'chat_panel_practice').layout;
		return { active, recent };
	});
	const savedSelection = await savedPracticeSelection();
	for (const use of ['type', 'type-hide-show', 'untouched', 'synthetic input', 'focus only', 'select']) {
		holdSideChats = true;
		await Promise.all([
			page.waitForRequest(request => request.method() === 'GET' && new URL(request.url()).pathname === practiceSideChats),
			goto('/chat/chat_panel_practice'),
		]);
		await visible(reading);
		assert.ok(heldSideChats.length > 0);
		assert.equal(await page.$(docked), null);
		assert.equal(await activeTitle(), 'Saved reading');
		const promote = use === 'untouched' || use === 'synthetic input';
		let focusTarget = promote ? '[data-file-path-input]' : reading;
		let draft = '';
		if (use === 'select') await click('[role="tab"][aria-selected="true"]');
		await page.focus(focusTarget);
		if (use === 'synthetic input') {
			draft = 'Plugin hydrated value';
			await page.$eval(reading, (input, value) => {
				input.value = value;
				input.dispatchEvent(new Event('input', { bubbles: true }));
			}, draft);
		} else if (use.startsWith('type')) {
			draft = 'Working in the live fallback';
			await page.type(reading, draft);
		}
		if (use === 'type-hide-show') {
			await click('[aria-label="Hide right panel"]'); await settleMotion();
			focusTarget = '[aria-label="Show right panel"]';
		}
		assert.equal(await page.$eval(focusTarget, node => node === document.activeElement), true);
		holdSideChats = false;
		for (const request of heldSideChats.splice(0)) await request.continue();
		await page.waitForSelector(docked);
		assert.equal(await activeTitle(), promote ? 'Side question' : 'Saved reading');
		assert.equal(await page.$eval(docked, node => node.closest('[data-right-panel-entry]').hidden), !promote);
		assert.equal(await page.$eval(focusTarget, node => node === document.activeElement), true);
		if (use === 'type-hide-show') {
			assert.deepEqual(await savedPracticeSelection(), savedSelection);
			await click('[aria-label="Show right panel"]'); await visible(reading); await settleMotion();
			assert.equal(await activeTitle(), 'Saved reading');
			assert.equal(await page.$eval(docked, node => node.closest('[data-right-panel-entry]').hidden), true);
		}
		assert.equal(await page.$eval(reading, input => input.value), draft);
		const selected = ['plugin', 'panel-proof', 'reading'];
		assert.deepEqual(await savedPracticeSelection(), use === 'select'
			? { active: selected, recent: [...savedSelection.recent.filter(id => id.at(-1) !== 'reading'), selected] }
			: savedSelection);
	}
	console.log('Delayed native restore preserves live focus/draft, ignores synthetic input, and keeps Show visibility-only');
	const screenshotDir = process.env.LH_PLAN_SCREENSHOTS_DIR;
	if (screenshotDir) {
		fs.mkdirSync(screenshotDir, { recursive: true });
		await page.setUserAgent(await browser.userAgent());
		await syntheticWco(0);
		for (const [mode, theme] of [['dark', 'default'], ['light', 'ivory']]) {
			assert.equal(await page.evaluate(async theme => (await fetch('/api/settings/appearance', {
				method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme }),
			})).status, theme), 200);
			await page.setViewport({ width: 1440, height: 900 });
			await goto('/chat/chat_panel_teach_plan'); await visible(`html.${mode}`);
			await visible('[aria-label="Panel proof"]'); // client activation, not just SSR paint
			await page.waitForSelector(panel, { hidden: true });
			await click('[data-testid="plan-chip"]'); await visible(planClose);
			const screenshot = async (width, height, open) => {
				await page.setViewport({ width, height }); await settleMotion();
				assert.equal(!!await page.$(panel), open);
				await page.mouse.move(0, 0); await assertPlanFit();
				await page.screenshot({ path: path.join(screenshotDir, `${mode}-${width}x${height}-panel-${open ? 'open' : 'closed'}.png`) });
			};
			await screenshot(1440, 900, false);
			await screenshot(900, 680, false);
			await page.setViewport({ width: 1440, height: 900 });
			await click('[aria-label="Panel proof"]'); await visible(panel);
			await screenshot(1440, 900, true);
			await screenshot(640, 750, true);
		}
		console.log('Plan screenshots:', screenshotDir);
	}
	// Dragging tabs splits the panel. A frame in a tab reloads if it is ever
	// moved in the document, so one here counts its loads.
	await syntheticWco(0); await page.setViewport({ width: 1600, height: 900 });
	await goto('/chat/chat_panel_teach'); await click('[aria-label="Remembered panels"]');
	await visible('[aria-label="Saved reading draft"]'); await settleMotion();
	// The checks above left two tabs open here, which come back.
	const teachTabs = ['Side question', 'Showcase reader', 'Saved reading', 'Saved notes'];
	await page.waitForFunction(count => document.querySelectorAll('[data-right-panel] [role="tab"]').length === count, {}, teachTabs.length);
	assert.deepEqual(await tabTitles(), teachTabs);
	for (const close of ['Close Showcase reader', 'Close side conversation']) await page.$eval(`[aria-label="${close}"]`, button => button.click());
	await page.waitForFunction(() => document.querySelectorAll('[data-right-panel-entry]').length === 2);
	assert.deepEqual(await tabTitles(), ['Saved reading', 'Saved notes']); assert.equal(await activeTitle(), 'Saved reading');
	await page.evaluate(() => new Promise(resolve => {
		const frame = document.createElement('iframe'); frame.dataset.splitFrame = ''; frame.srcdoc = '<input>'; window.__splitFrameLoads = 0;
		frame.addEventListener('load', () => { window.__splitFrameLoads++; resolve(); });
		document.querySelector('[aria-label="Saved reading draft"]').after(frame);
	}));
	await page.type('[aria-label="Saved reading draft"]', 'kept');
	const splitLayout = () => page.evaluate(() => {
		const rect = element => { const { left, right, top, bottom, width } = element.getBoundingClientRect(); return { left, right, top, bottom, width }; };
		return [...document.querySelectorAll('[data-right-panel] [data-lh-panel="side"]')].map(frame => {
			const inPanel = selector => [...document.querySelectorAll(`${selector}[data-right-panel-in="${frame.dataset.rightPanelIn}"]`)].filter(element => element !== frame);
			return { ...rect(frame), header: rect(inPanel('[data-right-panel-header]')[0]), tabs: [...inPanel('[data-right-panel-header]')[0].querySelectorAll('[role="tab"]')].map(tab => tab.textContent),
				shown: inPanel('[data-right-panel-entry]').filter(element => !element.hidden).map(rect) };
		});
	});
	const tabPoint = title => page.evaluate(title => { const r = [...document.querySelectorAll('[data-right-panel-tab]')].find(tab => tab.textContent === title).getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; }, title);
	// `preview`: a line 'between' tabs, or the 'half' or 'whole' of the panel under the pointer.
	const dragTab = async (title, x, y, preview) => {
		const under = (await splitLayout()).find(item => x >= item.left && x < item.right);
		await page.mouse.move(...await tabPoint(title)); await page.mouse.down(); await page.mouse.move(x, y, { steps: 8 });
		const drop = await page.$eval('[data-right-panel-drop]', drop => { const { left, right } = drop.getBoundingClientRect(); return { kind: drop.dataset.rightPanelDrop, left, right }; });
		assert.equal(drop.kind, preview === 'between' ? 'between' : 'area');
		if (preview !== 'between') {
			const middle = (under.left + under.right) / 2, left = preview === 'half' && x > middle ? middle : under.left, right = preview === 'half' && x < middle ? middle : under.right;
			assert.ok(Math.abs(drop.left - left) < 1 && Math.abs(drop.right - right) < 1, `the preview is the ${preview} of the panel under the pointer ${JSON.stringify({ drop, under })}`);
		}
		await page.mouse.up(); await delay(150);
		assert.equal(await page.$('[data-right-panel-tab-drag]'), null);
		assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-right-panel-tab]')?.textContent), title, 'a dragged tab keeps focus');
	};
	const tabsByPanel = async () => (await splitLayout()).map(item => item.tabs);
	const checkSplit = async label => {
		const width = await check(label), panels = await splitLayout();
		for (const [index, item] of panels.entries()) {
			assert.equal(item.shown.length, 1, `${label}: each panel shows one tab`);
			const [content] = item.shown;
			assert.ok(Math.abs(content.left - item.left) < 1 && Math.abs(content.right - item.right) < 1 && Math.abs(content.top - item.header.bottom) < 1 && Math.abs(content.bottom - item.bottom) < 1, `${label}: content fills its panel ${JSON.stringify(item)}`);
			assert.ok(item.width >= 238, `${label}: panels keep their minimum`);
			if (index) assert.ok(Math.abs(item.left - panels[index - 1].right - 1) < 1, `${label}: panels are adjacent`);
		}
		return { width, panels };
	};
	const [first] = await splitLayout();
	await page.mouse.move(first.left, 500); await page.mouse.down(); await page.mouse.move(first.right - 900, 500, { steps: 6 }); await page.mouse.up(); await delay(150);
	const [only] = await splitLayout(), wholeWidth = await check('One wide panel');
	const sameWidth = (width, label) => assert.ok(Math.abs(width - wholeWidth) < 2, `${label}: the main column keeps its width`);
	await dragTab('Saved reading', only.right - 30, 500, 'half');
	assert.deepEqual(await tabsByPanel(), [['Saved notes'], ['Saved reading']]);
	const two = await checkSplit('Split into two panels');
	sameWidth(two.width, 'split');
	const divider = two.panels[1].left;
	await page.mouse.move(divider, 500); await page.mouse.down(); await page.mouse.move(divider - 60, 500, { steps: 6 }); await page.mouse.up(); await delay(150);
	const resized = await checkSplit('Divider between panels');
	assert.ok(Math.abs(resized.panels[1].width - two.panels[1].width - 60) < 2 && Math.abs(resized.width - two.width) < 2, 'a divider moves width between its two panels');
	await click('[aria-label="Saved reading draft"]'); await click('[aria-label="Panel proof"]');
	const third = 'Proof 1 — long reference title';
	assert.deepEqual(await tabsByPanel(), [['Saved notes'], ['Saved reading', third]], 'a new tab opens in the panel used last');
	await dragTab(third, resized.panels[0].left + 30, 500, 'half');
	assert.deepEqual(await tabsByPanel(), [[third], ['Saved notes'], ['Saved reading']]);
	sameWidth((await checkSplit('Split into three panels')).width, 'second split');
	await page.setViewport({ width: 1000, height: 900 }); await delay(300);
	assert.ok((await tabsByPanel()).length < 3, 'panels without room join the one before');
	await checkSplit('Three panels in a narrow window');
	await page.setViewport({ width: 1600, height: 900 }); await delay(300);
	assert.deepEqual(await tabsByPanel(), [[third], ['Saved notes'], ['Saved reading']]);
	// Dropped in the middle of another, a panel with one tab switches places with it.
	const centre = item => (item.left + item.right) / 2, before = await splitLayout();
	const samePlaces = async label => { for (const [index, item] of (await splitLayout()).entries()) assert.ok(Math.abs(item.left - before[index].left) < 1 && Math.abs(item.right - before[index].right) < 1, `${label}: no line moves`); };
	await dragTab(third, centre(before[2]), 500, 'whole');
	assert.deepEqual(await tabsByPanel(), [['Saved reading'], ['Saved notes'], [third]]);
	sameWidth((await checkSplit('Switched panels')).width, 'switching'); await samePlaces('switched');
	await dragTab(third, centre(before[0]), 500, 'whole');
	assert.deepEqual(await tabsByPanel(), [[third], ['Saved notes'], ['Saved reading']]); await samePlaces('switched back');
	// Drop between tabs, right of the only one there.
	const [, middle] = await splitLayout();
	await dragTab('Saved reading', middle.right - 20, middle.top + 30, 'between');
	assert.deepEqual(await tabsByPanel(), [[third], ['Saved notes', 'Saved reading']]);
	sameWidth((await checkSplit('Merged panels')).width, 'merge');
	assert.equal(await page.$eval('[aria-label="Saved reading draft"]', input => input.value), 'kept');
	assert.equal(await page.evaluate(() => window.__splitFrameLoads), 1, 'moving a tab never reloads a frame in it');
	await click(`[aria-label="Close ${third}"]`); await dragTab('Saved notes', (await splitLayout())[0].left + 30, 500, 'half');
	await goto('/chat/chat_panel_teach'); await page.waitForFunction(() => document.querySelectorAll('[data-right-panel-entry]').length === 2);
	assert.deepEqual(await tabsByPanel(), [['Saved notes'], ['Saved reading']], 'the split is remembered');
	sameWidth((await checkSplit('Split after reload')).width, 'closing, splitting and reloading');
	if (process.env.LH_SPLIT_SCREENSHOT) await page.screenshot({ path: process.env.LH_SPLIT_SCREENSHOT });
	// Four panels, where there is only room for two: the last three are one.
	const proof = n => `Proof ${n} — long reference title`, openBeside = async input => { await click(`[aria-label="${input}"]`); await click('[aria-label="Panel proof"]'); await settleMotion(); };
	await openBeside('Saved reading draft'); await dragTab(proof(1), (await splitLayout())[0].left + 30, 500, 'half');
	await openBeside('Saved reading draft'); await dragTab(proof(2), (await splitLayout())[1].left + 30, 500, 'half');
	// Each new tab hides the one before it in that panel.
	for (const input of ['Saved reading draft', 'Proof draft 3', 'Proof draft 4']) await openBeside(input);
	const tail = ['Saved reading', proof(3), proof(4), proof(5)];
	assert.deepEqual(await tabsByPanel(), [[proof(1)], [proof(2)], ['Saved notes'], tail]);
	const beside = 1600 - (await bounds()).body.width;
	const wide = async () => { await page.setViewport({ width: 1600, height: 900 }); await delay(300); };
	const roomForTwo = async () => { await page.setViewport({ width: Math.round(beside + 900), height: 900 }); await delay(300); };
	const joinedMore = '[data-right-panel-last] [data-right-panel-more]', menuItem = '[data-testid="right-panel-more-menu"] [role="menuitem"]';
	for (const from of ['menu', 'button']) {
		await roomForTwo();
		assert.deepEqual(await tabsByPanel(), [[proof(1)], [proof(2), 'Saved notes', ...tail]], 'the panels without room are joined');
		const trigger = await page.$(joinedMore);
		if (from === 'menu') { await click(joinedMore); await visible(menuItem); await page.focus(menuItem); }
		else await page.focus(joinedMore);
		assert.ok(await page.evaluate(selector => document.activeElement?.matches(selector), from === 'menu' ? menuItem : joinedMore));
		await wide();
		assert.deepEqual(await tabsByPanel(), [[proof(1)], [proof(2)], ['Saved notes'], tail]);
		assert.equal(await page.$('[data-testid="right-panel-more-menu"]'), null);
		// The last panel may have a More of its own now, but not this one.
		assert.equal(await trigger.evaluate(button => button.isConnected), false, 'the More of the joined panels is gone');
		assert.equal(await page.evaluate(() => { const entry = document.activeElement?.closest('[data-right-panel-entry]'); return entry && !entry.hidden ? document.getElementById(entry.getAttribute('aria-labelledby'))?.textContent : document.activeElement?.outerHTML.slice(0, 200); }), proof(5), `focus on the More ${from} goes to the shown content`);
	}
	const fourWidth = await check('Four panels');
	await roomForTwo();
	const [, joined] = await splitLayout(), narrowWidth = await check('Four panels in a narrow window');
	// There is no room for another panel there, so it switches with the one seen.
	await dragTab(proof(1), joined.right - 30, 500, 'whole');
	assert.deepEqual(await tabsByPanel(), [tail, [proof(2), 'Saved notes', proof(1)]]);
	assert.ok(Math.abs(await check('Switched panels in a narrow window') - narrowWidth) < 2, 'the main column keeps its width in a narrow window');
	await wide();
	assert.deepEqual(await tabsByPanel(), [tail, [proof(2)], ['Saved notes'], [proof(1)]], 'and the others come back');
	assert.ok(Math.abs((await checkSplit('Joined panels apart again')).width - fourWidth) < 2, 'and the panels get the width back that they had');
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

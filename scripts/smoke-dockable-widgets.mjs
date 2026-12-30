/** Real-font, keyless Chromium smoke against a fresh loopback dev server.
 * First run npm run plugins:setup && npm run plugins:build-core.
 * Re-run with LH_DOCK_SMOKE_FALLBACK=1 to cover missing moveBefore.
 * Set LH_DOCK_SMOKE_PORT to use a specific loopback port. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { buildSubagentSteer } from "../src/core/contracts/jobs.ts";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

const root = path.resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.notEqual(process.platform, "win32", "Run on POSIX to isolate the owned process group");
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to local Chrome/Chromium");
assert.ok(fs.existsSync(path.join(root, "core-plugins")), "Stage core plugins first");
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lh-dock-smoke-"));
const data = path.join(home, "data"), auth = path.join(home, "auth.json");
const id = "dock-smoke";
const plugin = path.join(data, "plugins", id, "dist");
const chat = "chat_dock_smoke", planChat = "chat_dock_plan", demoChat = "chat_dock_demos", replayChat = "chat_dock_replay";
const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1" };
let server, browser, logs = "";
try {
	fs.mkdirSync(plugin, { recursive: true });
	fs.mkdirSync(path.join(data, "chats"));
	const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
	json(auth, {});
	json(path.join(data, "plugins-state.json"), { version: 1, communityEnabled: true, enabled: { [id]: true } });
	json(path.join(plugin, "manifest.json"), { apiVersion: 1, id, name: "Dock smoke", version: "0.1.0", minAppVersion: "0.4.1", main: "main.js" });
	fs.writeFileSync(path.join(plugin, "main.js"), `export function activate(ctx) {
  const stats = window.__dockSmoke = { logs: [], opens: {}, popovers: 0, entries: [] };
  let captured;
  const action = (id, name, run, location = 'sidebar') => {
    ctx.registerAction({ id, name, run }); ctx.placeAction({ id, actionId: id, location, ...(location === 'top-bar' ? {sessions:['teaching']} : {}) });
  };
  function open(method, title, dockable, target) {
    const life = new AbortController();
    const props = {title, content(root, signal) {
      stats.logs.push(['mount', title]);
      const ta = document.createElement('textarea'), editor = document.createElement('div'), cv = document.createElement('canvas'), frame = document.createElement('iframe'), anchor = document.createElement('button');
      ta.setAttribute('aria-label', title + ' draft'); ta.value = 'draft-abcdef';
      editor.contentEditable = 'true'; editor.setAttribute('aria-label', title + ' editor'); editor.textContent = 'editable text';
      cv.width=60; cv.height=30; cv.getContext('2d').fillRect(4,4,8,8);
      frame.srcdoc='<p>embedded editor</p>'; frame.style.height='45px';
      anchor.textContent='Widget popup'; anchor.onclick=()=>ctx.ui.openPopover(anchor,{ title: 'Nested widget popup', content(popup) {
        const menuAnchor = document.createElement('button'); menuAnchor.textContent='Open nested menu'; popup.append(menuAnchor);
        menuAnchor.onclick=()=>ctx.ui.openMenu(menuAnchor, { label:'Widget menu', items:[{key:'no-op',label:'No-op',onSelect(){}}] }, {signal:ctx.signal});
        return () => { stats.popovers++; };
      }, onClose(){ stats.logs.push(['popover close',title]); } }, {signal:ctx.signal});
      const scroller = document.createElement('div'); scroller.setAttribute('data-widget-scroll','');
      scroller.style.cssText='height:80px;overflow:auto'; const spacer=document.createElement('div'); spacer.style.height='250px'; scroller.append(spacer);
      root.append(ta,editor,cv,frame,anchor,scroller);
      stats.opens[title]={root,ta,editor,cv,frame,signal,life,anchor,scroller};
      root.addEventListener('focusout', event => { if (event.target===editor || event.target===ta) stats.logs.push(['blur',title]); });
      return () => { stats.logs.push(['cleanup',title]); };
    },onClose(){stats.logs.push(['close',title]);}};
    const options = {signal:life.signal, dockable};
    return target ? ctx.ui[method](target, props, options) : ctx.ui[method](props, options);
  }
  const remembered = (id, title, presentation) => ctx.registerPageWindow({ id, title, presentation, dockable:true, mount(root, context) {
    const input = document.createElement('input'); input.setAttribute('aria-label', title + ' draft'); root.append(input);
    stats.logs.push(['mount',title]); stats.opens[title]={root,input,signal:context.signal};
    return () => { stats.logs.push(['cleanup',title]); };
  }});
  const savedFloat = remembered('remembered-float', 'Remembered float', 'floating');
  const savedCover = remembered('remembered-cover', 'Remembered cover', 'surface');
  action('remembered-float', 'Open remembered float', () => savedFloat.open());
  action('remembered-cover', 'Open remembered cover', context => savedCover.open(context.surfaceTarget), 'top-bar');
  action('modal', 'Open docking proof modal', () => ctx.ui.openDialog({title:'Docking modal', content:document.createElement('div')}, {signal:ctx.signal}));
  action('float', 'Open dockable window', () => open('openFloatingWindow', 'Window proof', true));
  action('cover', 'Open dockable cover', () => open('openSurface', 'Cover proof', true));
  action('plain', 'Open ordinary cover', () => open('openSurface', 'Plain proof', false));
  action('other', 'Open other tab', () => ctx.ui.openSidePanel({title:'Other tab', content:document.createElement('div')}, {signal:ctx.signal}));
  action('second', 'Open second tab', () => ctx.ui.openSidePanel({title:'Second tab', content:document.createElement('div')}, {signal:ctx.signal}));
  action('capture', 'Capture dock target', context => { captured=context.surfaceTarget; }, 'top-bar');
  action('use', 'Use old dock target', () => {
    try { open('openFloatingWindow','Stale proof',true,captured); } catch (e) { stats.stale=e.message; }
  });
  action('inspect-transcript', 'Inspect replay transcript', context => { stats.transcript = context.view.transcript.map(row => row.id); }, 'top-bar');
  ctx.registerTranscriptEntryAction({ id: 'inspect-entry',
    button: entry => entry.kind === 'artifact' ? {label:'Inspect replay artifact'} : null,
    run: ({entry, signal}) => { stats.entries.push({id:entry.id, signal}); }
  });
}`);
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const at = "2026-11-01T00:00:00.000Z";
	const teach = (id, content) => ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, content, stopReason: "stop", timestamp: 2 });
	const tree = { nodes: [{ id: "alpha", title: "Alpha" }, { id: "beta", title: "Beta" }], edges: [{ from: "alpha", to: "beta" }], version: 1 };
	const planMessages = [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
		teach("plan", [{ type: "toolCall", id: "plan_init_call", name: "plan_init", arguments: { tree } }]),
		{ id: "plan_result", role: "toolResult", toolCallId: "plan_init_call", toolName: "plan_init", content: [{ type: "text", text: "ok" }], details: { ok: true, tree }, isError: false, timestamp: 2 },
		teach("teaching", [{ type: "text", text: "The teaching passage belongs to Alpha." }, { type: "toolCall", id: "alpha_check", name: "quiz", arguments: { type: "check", nodeId: "alpha", question: "Can Plan follow its link?", options: [{ label: "Yes" }, { label: "No" }], correctAnswer: "Yes", explanation: "Yes." } }]),
	];
	for (const [id, title] of [[chat, "Dock smoke lesson"], [planChat, "Another Plan lesson"]]) {
		json(path.join(data, "chats", id + ".json"), { version: 1, id, title, kind: "teach", createdAt: at, updatedAt: at, tree, messages: planMessages });
	}
	const demoHtml = `<!doctype html><body style="margin:0;height:160px"><button id="count" onclick="this.textContent = Number(this.textContent) + 1">0</button></body>`;
	json(path.join(data, "chats", demoChat + ".json"), { version: 1, id: demoChat, title: "Demo dock smoke", kind: "teach", createdAt: at, updatedAt: at, messages: [
		{ id: "u", role: "user", content: "Synthetic lesson", timestamp: 1 },
		...['Counter demo', 'Another demo'].map((title, i) => buildSubagentSteer(
			{ id: `demo${i}`, kind: "demo", toolCallId: `demo_call${i}` }, { title, html: demoHtml, tested: true },
		)),
	] });
	const beforeReplay = { id: "before", role: "user", timestamp: 1, content: "Before the demos" };
	const afterReplay = { id: "after", role: "user", timestamp: 3, content: "After the demos" };
	const replayDemos = ["Inline replay demo", "Docked replay demo"].map((title, i) => buildSubagentSteer(
		{ id: `replay${i}`, kind: "demo", toolCallId: `replay_call${i}` }, { title, html: demoHtml, tested: true },
	));
	json(path.join(data, "chats", replayChat + ".json"), { version: 1, id: replayChat, title: "Replay dock smoke", kind: "teach",
		createdAt: at, updatedAt: at, messages: [beforeReplay] });
	const requestedPort = Number(process.env.LH_DOCK_SMOKE_PORT ?? 0);
	assert.ok(Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535, "Invalid LH_DOCK_SMOKE_PORT");
	const listener = net.createServer(); listener.listen(requestedPort, "127.0.0.1"); await once(listener, "listening");
	const port = listener.address().port;
	await new Promise(resolve => listener.close(resolve));
	const origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
	for (const end = Date.now() + 60_000; !logs.includes("Ready in"); await wait(100)) assert.ok(Date.now() < end && server.exitCode === null, "Dev server startup");
	browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(home, "chrome"), env, args: ["--disable-background-networking", "--disable-sync", "--no-default-browser-check"] });
	const page = await browser.newPage();
	await page.setViewport({ width: 1440, height: 900 }); page.setDefaultTimeout(15_000);
	const errors = [], writes = [];
	const forceFallback = process.env.LH_DOCK_SMOKE_FALLBACK === '1';
	await page.evaluateOnNewDocument(forceFallback => {
		if (forceFallback) Object.defineProperty(Element.prototype, 'moveBefore', { value: undefined, configurable: true });
		else {
			const moveBefore = Element.prototype.moveBefore;
			if (!moveBefore) return;
			Element.prototype.moveBefore = function(...args) {
				if (window.__rejectMove) {
					window.__rejectedMoves = (window.__rejectedMoves ?? 0) + 1;
					throw new DOMException('Deliberate fixture move failure', 'HierarchyRequestError');
				}
				window.__connectedMoves = (window.__connectedMoves ?? 0) + 1;
				return moveBefore.apply(this, args);
			};
		}
	}, forceFallback);
	page.on("pageerror", error => errors.push(error.message));
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = new URL(request.url());
		if (url.protocol === "about:" || url.protocol === "data:") return request.continue();
		if (url.origin !== origin) return request.abort();
		if (request.method() === "POST" && /^\/api\/(?:chat$|stt|chats\/[^/]+\/side-chats)/.test(url.pathname)) { writes.push(url.pathname); return request.abort(); }
		return request.continue();
	});
	const visible = selector => page.waitForSelector(selector, { visible: true });
	const absent = selector => page.waitForSelector(selector, { hidden: true });
	const click = async selector => { await visible(selector); await page.click(selector); };
	const action = label => click(`button[aria-label="${label}"]`);
	let fixtureEnabled = true;
	const setFixtureEnabled = async enabled => {
		await page.evaluate((id, enabled) => window.__lhPluginWindow.manager.setEnabled(id, enabled), id, enabled);
		fixtureEnabled = enabled;
	};
	const gotoChat = async (id = chat) => {
		await page.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
		if (!fixtureEnabled) return;
		// The fixture's late-loaded toolbar actions move the Plan chip. Wait for
		// the last action's width probe, even if the button itself overflows.
		await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="plugin-top-bar-actions"] > [aria-hidden="true"] > span'))
			.some(probe => probe.textContent === 'Inspect replay transcript'));
	};
	const float = '[data-testid="plugin-floating-window"]';
	const cover = '[data-plugin-session-surface-frame]';
	const helper = '[data-testid="side-thread-input"]';
	const nativeFloat = '[data-testid="side-thread-popover"]';
	const plan = '[data-testid="plan-popup"]';
	await gotoChat();
	await visible('[data-testid="plan-chip"]');
	await page.evaluate(() => document.fonts.ready.then(() => {}));
	assert.ok(await page.evaluate(() => [...document.fonts].some(font => font.status === "loaded" && /Source Sans 3/.test(font.family)) && [...document.fonts].some(font => font.status === "loaded" && /JetBrains Mono/.test(font.family))), "Actual app prose and UI fonts loaded");
	assert.equal(await page.evaluate(() => typeof Element.prototype.moveBefore), forceFallback ? 'undefined' : 'function');
	const panel = '[data-right-panel]:not([hidden])';
	const pin = title => action(`Pin ${title} to right panel`);
	const unpin = title => action(`Unpin ${title}`);
	const select = title => click(`${panel} [role="tab"][title="${title}"]`);
	const panelSettled = () => page.waitForFunction(() => !document.querySelector('[data-right-panel][data-right-panel-motion]'));
	const close = async title => {
		// The header buttons have a box before the opening split stops clipping them.
		await panelSettled();
		await click(`${panel} button[aria-label="Close ${title}"]`);
	};
	await action("Open ordinary cover"); await visible(cover);
	assert.equal(await page.$('[aria-label="Pin Plain proof to right panel"]'), null);
	await click(`${cover} [data-page-surface-corner-close]`); await absent(cover);
	if (!forceFallback) {
		await action('Open other tab'); await action('Open second tab'); await select('Other tab');
		await action('Hide right panel'); await absent(panel);
		await panelSettled();
	}
	await action("Open dockable window"); await visible(float);
	await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Window proof draft");
	// Next dev runs React's initial StrictMode effect replay. Snapshot the
	// settled counts: there must be exactly one live mount, and no move may
	// add a mount or cleanup beyond this baseline.
	const counts = title => page.evaluate(title => Object.fromEntries(["mount", "cleanup", "close", "blur"].map(kind => [kind, window.__dockSmoke.logs.filter(row => row[0] === kind && row[1] === title).length])), title);
	const liveIdentity = async (title, pinned) => {
		await page.waitForFunction((title, pinned) => Boolean(window.__dockSmoke.opens[title]?.root.closest('[data-right-panel]')) === pinned, {}, title, pinned);
		assert.ok(await page.evaluate(title => {
			const saved = window.__savedWidget, next = window.__dockSmoke.opens[title];
			return saved.root.isConnected && !saved.signal.aborted && Object.keys(next).every(key => saved[key] === next[key]) &&
				saved.ta.value === 'edited draft' && saved.cv.getContext('2d').getImageData(5, 5, 1, 1).data[3] === 255 && saved.scroller.scrollTop === 42;
		}, title), `${title}: DOM, canvas, draft, lifetime, scroll survive`);
	};
	const save = async title => {
		await page.waitForFunction(title => window.__dockSmoke.opens[title]?.frame.contentDocument?.querySelector('p'), {}, title);
		await page.evaluate(title => {
			const widget = window.__dockSmoke.opens[title];
			window.__savedWidget = widget;
			window.__savedFrame = widget.frame.contentDocument;
			widget.ta.value = 'edited draft'; widget.scroller.scrollTop = 42;
			widget.frame.contentDocument.querySelector('p').textContent = 'live iframe edit';
		}, title);
	};
	const selectDraft = () => page.evaluate(() => {
		const { ta } = window.__savedWidget; ta.focus(); ta.setSelectionRange(2, 7, 'backward');
	});
	const draftSelection = () => page.evaluate(() => {
		const { ta } = window.__savedWidget;
		return [document.activeElement === ta, ta.selectionStart, ta.selectionEnd, ta.selectionDirection];
	});
	const panelSnapshot = () => page.evaluate(() => {
		const region = document.querySelector('[data-right-panel]');
		return { hidden: region.hidden, inert: region.inert, motion: region.hasAttribute('data-right-panel-motion'),
			tabs: [...region.querySelectorAll('[role="tab"]')].map(tab => [tab.title, tab.getAttribute('aria-selected')]),
			mainWidth: document.querySelector('[data-page-main-body]').getBoundingClientRect().width,
			layout: localStorage.getItem('lh:right-panel-layout') };
	});
	const rejectMove = async run => {
		const before = await panelSnapshot();
		const failures = await page.evaluate(() => {
			const region = document.querySelector('[data-right-panel]');
			window.__panelChanges = [];
			window.__panelObserver = new MutationObserver(changes => window.__panelChanges.push(...changes.map(change => change.attributeName)));
			window.__panelObserver.observe(region, { subtree: true, attributes: true,
				attributeFilter: ['hidden', 'inert', 'aria-hidden', 'aria-selected', 'data-right-panel-motion'] });
			window.__rejectMove = true;
			return window.__rejectedMoves ?? 0;
		});
		await run();
		await page.waitForFunction(failures => window.__rejectedMoves === failures + 1, {}, failures);
		assert.deepEqual(await panelSnapshot(), before, 'failed move leaves the same tabs, layout, and geometry');
		assert.deepEqual(await page.evaluate(() => {
			const changes = [...window.__panelChanges, ...window.__panelObserver.takeRecords().map(change => change.attributeName)];
			window.__panelObserver.disconnect(); window.__rejectMove = false;
			return changes;
		}), [], 'failed move never publishes even a transient visibility or tab change');
	};
	const beforeClose = await counts("Window proof");
	assert.equal(beforeClose.mount - beforeClose.cleanup, 1);
	const originalWindow = await page.$eval(float, win => win.getBoundingClientRect().toJSON());
	const grip = await page.$eval('[data-testid="plugin-floating-resize-se"]', node => node.getBoundingClientRect().toJSON());
	await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await page.mouse.down();
	await page.mouse.move(grip.x + 45, grip.y + 35, { steps: 4 }); await page.mouse.up();
	await page.waitForFunction((selector, original) => {
		const resized = document.querySelector(selector).getBoundingClientRect();
		return resized.width >= original.width + 38 && resized.height >= original.height + 28;
	}, {}, float, originalWindow);
	const winBox = await page.$eval(float, win => win.getBoundingClientRect().toJSON());
	await save('Window proof');
	if (!forceFallback) {
		const hidden = await panelSnapshot();
		assert.equal(hidden.hidden, true);
		assert.deepEqual(hidden.tabs, [['Other tab', 'true'], ['Second tab', 'false']]);
		await selectDraft();
		await rejectMove(() => pin('Window proof'));
		await liveIdentity('Window proof', false);
		assert.deepEqual(await draftSelection(), [true, 2, 7, 'backward']);
		assert.equal(await page.evaluate(() => window.__connectedMoves ?? 0), 0, 'a failed supported move must not fall through to ordinary insertion');
	}
	await page.evaluate(() => {
		const { editor } = window.__savedWidget;
		editor.focus(); document.getSelection().setBaseAndExtent(editor.firstChild, 8, editor.firstChild, 2);
	});
	await pin('Window proof'); await visible(`${panel} ${float}`); await liveIdentity('Window proof', true);
	assert.deepEqual(await page.evaluate(() => { const s = document.getSelection(); return [document.activeElement === window.__savedWidget.editor, s.anchorOffset, s.focusOffset]; }), [true, 8, 2]);
	if (!forceFallback) assert.ok(await page.evaluate(() => window.__savedWidget.frame.contentDocument === window.__savedFrame && window.__savedFrame.querySelector('p').textContent === 'live iframe edit'));
	else await page.waitForFunction(() => window.__savedWidget.frame.contentDocument !== window.__savedFrame && window.__savedWidget.frame.contentDocument.querySelector('p')?.textContent === 'embedded editor');
	if (forceFallback) await action('Open other tab'); else await select('Other tab');
	await absent(`${panel} ${float}`);
	await select('Window proof'); await visible(`${panel} ${float}`);
	await selectDraft();
	if (!forceFallback) {
		await rejectMove(() => unpin('Window proof'));
		await liveIdentity('Window proof', true);
		assert.deepEqual(await draftSelection(), [true, 2, 7, 'backward']);
	}
	await unpin('Window proof'); await visible(float); await liveIdentity('Window proof', false);
	assert.deepEqual(await draftSelection(), [true, 2, 7, 'backward']);
	assert.deepEqual(await page.$eval(float, win => win.getBoundingClientRect().toJSON()), winBox);
	if (!forceFallback) assert.ok(await page.evaluate(() => window.__connectedMoves >= 2 && window.__savedWidget.frame.contentDocument === window.__savedFrame));
	for (const kind of ['mount','cleanup','close']) assert.equal((await counts('Window proof'))[kind], beforeClose[kind]);
	await pin('Window proof'); await visible(`${panel} ${float}`);
	await close('Window proof'); await absent(float);
	const afterClose = await counts("Window proof");
	assert.equal(afterClose.mount, beforeClose.mount); assert.equal(afterClose.close, 1); assert.equal(afterClose.cleanup, beforeClose.cleanup + 1);
	await close('Other tab'); if (!forceFallback) await close('Second tab'); await absent(panel);

	await action('Capture dock target'); await action('Open dockable cover'); await visible(cover);
	const coverCounts = await counts('Cover proof');
	await save('Cover proof');
	const proof = await page.evaluateHandle(() => window.__savedWidget);
	const anchor = await proof.getProperty('anchor');
	await anchor.asElement().click();
	await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Open nested menu'));
	await page.evaluate(() => Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open nested menu').click());
	await visible('[role="menu"][aria-label="Widget menu"]');
	const popoversBeforeMove = await page.evaluate(() => window.__dockSmoke.popovers);
	if (!forceFallback) {
		// Isolate move retirement from the menu's normal outside-pointer dismissal.
		await rejectMove(() => page.$eval('[aria-label="Pin Cover proof to right panel"]', button => button.click()));
		await visible('[role="menu"][aria-label="Widget menu"]');
		assert.equal(await page.evaluate(() => window.__dockSmoke.popovers), popoversBeforeMove);
	}
	await pin('Cover proof'); await visible(`${panel} ${cover}`); await liveIdentity('Cover proof', true);
	await absent('[role="menu"][aria-label="Widget menu"]');
	assert.equal(await page.evaluate(() => window.__dockSmoke.popovers), popoversBeforeMove + 1);
	assert.equal(await page.evaluate(() => window.__dockSmoke.logs.some(([kind]) => kind === 'popover close')), false);
	assert.ok(await page.evaluate(() => !document.querySelector('[data-page-main-body] > [inert]')));
	await action('Open docking proof modal'); await visible('[role="dialog"][aria-label="Docking modal"]');
	await page.evaluate(() => document.querySelector('[aria-label="Unpin Cover proof"]').click());
	assert.ok(await page.$(`${panel} ${cover}`), 'Global modal keeps authority over a background Unpin');
	await page.keyboard.press('Escape'); await absent('[role="dialog"][aria-label="Docking modal"]');
	await unpin('Cover proof'); await visible(cover); await liveIdentity('Cover proof', false);
	assert.ok(await page.evaluate(() => !!document.querySelector('[data-page-main-body] > [inert]')));
	for (const kind of ['mount','cleanup','close']) assert.equal((await counts('Cover proof'))[kind], coverCounts[kind]);
	await pin('Cover proof'); await visible(`${panel} ${cover}`);
	await page.evaluate(() => window.__savedWidget.life.abort()); await absent(cover);
	assert.equal((await counts('Cover proof')).close, 0);
	assert.equal((await counts('Cover proof')).cleanup, coverCounts.cleanup + 1);

	await click('[data-testid="plan-chip"]'); await visible(plan);
	const link = `${plan} a[href="#message-teaching"]`;
	await visible(link); await click(link); await absent(plan);
	assert.equal(new URL(page.url()).hash, "#message-teaching");
	await click('[data-testid="plan-chip"]'); await visible(link);
	const viewport = `${plan} [data-plan-viewport]`;
	const graph = `${viewport} > div:first-child`;
	const transform = () => page.$eval(graph, element => element.style.transform);
	const fitted = await transform();
	await click(`${plan} [aria-label="Zoom in"]`);
	await page.waitForFunction((graph, fitted) => document.querySelector(graph).style.transform !== fitted, {}, graph, fitted);
	const zoomed = await transform();
	const planArea = await page.$eval(viewport, element => element.getBoundingClientRect().toJSON());
	await page.mouse.move(planArea.left + 40, planArea.top + 100); await page.mouse.down();
	await page.mouse.move(planArea.left + 75, planArea.top + 117, { steps: 4 }); await page.mouse.up();
	const panned = await transform(); assert.notEqual(panned, zoomed);
	await page.evaluate(selector => { window.__planLink = document.querySelector(selector); window.__planLink.focus(); }, link);
	await pin('Plan'); await visible(`${panel} ${plan}`);
	assert.ok(await page.evaluate(() => document.activeElement === window.__planLink));
	await page.waitForFunction((graph, panned) => document.querySelector(graph).style.transform !== panned, {}, graph, panned);
	assert.equal((await transform()).match(/scale\(.*\)/)?.[0], panned.match(/scale\(.*\)/)?.[0], 'same zoom in the narrower tab');
	// Space does not follow a link, and no keyboard route leads to this one.
	await click(`${panel} ${link}`);
	assert.equal(new URL(page.url()).hash, '#message-teaching'); await visible(`${panel} ${plan}`);
	await unpin('Plan'); await visible(link);
	await page.waitForFunction((graph, panned) => document.querySelector(graph).style.transform === panned, {}, graph, panned);
	assert.ok(await page.evaluate(selector => document.querySelector(selector) === window.__planLink && document.activeElement === window.__planLink, link));
	await page.keyboard.press('Escape'); await absent(plan);
	await click('[data-testid="plan-chip"]'); await visible(plan); await pin('Plan'); await visible(`${panel} ${plan}`);
	await click(link); await visible(`${panel} ${plan}`);
	await close('Plan'); await absent(plan);
	await click('[data-testid="plan-chip"]'); await visible(`${panel} ${plan}`);
	await action('Open dockable cover'); await pin('Cover proof'); await visible(`${panel} ${cover}`);
	const beforeLeave = await counts('Cover proof');
	await click('[data-lh-sidebar-top] a[href="/"]');
	await page.waitForFunction(() => location.pathname === '/'); await absent(panel);
	await action('Use old dock target');
	assert.match(await page.evaluate(() => window.__dockSmoke.stale ?? ''), /Surface target is no longer active/);
	assert.equal((await counts('Cover proof')).cleanup, beforeLeave.cleanup + 1);
	assert.equal((await counts('Cover proof')).close, beforeLeave.close);
	await click(`button[data-session-id="${chat}"]`); await visible('[data-testid="plan-chip"]'); await visible(`${panel} ${plan}`); await absent(cover);
	assert.ok(await page.evaluate(() => !document.querySelector('[data-testid="plan-popup"]').contains(document.activeElement)));
	await close('Plan'); await absent(plan); await absent(panel);
	await gotoChat(planChat); await visible('[data-testid="plan-chip"]');
	assert.equal(await page.$(plan), null, 'the Plan dock preference does not create an opening in another session');
	await click('[data-testid="plan-chip"]'); await visible(`${panel} ${plan}`);
	await click(`${panel} ${link}`); assert.equal(new URL(page.url()).hash, '#message-teaching'); await visible(`${panel} ${plan}`);
	await click('[data-testid="plan-chip"]'); await absent(plan);
	await click('[data-testid="plan-chip"]'); await visible(`${panel} ${plan}`);
	await unpin('Plan'); await visible(`[data-page-main-body] ${plan}`);
	await click(link); await absent(plan);
	await click('[data-testid="plan-chip"]'); await visible(`[data-page-main-body] ${plan}`);
	await click('[data-testid="plan-popup-close"]'); await absent(plan);
	await gotoChat(); await visible('[data-testid="plan-chip"]');
	assert.equal(await page.$(plan), null, 'a closed Plan does not restore on return');

	const rememberedFloat = `${float}[aria-label="Remembered float"]`;
	const rememberedInput = '[aria-label="Remembered float draft"]';
	const rememberedCover = '[data-plugin-session-surface-frame][aria-label="Remembered cover"]';
	const near = (a, b) => ["x", "y", "width", "height"].every(key => Math.abs(a[key] - b[key]) <= 1);
	await action('Open remembered float'); await visible(rememberedFloat);
	await page.type(rememberedInput, 'not saved');
	const beforeResize = await page.$eval(rememberedFloat, el => el.getBoundingClientRect().toJSON());
	const gripRemembered = await page.$eval(`${rememberedFloat} [data-floating-resize="se"]`, el => el.getBoundingClientRect().toJSON());
	await page.mouse.move(gripRemembered.x + 5, gripRemembered.y + 5); await page.mouse.down();
	await page.mouse.move(gripRemembered.x + 48, gripRemembered.y + 42, { steps: 4 }); await page.mouse.up();
	// Pointer-up can commit the final frame before React paints that same frame.
	await page.waitForFunction((selector, session, before) => {
		const rect = document.querySelector(selector)?.getBoundingClientRect();
		const layout = JSON.parse(localStorage.getItem('lh:right-panel-layout') ?? 'null')?.views
			.find(view => view.key[0] === 'session' && view.key[1] === session)?.layout;
		const frame = layout?.floating?.find(entry => entry.id.at(-1) === 'remembered-float')?.frame;
		return rect && frame && rect.width > before.width && rect.height > before.height &&
			['x', 'y', 'width', 'height'].every(key => Math.abs(rect[key] - frame[key]) <= 1);
	}, {}, rememberedFloat, chat, beforeResize);
	const savedFrame = await page.$eval(rememberedFloat, el => el.getBoundingClientRect().toJSON());
	await gotoChat(); await visible(rememberedFloat);
	assert.ok(near(savedFrame, await page.$eval(rememberedFloat, el => el.getBoundingClientRect().toJSON())), 'registered float returns at saved frame');
	assert.equal(await page.$eval(rememberedInput, input => input.value), '');
	assert.ok(await page.$eval(rememberedFloat, el => !el.contains(document.activeElement)), 'restored float does not take focus');
	await action('Open remembered cover'); await visible(rememberedCover);
	await pin('Remembered cover'); await visible(`${panel} ${rememberedCover}`);
	await action('Hide right panel'); await absent(panel);
	await gotoChat(); await visible(rememberedFloat); await absent(panel);
	await page.waitForSelector(`[data-right-panel][hidden] ${rememberedCover}`);
	assert.equal(await page.$(`[data-page-main-body] ${rememberedCover}`), null, 'remembered cover goes straight to its saved hidden tab');
	await action('Show right panel'); await visible(`${panel} ${rememberedCover}`);
	await close('Remembered cover'); await absent(rememberedCover);
	await action('Open remembered cover'); await visible(`${panel} ${rememberedCover}`);
	await close('Remembered cover'); await absent(rememberedCover);
	await gotoChat(demoChat); await visible('button[aria-label="Open remembered cover"]');
	assert.equal(await page.$(rememberedCover), null, 'the dock preference does not open a window by itself');
	await action('Open remembered cover'); await visible(`${panel} ${rememberedCover}`);
	await close('Remembered cover'); await absent(rememberedCover);
	await action('Open remembered cover'); await visible(`${panel} ${rememberedCover}`);
	await unpin('Remembered cover'); await visible(`[data-page-main-body] ${rememberedCover}`);
	await click(`${rememberedCover} [data-page-surface-corner-close]`); await absent(rememberedCover);
	await action('Open remembered cover'); await visible(`[data-page-main-body] ${rememberedCover}`);
	await gotoChat(); await visible(rememberedFloat); await absent(rememberedCover);
	await pin('Remembered float'); await visible(`${panel} ${rememberedFloat}`);
	await gotoChat(); await visible(`${panel} ${rememberedFloat}`);
	await unpin('Remembered float'); await visible(rememberedFloat);
	assert.ok(near(savedFrame, await page.$eval(rememberedFloat, el => el.getBoundingClientRect().toJSON())));
	await click(`${rememberedFloat} [data-floating-window-close]`); await absent(rememberedFloat);
	await gotoChat(); await visible('[data-testid="plan-chip"]'); await absent(rememberedFloat);

	// Synthetic Electron UA/WCO: exercise the existing desktop-only fit
	// policy. This is Chromium, not an actual Windows/Linux desktop shell.
	await page.setUserAgent(`${await browser.userAgent()} Electron/fixture`);
	await gotoChat(); await visible('[data-testid="plan-chip"]');
	await action('Open dockable window'); await visible(float);
	await page.evaluate(() => { document.documentElement.style.setProperty('--lh-wco-right', '184px'); });
	await page.setViewport({ width: 640, height: 750 });
	await visible('[aria-label="Pin Window proof to right panel"][aria-disabled="true"]');
	await pin('Window proof'); await absent(panel); await visible(float);
	await page.setViewport({ width: 1440, height: 900 });
	await visible('[aria-label="Pin Window proof to right panel"]:not([aria-disabled])');
	await save('Window proof'); await pin('Window proof'); await visible(`${panel} ${float}`);
	await page.setViewport({ width: 640, height: 750 }); await absent(panel);
	await liveIdentity('Window proof', true);
	await page.setViewport({ width: 1440, height: 900 }); await visible(`${panel} ${float}`);
	await liveIdentity('Window proof', true);
	const beforeDisable = await counts('Window proof');
	await setFixtureEnabled(false);
	await absent(float); await absent(panel);
	assert.equal((await counts('Window proof')).close, beforeDisable.close);
	assert.equal((await counts('Window proof')).cleanup, beforeDisable.cleanup + 1);
	assert.ok(await page.evaluate(() => window.__savedWidget.signal.aborted));
	await page.setUserAgent(await browser.userAgent());
	await gotoChat(); await visible('[data-testid="plan-chip"]');
	// The server-rendered trigger can paint before hydrated handlers are ready.
	await page.waitForFunction(() => window.__lhPluginWindow?.manager.getSnapshot().loading === false);
	const nativeEntry = '.lh-transcript-action-rail [data-testid="side-conversation-button"]';
	await click(nativeEntry); await visible(nativeFloat);
	await page.type(helper, "Retained native draft");
	const start = await page.$eval(nativeFloat, elem => elem.getBoundingClientRect().toJSON());
	const edge = await page.$eval('[data-testid="side-thread-resize-se"]', elem => elem.getBoundingClientRect().toJSON());
	await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2); await page.mouse.down();
	await page.mouse.move(edge.x - 55, edge.y - 65, { steps: 6 }); await page.mouse.up();
	const resized = await page.$eval(nativeFloat, elem => elem.getBoundingClientRect().toJSON());
	assert.notEqual(resized.height, start.height);
	await action("Dock side conversation"); await visible('[data-testid="side-thread-panel"]');
	assert.equal(await page.$eval(helper, input => input.value), "Retained native draft");
	const nativePanel = '[data-testid="side-thread-panel"]';
	await gotoChat(); await visible(nativePanel);
	await action("Close side conversation"); await absent(nativePanel);
	await click(nativeEntry); await visible(nativePanel); await absent(nativeFloat);
	await action("Float side conversation"); await visible(nativeFloat);
	await action("Close side conversation"); await absent(nativeFloat);
	await click(nativeEntry); await visible(nativeFloat); await absent(nativePanel);
	const savedNative = await page.$eval(nativeFloat, elem => elem.getBoundingClientRect().toJSON());
	await gotoChat(); await visible(nativeFloat); await absent(nativePanel);
	assert.ok(near(savedNative, await page.$eval(nativeFloat, elem => elem.getBoundingClientRect().toJSON())), 'native Side Question returns at saved frame');
	assert.ok(await page.$eval(nativeFloat, el => !el.contains(document.activeElement)), 'restored native float does not take focus');
	await action("Close side conversation"); await absent(nativeFloat);
	const gotoDemos = () => gotoChat(demoChat);
	const demoOpen = title => click(`[aria-label="Open ${title} in right panel"]:not([disabled])`);
	const iframe = '[data-testid="demo-iframe"]';
	const counter = `${iframe}[title="Counter demo"]`;
	const demoPanel = `${panel} ${counter}`;
	const demoInline = `[data-page-main-body] ${counter}`;
	const counterFrame = async selector => (await (await visible(selector)).contentFrame());
	const emitError = async selector => (await counterFrame(selector)).evaluate(() => {
		window.dispatchEvent(new ErrorEvent("error", { message: "fixture error" }));
	});
	const expectCount = async (selector, count) => {
		const frame = await counterFrame(selector);
		await frame.waitForFunction(value => document.querySelector("#count")?.textContent === value, {}, String(count));
	};
	await gotoDemos(); await visible('[data-testid="demo-preview"]');
	assert.equal(await page.$(iframe), null, 'opening a session does not execute its demos');
	const opener = '[data-testid="demo-preview"][aria-label="Open Counter demo in right panel"]:not([disabled])';
	await visible(opener); await page.focus(opener); await page.keyboard.press('Space');
	await visible(demoPanel);
	assert.ok(await page.$eval(demoPanel, el => el.clientHeight > 160), 'a docked demo gets the available viewport');
	assert.ok(await page.$eval(demoPanel, el => {
		const footer = el.nextElementSibling;
		return footer?.matches('[data-testid="demo-actions"]') && footer.getBoundingClientRect().top >= el.getBoundingClientRect().bottom - 1;
	}), 'the docked action strip sits below the demo canvas');
	await (await counterFrame(demoPanel)).click("#count");
	await demoOpen('Another demo'); await absent(demoPanel);
	assert.equal((await page.$$(iframe)).length, 2);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 1);
	await action('Hide right panel'); await absent(panel);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 1);
	await emitError(demoPanel);
	const chip = '[data-testid="demo-error-chip"]';
	const inlineChip = `[data-page-main-body] ${chip}`;
	const panelChip = `${panel} ${chip}`;
	await visible(panelChip);
	assert.match(await page.$eval(panelChip, element => element.textContent), /fixture error/);
	await action('Show Counter demo inline');
	await expectCount(demoInline, forceFallback ? 0 : 1);
	await page.waitForFunction(selector => document.querySelector(selector)?.clientHeight === 160, {}, demoInline);
	if (forceFallback) assert.equal(await page.$(inlineChip), null, 'a fresh iframe does not inherit old errors');
	else await visible(inlineChip);
	await emitError(demoInline);
	await visible(inlineChip);
	await pin('Counter demo'); await expectCount(demoPanel, forceFallback ? 0 : 1);
	if (forceFallback) assert.equal(await page.$(panelChip), null, 'repinning also clears the restarted iframe');
	else await visible(panelChip);
	await close('Counter demo'); assert.equal(await page.$(counter), null);
	await demoOpen('Counter demo'); await expectCount(demoPanel, 0);
	await close('Counter demo');
	const another = `${panel} ${iframe}[title="Another demo"]`;
	await (await counterFrame(another)).evaluate(() => document.querySelector('#count').click());
	await expectCount(another, 1);
	const sessionRow = chatId => `[data-testid="session-row"][data-session-id="${chatId}"]`;
	const openSidebar = 'button[aria-label="Open sidebar"]:not([aria-hidden="true"])';
	if (await page.$(openSidebar)) await click(openSidebar);
	await click(sessionRow(chat)); await visible('[data-testid="plan-chip"]');
	assert.equal(await page.$(iframe), null, 'the live demo does not cross the session boundary');
	await click(sessionRow(demoChat));
	await expectCount(another, 0);
	assert.equal(await page.$(`${iframe}[title="Counter demo"]`), null, 'closed tab stays closed on return');
	await gotoDemos(); await expectCount(another, 0);

	// Drive a real Chat attachment with synthetic SSE. There is a paint
	// after the replay reset but before either marker arrives again.
	await setFixtureEnabled(true);
	await page.evaluateOnNewDocument(({ chatId, demos, before, after }) => {
		if (location.pathname !== `/chat/${chatId}`) return;
		let events, active = false, recovering = false, settled = false;
		window.EventSource = class extends EventTarget {
			constructor(url) { super(); if (url === '/api/events') events = this; }
			addEventListener(name, callback, options) {
				super.addEventListener(name, callback, options);
				if (name === 'turn-started') window.__demoReplayStart = () => {
					active = true;
					events.dispatchEvent(new MessageEvent(name, { data: JSON.stringify({ chatId }) }));
				};
			}
			close() {}
		};
		const realFetch = window.fetch;
		const encoder = new TextEncoder();
		const wire = value => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
		const base = `/api/chats/${chatId}`;
		const send = (stream, messages) => messages.forEach(message => stream.enqueue(wire({ type: 'message_start', message })));
		window.fetch = async (request, init) => {
			if (request === `${base}/stream`) return new Response(new ReadableStream({ start(stream) {
				if (!recovering) {
					send(stream, [...demos, after]);
					window.__demoReplayDrop = () => { recovering = true; stream.error(new Error('Fixture stream interrupted')); };
				} else {
					window.__demoReplayResume = () => send(stream, demos);
					window.__demoReplaySettle = () => { settled = true; stream.enqueue(wire({ type: 'turn-settled' })); stream.close(); };
				}
			} }));
			const response = await realFetch(request, init);
			if (request !== base) return response;
			const record = await response.json();
			return Response.json({ ...record, turnInFlight: active && !settled, messages: settled ? [before, ...demos, after] : recovering ? [before, after] : [before] });
		};
	}, { chatId: replayChat, demos: replayDemos, before: beforeReplay, after: afterReplay });
	await gotoChat(replayChat);
	await page.waitForFunction(() => typeof window.__demoReplayStart === 'function');
	await page.evaluate(() => window.__demoReplayStart());
	await demoOpen('Inline replay demo'); await action('Show Inline replay demo inline');
	await demoOpen('Docked replay demo');
	const inline = `[data-page-main-body] ${iframe}[title="Inline replay demo"]`;
	const dockedDemo = `${panel} ${iframe}[title="Docked replay demo"]`;
	for (const selector of [inline, dockedDemo]) {
		await expectCount(selector, 0);
		await (await counterFrame(selector)).evaluate(() => document.querySelector('#count').click());
	}
	const artifactAction = '[aria-label="Inspect replay artifact"]';
	await visible(artifactAction);
	await page.$eval(artifactAction, button => button.click());
	assert.equal(await page.evaluate(() => window.__dockSmoke.entries.length), 1);
	await page.evaluate(selectors => { window.__keptDemos = selectors.map(selector => {
		const node = document.querySelector(selector); return [node, node.contentWindow];
	}); }, [inline, dockedDemo]);
	const expectLiveDemos = async () => {
		for (const selector of [inline, dockedDemo]) await expectCount(selector, 1);
		assert.ok(await page.evaluate(selectors => selectors.every((selector, i) => {
			const node = document.querySelector(selector);
			return node === window.__keptDemos[i][0] && node.contentWindow === window.__keptDemos[i][1];
		}), [inline, dockedDemo]));
	};
	await page.evaluate(() => window.__demoReplayDrop());
	await page.waitForFunction(() => typeof window.__demoReplayResume === 'function');
	await page.waitForFunction(selector => window.__dockSmoke.entries[0].signal.aborted && !document.querySelector(selector), {}, artifactAction);
	await action('Hide right panel');
	await action('Inspect replay transcript');
	await action('Show right panel');
	assert.deepEqual(await page.evaluate(() => window.__dockSmoke.transcript), ['before', 'after']);
	assert.ok(await page.$eval(inline, element => {
		const after = Array.from(document.querySelectorAll('[data-learner-passage]')).find(row => row.textContent.includes('After the demos'));
		return element.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING;
	}), 'the live inline demo stays before the later row while replay waits');
	await expectLiveDemos();
	await page.evaluate(() => window.__demoReplayResume());
	await visible(artifactAction);
	await page.$eval(artifactAction, button => button.click());
	assert.ok(await page.evaluate(() => {
		const [old, fresh] = window.__dockSmoke.entries;
		return old.signal.aborted && !fresh.signal.aborted && old.id !== fresh.id;
	}));
	await expectLiveDemos();
	await page.evaluate(() => window.__demoReplaySettle());
	await page.waitForFunction(() => window.__dockSmoke.entries[1].signal.aborted);
	await expectLiveDemos();
	assert.deepEqual(errors, []); assert.deepEqual(writes, []);
	console.log(`Live cover/window/Plan pin/unpin, registered placement/geometry restoration, native Side Question remembered mode, and demo docking/restoration/replay passed on ${await browser.version()} (${forceFallback ? 'forced capability-absent Chromium; not Safari' : 'native moveBefore'}, real fonts).`);
} catch (error) {
	console.error(logs); throw error;
} finally {
	if (browser) await boundedSmokeOperation(() => browser.close(), 5_000, undefined);
	if (server?.pid) await stopOwnedSmokeServer(server);
	fs.rmSync(home, { recursive: true, force: true });
}

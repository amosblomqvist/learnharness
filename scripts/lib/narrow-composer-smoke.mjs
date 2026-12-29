import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const id = "chat_narrow_composer";
const longId = "chat_narrow_composer_long_id";
const quizId = "chat_narrow_composer_quiz";
const model = "claude-sonnet-4-6";
const longModel = "gemini-3.1-flash-lite-preview";
const bar = '[data-testid="stats-bar"]';
const panel = '[data-right-panel]:not([hidden])';
const mic = '[data-testid="dictation-toggle"]';
const shots = process.env.LH_NARROW_COMPOSER_SHOTS;
async function width(page, width, height = 600) {
	await page.setViewport({ width, height });
	// The companion's ResizeObserver recomputes its flex width after a
	// viewport resize; let that commit and the dock's scrollbar inset land.
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
}

async function openPanel(page) {
	// Wait for the side-thread hook to mount, independently of stats and the
	// model catalog, and open it directly in the saved docked mode.
	await page.waitForFunction(() => performance.getEntriesByType("resource").some(entry => entry.name.endsWith(location.pathname.replace("/chat/", "/api/chats/") + "/side-chats")), { timeout: 8000 });
	await page.evaluate(() => {
		localStorage.setItem("lh:side-thread-mode", "panel");
		document.querySelector('[data-testid="side-conversation-button"]').click();
	});
	await paneState(page, true, true);
}

function paneState(page, sidebar, companion) {
	return page.waitForFunction((sidebar, companion) => {
		const left = document.querySelector("aside.sidebar-motion");
		const right = document.querySelector("[data-right-panel]");
		const leftWidth = left?.getBoundingClientRect().width;
		return left && right && !right.hasAttribute("data-right-panel-motion") &&
			(sidebar ? leftWidth >= 287.5 : leftWidth < 0.1) && (right.getBoundingClientRect().width > 60 && !right.hidden) === companion;
	}, {}, sidebar, companion);
}

async function geometry(page) {
	return page.$eval(bar, bar => {
		const get = id => bar.querySelector(`[data-testid="${id}"]`);
		const log = (document.querySelector(".lh-chat-session-layout") ?? document).querySelector('[role="log"]');
		const dock = bar.closest(".lh-chat-dock");
		const overlay = bar.closest(".lh-chat-dock-overlay");
		const box = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
		const dictate = get("dictation-toggle"), label = dictate.querySelector("span");
		const model = get("stats-model"), thinking = get("stats-thinking"), stats = get("stats-summary"), meter = get("dictation-meter");
		const m = box(model), t = box(thinking), d = box(dictate);
		const lane = dictate.closest(".lh-composer-dictation");
		const statsCompact = stats && getComputedStyle(stats.querySelector(".lh-composer-stats-compact")).display !== "none";
		const logWidth = log?.clientWidth;
		const modelText = model.firstElementChild, thinkingText = thinking.firstElementChild;
		const stacked = t.y >= m.bottom;
		const truncated = modelText.scrollWidth > modelText.clientWidth;
		const labelShown = label && getComputedStyle(label).display !== "none";
		const stage = truncated ? "truncated" : stacked ? "stacked" : !labelShown ? "icon" : statsCompact ? "stats-ellipsis" : "wide";
		return { stage, stacked, truncated, labelShown, mic: d, name: dictate.getAttribute("aria-label"), model: m, thinking: t,
			thinkingClipped: thinkingText.scrollWidth > thinkingText.clientWidth,
			labelClipped: !!(labelShown && label.scrollWidth > label.clientWidth),
			stats: stats && box(stats), statsCompact, lane: box(lane), paintClip: getComputedStyle(lane).clipPath,
			meter: meter && box(meter), stackHeight: stacked ? t.bottom - m.y : 0,
			bar: box(bar), baseWidth: bar.closest(".lh-composer-fit")?.clientWidth ?? bar.clientWidth, pane: logWidth,
			excess: [document.documentElement, log, dock, overlay, bar, meter].filter(Boolean).map(el => el.scrollWidth - el.clientWidth),
			font: getComputedStyle(model).fontFamily, rem: getComputedStyle(document.documentElement).fontSize,
			fontLoaded: [...document.fonts].some(face => face.family === "JetBrains Mono" && face.status === "loaded"),
		};
	});
}

/** Walk the fixed query box down one pixel at a time. Nothing inside the
 * row can influence the input to the next layout pass. */
async function stageBoundaries(page) {
	return page.$eval(bar, bar => {
		const fit = bar.closest(".lh-composer-fit");
		const dictate = bar.querySelector('[data-testid="dictation-toggle"]');
		const label = dictate.querySelector("span");
		const model = bar.querySelector('[data-testid="stats-model"]');
		const thinking = bar.querySelector('[data-testid="stats-thinking"]');
		const labelOf = model.firstElementChild;
		const stats = bar.querySelector('[data-testid="stats-summary"]');
		const compact = stats?.querySelector(".lh-composer-stats-compact");
		const cost = stats?.querySelector('[data-testid="stats-cost"]')?.firstChild;
		const lane = dictate.closest(".lh-composer-dictation");
		const start = fit.clientWidth;
		const end = stats ? 50 : 105;
		const before = fit.style.width;
		const originalCost = cost?.nodeValue;
		const scan = () => {
			const points = [];
			for (let w = start; w >= end; --w) {
				fit.style.width = `${w}px`;
				const controls = [stats, lane, model, thinking].filter(Boolean).map(node => [node.dataset.testid ?? "Dictate", node.getBoundingClientRect()]);
				for (const [i, [name, a]] of controls.entries()) for (const [other, b] of controls.slice(i + 1)) {
					if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > .1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .1)
						throw Error(`${w}px: ${name} intersects ${other}`);
				}
				const stacked = thinking.offsetTop > model.offsetTop;
				const icon = getComputedStyle(label).display === "none";
				const statsCompact = compact && getComputedStyle(compact).display !== "none";
				const clipped = labelOf.scrollWidth > labelOf.clientWidth;
				const micWidth = dictate.getBoundingClientRect().width;
				const thinkingText = thinking.firstElementChild;
				if ((stacked && !icon) || (stats && icon && !statsCompact) || thinkingText.scrollWidth > thinkingText.clientWidth ||
					(!icon && (micWidth < 92 || label.scrollWidth > label.clientWidth)) || (clipped && (!stacked || Math.abs(micWidth - 28) > .5))) {
					throw Error(`${w}px: unexpected fit (stacked=${stacked}, icon=${icon}, model clipped=${clipped}, mic=${micWidth})`);
				}
				const stage = clipped ? "truncated" : stacked ? "stacked" : icon ? "icon" : statsCompact ? "stats-ellipsis" : "wide";
				if (points.at(-1)?.stage !== stage) points.push({ w, stage });
			}
			return points;
		};
		try {
			const points = scan();
			if (cost) {
				cost.nodeValue = "$1234.56 + ChatGPT + Claude + CLI";
				if (JSON.stringify(scan()) !== JSON.stringify(points)) throw Error("live stats changed toolbar breakpoints");
				fit.style.width = `${start}px`;
				const full = stats.querySelector(".lh-composer-stats-full");
				if (!(full.scrollWidth > full.clientWidth && getComputedStyle(full).textOverflow === "ellipsis")) throw Error("long stats are not ellipsized in place");
			}
			return points;
		} finally {
			fit.style.width = before;
			if (cost) cost.nodeValue = originalCost;
		}
	});
}

const closeTo = (a, b) => Math.abs(a - b) <= 0.5;
function usable(g, label) {
	assert.ok(g.excess.every(n => n === 0), `${label}: sideways overflow ${JSON.stringify(g)}`);
	assert.ok(g.mic.w >= 27.5 && !g.labelClipped && !g.thinkingClipped, `${label}: clipped controls ${JSON.stringify(g)}`);
	assert.ok(g.fontLoaded && g.font.includes("JetBrains Mono") && g.rem === "16px", `${label}: real font at default size`);
	assert.ok((g.stats?.right ?? g.lane.x) <= g.lane.x && g.lane.right <= g.model.x && g.lane.right <= g.thinking.x, `${label}: mic lane is between its neighbors`);
	assert.equal(g.paintClip, "inset(-24px 0px)", `${label}: mic shadow and focus paint clipped to its horizontal lane`);
	if (g.stacked) {
		assert.ok(closeTo(g.model.w, g.thinking.w), `${label}: equal stacked pill widths`);
		if (!g.meter) assert.ok(closeTo(g.stackHeight, g.mic.h) && !g.labelShown, `${label}: icon-only mic matches the stack height`);
		if (g.stats) assert.ok(g.statsCompact && g.stats.h <= g.stackHeight + 0.5, `${label}: centered stats ellipsis doesn't grow the stack`);
		if (g.truncated && !g.meter) assert.ok(!g.labelShown && closeTo(g.mic.w, 28), `${label}: model truncates only at the mic minimum`);
	}
	if (g.meter) assert.ok(g.meter.w >= 12 && g.meter.h > 0 && g.name === "Stop dictation", `${label}: Stop and meter usable`);
}

async function menus(page, stats = true) {
	for (const [trigger, popup] of [["stats-model", "model-menu"], ["stats-thinking", "thinking-menu"], ...(stats ? [["stats-summary", "stats-detail"]] : [])]) {
		const item = `[data-testid="${popup}"]`;
		const button = `[data-testid="${trigger}"]`;
		const hit = await page.$eval(button, node => {
			const r = node.getBoundingClientRect();
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			return node.contains(hit) || hit?.outerHTML.slice(0, 250);
		});
		assert.equal(hit, true, `${trigger} is reachable`);
		await page.click(button);
		await page.waitForSelector(item, { visible: true, timeout: 5000 });
		if (trigger === "stats-model") {
			// The server seed paints the pills before the client receives its
			// record and catalog. Wait for their context-window join before
			// closing the model menu and clicking the thinking trigger.
			await page.waitForFunction(() => document.querySelector('[data-testid="stats-context"]')?.textContent.endsWith(" / 200k"), { timeout: 5000 });
		}
		await page.waitForFunction(item => {
			const menu = document.querySelector(item);
			const r = menu?.getBoundingClientRect();
			return r?.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
		}, { timeout: 5000 }, item);
		await page.keyboard.press("Escape");
		await page.waitForSelector(item, { hidden: true });
	}
}

async function screenshot(page, name) {
	if (shots) {
		await page.mouse.move(10, 10);
		await page.screenshot({path: path.join(shots, name + ".png")});
	}
}

async function checkMicPaint(page, label) {
	const cdp = await page.createCDPSession();
	try {
		await cdp.send("DOM.enable");
		await cdp.send("CSS.enable");
		const { root } = await cdp.send("DOM.getDocument");
		const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: mic });
		await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover", "focus-visible"] });
		const paint = await page.$eval(mic, button => {
			const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(button);
			return [outlineStyle, outlineWidth, outlineOffset, getComputedStyle(button.parentElement).clipPath];
		});
		assert.deepEqual(paint, ["solid", "1px", "-2px", "inset(-24px 0px)"], `${label}: hover paint is clipped and focus outline remains inside the button`);
		await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
	} finally { await cdp.detach(); }
}

async function recording(page, description) {
	await page.click(mic);
	await page.waitForFunction(() => document.querySelector('[data-testid="dictation-meter"]')?.childElementCount > 0);
	await page.waitForFunction(() => [...document.querySelector('[data-testid="dictation-meter"]').children].some(cell => parseFloat(cell.style.height) > 2));
	const g = await geometry(page);
	usable(g, description);
	await page.click(mic);
	await page.waitForSelector(`${mic}[aria-label="Dictate"]`, { visible: true });
}

export async function checkNarrowComposer({ browser, base, data, request, child, customModel, quiz }) {
	const at = new Date().toISOString();
	const levels = ["off", "minimal", "medium", "high"];
	const pick = id => ({ model: { provider: "custom", id }, thinkingLevel: "minimal" });
	const modelEntries = [model, longModel, customModel].map(id => ({ id, name: id, provider: "custom", reasoning: true, input: ["text"], supportedLevels: levels,
		contextWindow: 200_000, cost: null, maxTokens: null }));
	const slots = { strong: pick(customModel), cheap: pick(customModel), vision: pick(customModel) };
	for (const [chat, chosen] of [[id, model], [longId, longModel], [quizId, model]]) {
		const messages = [{ id: "learner", role: "user", content: "Can we compare two small graphs?", timestamp: 1 }, {
			id: "tutor", role: "assistant", content: [{ type: "text", text: "A triangle has three edges. Each of its three vertices has two neighbours." }],
			api: "openai-completions", provider: "custom", model: chosen, stopReason: "stop", timestamp: 2,
			usage: { input: 38_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 38_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		}];
		if (chat === quizId) messages.push({ ...quiz, model: chosen, timestamp: 3 });
		await writeFile(path.join(data, "chats", `${chat}.json`), JSON.stringify({ id: chat, title: "Narrow composer controls", createdAt: at, updatedAt: at,
			settings: pick(chosen), messages }));
	}
	let transcriptionCalls = 0;
	const newPage = async (desktop = false, missingSetup = false) => {
		const context = await browser.createBrowserContext();
		const page = await context.newPage();
		page.on("pageerror", error => child.diagnostic(String(error?.stack ?? error)));
		page.on("requestfailed", req => { if (req.url().startsWith(base) && !req.url().includes("hmr")) child.diagnostic(`${req.url()}: ${req.failure()?.errorText}`); });
		if (desktop) await page.setUserAgent((await browser.userAgent()) + " Electron/42.0.0");
		await page.setRequestInterception(true);
		page.on("request", req => {
			const send = body => req.respond({ contentType: "application/json", body: JSON.stringify(body) });
			if (req.url() === base + "/api/models") return send({ providers: [{ id: "custom", keyPresent: true }], slots, models: modelEntries });
			if (req.url() === base + "/api/settings" && req.method() === "GET") return send({ settings: { version: 1, models: slots,
				dictation: missingSetup ? {} : { engine: "custom", customBaseUrl: base, customModel: "audio-fixture" } }, dictationEngine: missingSetup ? null : "custom" });
			if (missingSetup && req.url() === base + "/api/keys") return send({ keys: [], providers: [] });
			if (req.url() === base + "/api/stt/transcribe/custom") { transcriptionCalls++; return send({ text: "" }); }
			return req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort();
		});
		await page.evaluateOnNewDocument(() => {
			// Dev chunks can fill the default buffer before the side-thread fetch.
			performance.setResourceTimingBufferSize(2000);
			navigator.mediaDevices.getUserMedia = async () => {
				if (window.denyFixtureMic === "hold") {
					await new Promise((_, reject) => {
						window.denyPendingFixtureMic = () => {
							delete window.denyPendingFixtureMic;
							reject(new DOMException("fixture", "NotAllowedError"));
						};
					});
				}
				if (window.denyFixtureMic) throw new DOMException("fixture", "NotAllowedError");
				// Use the browser's real Web Audio and worklet, not microphone
				// permission or a model/provider. The fixture tone drives the meter.
				const ctx = new AudioContext();
				const osc = ctx.createOscillator();
				const output = ctx.createMediaStreamDestination();
				osc.connect(output); osc.start();
				await ctx.resume();
				const [track] = output.stream.getAudioTracks();
				const stop = track.stop.bind(track);
				track.stop = () => { stop(); osc.stop(); void ctx.close(); };
				return output.stream;
			};
		});
		return page;
	};
	const goto = async (page, route) => {
		const response = await page.goto(base + route, { waitUntil: "domcontentloaded", timeout: 45_000 })
			.catch(cause => { throw new Error(`Could not load composer fixture ${route}`, { cause }); });
		assert.equal(response?.status(), 200, route);
		await page.waitForSelector(mic, { visible: true });
		await page.addStyleTag({ content: "nextjs-portal { display: none; }" });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
	};
	const openSession = (page, session = id) => goto(page, `/chat/${session}`);
	const sessionStages = ["wide", "stats-ellipsis", "icon", "stacked", "truncated"];
	const sweep = async (page, label, expected) => {
		const points = await stageBoundaries(page);
		assert.deepEqual(points.map(({ stage }) => stage), expected, label);
		child.diagnostic(`${label} toolbar breakpoints: ${points.map(({ w, stage }) => `${stage} ${w}px`).join(", ")}`);
	};
	const report = (label, g) => child.diagnostic(`${label}: pane ${g.pane}px, toolbar ${g.baseWidth}→${g.bar.w}px × ${g.bar.h.toFixed(1)}px; mic ${g.mic.w.toFixed(1)}px, ${g.stage}`);
	const notice = '[data-testid="dictation-error-notice"]';
	const dismiss = '[data-testid="dictation-notice-dismiss"]';
	const settingsAction = '[data-testid="dictation-notice-settings"]';
	const mainField = '[data-testid="composer"] [data-file-path-input]';
	const toolbarControl = '[data-testid="stats-model"]';
	const focused = (page, selector) => page.$eval(selector, node => document.activeElement === node);
	async function toggleDictation(page) {
		await page.keyboard.down("Control");
		try { await page.keyboard.press("d"); }
		finally { await page.keyboard.up("Control"); }
	}
	async function denyAfterConnecting(page, focus) {
		await page.evaluate(() => { window.denyFixtureMic = "hold"; });
		await page.focus(focus);
		await toggleDictation(page);
		await page.waitForFunction(() => typeof window.denyPendingFixtureMic === "function");
		assert.ok(await focused(page, focus), "focus stays in place while connecting");
		await page.evaluate(() => window.denyPendingFixtureMic());
		await page.waitForSelector(notice);
		assert.ok(await focused(page, focus), "the asynchronous error does not move focus");
		await page.evaluate(() => { window.denyFixtureMic = false; });
	}
	async function noticeAbove(page, editor = "[data-attachment-composer]") {
		await page.waitForSelector(notice, { visible: true });
		await page.waitForFunction((notice, editor) => {
			const alert = document.querySelector(notice);
			const field = alert?.closest("[data-dictation-scope]")?.querySelector(editor);
			if (!field) return false;
			const n = alert.getBoundingClientRect(), f = field.getBoundingClientRect();
			return n.top >= 0 && n.bottom <= f.top + 1 && n.left >= f.left - 1 && n.right <= f.right + 1;
		}, {}, notice, editor);
		return page.$eval(notice, node => node.getBoundingClientRect().toJSON());
	}
	for (const theme of ["default", "ivory"]) {
		await request(base, "/api/settings/appearance", "PUT", { theme });
		let page = await newPage();
		const freshPage = async (missingSetup = false) => {
			// A fresh document for each fixture cannot inherit an open
			// menu, live dock animation, interception or audio worklet.
			await page.browserContext().close();
			page = await newPage(false, missingSetup);
		};
		try {
			await width(page, 1920);
			await openSession(page);
			await openPanel(page);
			for (const w of [640, 660, 680]) {
				await width(page, w);
				await paneState(page, true, true);
				const g = await geometry(page);
				usable(g, `${theme}/${w} both panels`);
				report(`${theme}/${w} both panels`, g);
			}
			for (const [w, stage] of [[1920, "wide"], [1160, "stats-ellipsis"], [1065, "icon"], [928, "stacked"], [640, "truncated"]]) {
				await width(page, w);
				const g = await geometry(page);
				assert.equal(g.stage, stage, JSON.stringify(g));
				usable(g, `${theme}/${stage}`);
				assert.equal(g.name, "Dictate");
				if (stage === "wide") await sweep(page, `${theme}/${model}`, sessionStages);
				const prefix = `composer-${theme}-session-${stage}`;
				report(prefix, g);
				if (theme === "default") {
					await screenshot(page, prefix);
					await checkMicPaint(page, prefix);
					await menus(page);
					await recording(page, prefix);
				}
			}
			assert.deepEqual(await page.$$eval(`${bar} button`, buttons => buttons.map(button => button.dataset.testid)),
				["stats-summary", "dictation-toggle", "stats-model", "stats-thinking"]);
			await page.hover(mic);
			await page.waitForFunction(() => [...document.querySelectorAll('[role="tooltip"]')].some(node => node.textContent.startsWith("Dictate")));
			await denyAfterConnecting(page, toolbarControl);
			await page.waitForSelector(`${mic}[aria-label="Dictation failed: Microphone permission denied"]`);
			await noticeAbove(page);
			assert.ok(await page.$eval(notice, node => node.textContent.includes("Microphone permission denied")));
			assert.equal(await page.$(settingsAction), null);
			await page.focus(mainField);
			await page.keyboard.press("Tab");
			assert.ok(await page.$eval(dismiss, node => document.activeElement === node));
			await page.keyboard.press("Enter");
			await page.waitForSelector(notice, { hidden: true });
			assert.ok(await page.$eval(mainField, node => document.activeElement === node));
			await page.evaluate(() => { window.denyFixtureMic = false; });
			await recording(page, `${theme}/error recovery`);

			// Exercise both panel toggles and continuously shrink across
			// thresholds with one stable viewport measurement per frame.
			for (const [left, right] of [[true, true], [false, true], [false, false], [true, false]]) {
				if ((await page.$eval("aside.sidebar-motion", el => el.getAttribute("aria-hidden") === "false")) !== left) {
					await page.evaluate(() => window.dispatchEvent(new Event("lh:kbd-toggle-sidebar")));
				}
				if (right !== Boolean(await page.$(panel))) {
					await page.click(right ? "[data-right-panel-reveal]" : '[aria-label="Hide right panel"]');
				}
				await paneState(page, left, right);
				for (const w of [1920, 1440, 1100, 980, 854, 680, 660, 640]) {
					await width(page, w);
					usable(await geometry(page), `${theme}/${w} sidebar ${left}, companion ${right}`);
				}
			}

			if (theme === "default") {
				await freshPage();
				await width(page, 1440);
				await openSession(page, longId);
				await paneState(page, true, false);
				await sweep(page, `${theme}/${longModel}`, sessionStages);

				// The pending-question dock must borrow from the same rails as
				// the idle composer, even while its own shell is adapting.
				await freshPage();
				await width(page, 1920, 900);
				await openSession(page, quizId);
				const option = '[data-testid="question-dock"] button[role="radio"]';
				await page.waitForSelector(option, { visible: true });
				await openPanel(page);
				await sweep(page, "pending quiz", sessionStages);
				await width(page, 640, 900);
				await paneState(page, true, true);
				await page.waitForSelector(option, { visible: true });
				const quizGeometry = await geometry(page);
				assert.equal(quizGeometry.pane, 128);
				assert.equal(quizGeometry.stage, "truncated");
				usable(quizGeometry, "pending quiz at 640×900 with both panels");
				report("pending quiz at 640×900 with both panels", quizGeometry);
				await page.evaluate(() => { window.denyFixtureMic = true; });
				await page.click(mic);
				await noticeAbove(page);
				assert.ok(await page.$eval(notice, node => node.closest('[data-dictation-scope]').querySelector('[data-testid="question-dock"]') !== null));
				await page.click(dismiss);
				await page.waitForSelector(notice, { hidden: true });

				// With a walked answer the native question otherwise takes Space.
				// At this height the real dock scrolls above the Thinking field.
				await width(page, 640, 320);
				const thinking = '[data-testid="question-dock"] [data-file-path-input]';
				const viewport = '[data-dock-viewport]';
				await page.focus(thinking);
				await page.keyboard.press("Tab");
				assert.ok(await page.evaluate(() => document.activeElement.matches('[data-kbdrow="0"]')));
				await page.keyboard.press("Tab");
				assert.ok(await focused(page, thinking));
				const answerState = () => page.$$eval(option, rows => rows.map(row => row.getAttribute("aria-checked")));
				const before = await answerState();
				await denyAfterConnecting(page, thinking);
				await page.waitForFunction(selector => {
					const node = document.querySelector(selector);
					return getComputedStyle(node).overflowY === "auto" && node.scrollHeight > node.clientHeight;
				}, {}, viewport);
				await page.$eval(viewport, node => { node.scrollTop = node.scrollHeight; });
				assert.ok(await page.$eval(dismiss, node => node.getBoundingClientRect().bottom <= node.closest('[data-dock-viewport]').getBoundingClientRect().top));
				await page.keyboard.press("Tab");
				assert.ok(await focused(page, dismiss));
				await page.waitForFunction(selector => {
					const node = document.querySelector(selector);
					const rect = node.getBoundingClientRect();
					return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
				}, {}, dismiss);
				await page.keyboard.press("Space");
				await page.waitForSelector(notice, { hidden: true });
				assert.ok(await focused(page, thinking));
				assert.deepEqual(await answerState(), before, "Space activates Dismiss, not the walked answer");

				await freshPage();
				await width(page, 1280, 800);
				await openSession(page);
				await openPanel(page);
				await page.evaluate(() => { window.denyFixtureMic = true; });
				for (const mode of ["panel", "popover"]) {
					const side = `[data-testid="side-thread-${mode}"]`;
					const input = `${side} [data-testid="side-thread-input"]`;
					await page.click(`${side} [data-testid="side-dictation-toggle"]`);
					await page.waitForSelector(`${side} ${notice}`, { visible: true });
					assert.equal(await page.$$eval(notice, nodes => nodes.length), 1);
					await page.focus(input);
					await page.keyboard.press("Tab");
					assert.ok(await focused(page, `${side} ${dismiss}`));
					await page.keyboard.press("Enter");
					await page.waitForSelector(notice, { hidden: true });
					assert.ok(await focused(page, input));
					if (mode === "panel") await page.click('[data-right-panel-native-pin]');
				}

				await freshPage(true);
				await width(page, 640, 500);
				await goto(page, "/chat/new");
				await page.focus(mainField);
				await toggleDictation(page);
				await noticeAbove(page);
				assert.ok(await page.$eval(notice, node => node.textContent.includes("Choose a dictation engine")));
				assert.ok(await page.$eval(mainField, node => document.activeElement === node));
				assert.equal(await page.$('[role="dialog"]'), null);
				await page.keyboard.press("Tab");
				assert.ok(await page.$eval(settingsAction, node => document.activeElement === node));
				await page.keyboard.press("Enter");
				await page.waitForSelector('[data-testid="settings-dialog"] [data-testid="group-dictation"]', { visible: true });
				await page.waitForSelector(notice, { hidden: true });
			}

			for (const [surface, route] of [["home", "/"], ["new", "/chat/new"]]) {
				await freshPage();
				await width(page, 1100);
				await goto(page, route);
				// SSR starts with the sidebar closed. Wait for the saved open
				// state to finish animating so the dock can't move under a click.
				await paneState(page, true, false);
				if (theme === "default") {
					await denyAfterConnecting(page, toolbarControl);
				}
				if (theme === "default" && surface === "home") {
					const original = await noticeAbove(page);
					await page.$eval('[data-attachment-composer] [data-file-path-input]', editor => {
						editor.dispatchEvent(new CustomEvent("lh:insert-file-paths", {
							detail: Array.from({ length: 12 }, (_, index) => `/tmp/attachment-fixture-${index}.txt`),
						}));
					});
					await page.waitForFunction((notice, bottom) => document.querySelector(notice).getBoundingClientRect().bottom < bottom,
						{}, notice, original.bottom);
					const withAttachments = await noticeAbove(page);
					await page.click('[aria-label="Close sidebar"]');
					await paneState(page, false, false);
					const sidebarClosed = await noticeAbove(page);
					assert.notEqual(sidebarClosed.left, withAttachments.left);
					await page.click('[aria-label="Open sidebar"]');
					await paneState(page, true, false);
					await noticeAbove(page);
					await goto(page, route);
					await paneState(page, true, false);
				}
				await sweep(page, `${theme}/${surface}`, ["wide", "icon", "stacked", "truncated"]);
				const samples = [["wide", 640], ["wide", 400], ["icon", 310], ["stacked", 240], ["truncated", 120]];
				for (const [stage, frame] of samples) {
					// A constrained draft dock models the available width a
					// plugin companion can leave without installing test plugins.
					await page.$eval(bar, (node, width) => {
						const dock = node.closest(".lh-composer-fit").parentElement;
						const style = getComputedStyle(dock);
						dock.style.maxWidth = `${width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)}px`;
					}, frame);
					const g = await geometry(page);
					assert.equal(g.stage, stage, JSON.stringify(g));
					usable(g, `${theme}/${surface}/${stage}`);
					if (surface === "home") {
						for (const [mode, prompt] of [["practice", "What do you want to practice?"], ["teach", "What do you want to learn?"]]) {
							await page.click(`[data-testid="home-mode-${mode}"]`);
							await page.waitForFunction(prompt => document.querySelector('[data-testid="composer"] [data-placeholder]')?.dataset.placeholder === prompt, { timeout: 5000 }, prompt)
								.catch(cause => { throw new Error(`${theme}/home/${stage} (${frame}px): click did not switch to ${mode}`, { cause }); });
						}
					}
				}
			}
		} finally { await page.browserContext().close(); }
	}
	assert.ok(transcriptionCalls >= 2, "real AudioWorklet collected and stopped the synthetic audio");

	const desktop = await newPage(true);
	try {
		await width(desktop, 1920);
		await openSession(desktop);
		if (!await desktop.$(panel)) await openPanel(desktop);
		for (const [w, companion] of [[582, true], [320, false]]) {
			await width(desktop, w);
			await paneState(desktop, false, companion);
			const g = await geometry(desktop);
			usable(g, `desktop CSS viewport ${w}px`);
			assert.ok(g.pane >= 320 && closeTo(g.baseWidth, g.bar.w), `no rails borrowed at ${w}px`);
			await menus(desktop);
		}
	} finally { await desktop.browserContext().close(); }
}

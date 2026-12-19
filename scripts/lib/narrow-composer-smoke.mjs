import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const id = "chat_narrow_composer";
const longId = "chat_narrow_composer_long_id";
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
		const logWidth = log?.clientWidth;
		const statsLabel = stats && box(get("stats-cost"));
		const modelText = model.firstElementChild, thinkingText = thinking.firstElementChild;
		const stacked = t.y >= m.bottom;
		const truncated = modelText.scrollWidth > modelText.clientWidth;
		const labelShown = label && getComputedStyle(label).display !== "none";
		const stage = !stacked ? "wide" : truncated ? "truncated" : labelShown ? "stacked" : "icon";
		return { stage, stacked, truncated, labelShown, mic: d, name: dictate.getAttribute("aria-label"), model: m, thinking: t,
			thinkingClipped: thinkingText.scrollWidth > thinkingText.clientWidth,
			labelClipped: !!(labelShown && label.scrollWidth > label.clientWidth),
			stats: stats && box(stats), statsWrap: statsLabel && statsLabel.y >= box(get("stats-context")).bottom,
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
		const points = [];
		const before = fit.style.width;
		for (let w = fit.clientWidth; w >= 50; --w) {
			fit.style.width = `${w}px`;
			const stacked = thinking.offsetTop > model.offsetTop;
			const icon = getComputedStyle(label).display === "none";
			const clipped = labelOf.scrollWidth > labelOf.clientWidth;
			if ((!stacked && icon) || (!icon && label.scrollWidth > label.clientWidth) || (clipped && Math.abs(dictate.getBoundingClientRect().width - 28) > .5)) {
				throw Error(`unexpected toolbar fit at ${w}px: stacked=${stacked} icon=${icon} clip=${clipped}`);
			}
			const stage = !stacked ? "wide" : clipped ? "truncated" : icon ? "icon" : "stacked";
			if (points.at(-1)?.stage !== stage) points.push({ w, stage });
		}
		fit.style.width = before;
		return points;
	});
}

const closeTo = (a, b) => Math.abs(a - b) <= 0.5;
function usable(g, label) {
	assert.ok(g.excess.every(n => n === 0), `${label}: sideways overflow ${JSON.stringify(g)}`);
	assert.ok(g.mic.w >= 27.5 && !g.labelClipped && !g.thinkingClipped, `${label}: clipped controls ${JSON.stringify(g)}`);
	assert.ok(g.fontLoaded && g.font.includes("JetBrains Mono") && g.rem === "16px", `${label}: real font at default size`);
	if (g.stacked) {
		assert.ok(closeTo(g.model.w, g.thinking.w), `${label}: equal stacked pill widths`);
		if (!g.meter) assert.ok(closeTo(g.stackHeight, g.mic.h), `${label}: mic matches the stack height`);
		if (g.stats) assert.ok(g.statsWrap, `${label}: stats wrap in place`);
		if (g.baseWidth >= 240 && g.stats) assert.ok(g.stats.h <= g.stackHeight + 0.5, `${label}: stats fit the stack height`);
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

async function recording(page, description, prefix) {
	await page.click(mic);
	await page.waitForFunction(() => document.querySelector('[data-testid="dictation-meter"]')?.childElementCount > 0);
	await page.waitForFunction(() => [...document.querySelector('[data-testid="dictation-meter"]').children].some(cell => parseFloat(cell.style.height) > 2));
	const g = await geometry(page);
	usable(g, description);
	if (prefix) await screenshot(page, prefix + "-recording");
	await page.click(mic);
	await page.waitForSelector(`${mic}[aria-label="Dictate"]`, { visible: true });
}

export async function checkNarrowComposer({ browser, base, data, request, child, customModel }) {
	const at = new Date().toISOString();
	const levels = ["off", "minimal", "medium", "high"];
	const pick = id => ({ model: { provider: "custom", id }, thinkingLevel: "minimal" });
	const modelEntries = [model, longModel, customModel].map(id => ({ id, name: id, provider: "custom", reasoning: true, input: ["text"], supportedLevels: levels,
		contextWindow: 200_000, cost: null, maxTokens: null }));
	const slots = { strong: pick(customModel), cheap: pick(customModel), vision: pick(customModel) };
	for (const [chat, chosen] of [[id, model], [longId, longModel]]) {
		const messages = [{ id: "learner", role: "user", content: "Can we compare two small graphs?", timestamp: 1 }, {
			id: "tutor", role: "assistant", content: [{ type: "text", text: "A triangle has three edges. Each of its three vertices has two neighbours." }],
			api: "openai-completions", provider: "custom", model: chosen, stopReason: "stop", timestamp: 2,
			usage: { input: 38_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 38_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		}];
		await writeFile(path.join(data, "chats", `${chat}.json`), JSON.stringify({ id: chat, title: "Narrow composer controls", createdAt: at, updatedAt: at,
			settings: pick(chosen), messages }));
	}
	let transcriptionCalls = 0;
	const newPage = async (desktop = false) => {
		const context = await browser.createBrowserContext();
		const page = await context.newPage();
		page.on("pageerror", error => child.diagnostic(String(error?.stack ?? error)));
		page.on("requestfailed", req => { if (req.url().startsWith(base) && !req.url().includes("hmr")) child.diagnostic(`${req.url()}: ${req.failure()?.errorText}`); });
		if (desktop) await page.setUserAgent((await browser.userAgent()) + " Electron/42.0.0");
		await page.setRequestInterception(true);
		page.on("request", req => {
			const send = body => req.respond({ contentType: "application/json", body: JSON.stringify(body) });
			if (req.url() === base + "/api/models") return send({ providers: [{ id: "custom", keyPresent: true }], slots, models: modelEntries });
			if (req.url() === base + "/api/settings" && req.method() === "GET") return send({ settings: { models: slots, dictation: { engine: "custom", customBaseUrl: base, customModel: "audio-fixture" } }, dictationEngine: "custom" });
			if (req.url() === base + "/api/stt/transcribe/custom") { transcriptionCalls++; return send({ text: "" }); }
			return req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort();
		});
		await page.evaluateOnNewDocument(() => {
			navigator.mediaDevices.getUserMedia = async () => {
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
		assert.equal((await page.goto(base + route, { waitUntil: "domcontentloaded" }))?.status(), 200);
		await page.waitForSelector(mic, { visible: true });
		await page.addStyleTag({ content: "nextjs-portal { display: none; }" });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
	};
	const openSession = (page, session = id) => goto(page, `/chat/${session}`);
	const report = (label, g) => child.diagnostic(`${label}: pane ${g.pane}px, toolbar ${g.baseWidth}→${g.bar.w}px × ${g.bar.h.toFixed(1)}px; mic ${g.mic.w.toFixed(1)}px, ${g.stage}`);
	for (const theme of ["default", "ivory"]) {
		await request(base, "/api/settings/appearance", "PUT", { theme });
		const page = await newPage();
		try {
			await width(page, 1920);
			await openSession(page);
			await openPanel(page);
			// First assert the original bug, so the exact pre-fix page fails
			// for overflow, not for missing markup or a later interaction.
			for (const w of [640, 660, 680]) {
				await width(page, w);
				await paneState(page, true, true);
				const g = await geometry(page);
				usable(g, `${theme}/${w} both panels`);
				report(`${theme}/${w} both panels`, g);
			}
			for (const [w, stage] of [[1920, "wide"], [1100, "stacked"], [980, "icon"], [928, "truncated"], [640, "truncated"]]) {
				await width(page, w);
				const g = await geometry(page);
				assert.equal(g.stage, stage, JSON.stringify(g));
				usable(g, `${theme}/${stage}`);
				if (stage === "wide" || stage === "stacked") assert.ok(g.labelShown && g.name === "Dictate");
				if (stage === "wide") {
					const points = await stageBoundaries(page);
					assert.deepEqual(points.map(({ stage }) => stage), ["wide", "stacked", "icon", "truncated"]);
					child.diagnostic(`${theme}/${model} toolbar breakpoints: ${points.map(({ w, stage }) => `${stage} ${w}px`).join(", ")}`);
				}
				const prefix = `composer-${theme}-session-${w}-${stage}`;
				report(prefix, g);
				await screenshot(page, prefix);
				if (theme === "default") await menus(page);
				if (shots || w === 640) await recording(page, prefix, prefix);
			}
			assert.deepEqual(await page.$$eval(`${bar} button`, buttons => buttons.map(button => button.dataset.testid)),
				["stats-summary", "dictation-toggle", "stats-model", "stats-thinking"]);
			await page.hover(mic);
			await page.waitForFunction(() => [...document.querySelectorAll('[role="tooltip"]')].some(node => node.textContent.startsWith("Dictate")));
			await page.evaluate(() => { window.denyFixtureMic = true; });
			await page.click(mic);
			await page.waitForSelector(`${mic}[aria-label="Dictation failed: Microphone permission denied"]`);
			await page.hover(mic);
			await page.waitForFunction(() => [...document.querySelectorAll('[role="tooltip"]')].some(node => node.textContent === "Microphone permission denied"));
			if (shots) await page.screenshot({path: path.join(shots, `composer-${theme}-session-error.png`)});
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
				if (theme === "default" && !left && right && shots) {
					// Unlike Electron, an ordinary browser can keep its panel
					// open here. This is diagnostic, outside the supported floor.
					await width(page, 320);
					const g = await geometry(page);
					report(`unsupported browser 320px with its right panel forced open, excess [${g.excess}]`, g);
					await width(page, 640);
				}
			}

			if (shots) {
				await width(page, 1440);
				await openSession(page, longId);
				await paneState(page, true, false);
				const points = await stageBoundaries(page);
				assert.deepEqual(points.map(({ stage }) => stage), ["wide", "stacked", "icon", "truncated"]);
				child.diagnostic(`${theme}/${longModel} toolbar breakpoints: ${points.map(({ w, stage }) => `${stage} ${w}px`).join(", ")}`);
				const truncate = points.at(-1).w;
				for (const frame of [truncate + 8, truncate - 8]) {
					// Pane = window minus sidebar; dock = pane minus the two
					// native gutters and the two compact transcript rails.
					await width(page, frame + 288 + 78);
					const g = await geometry(page);
					report(`${theme}/long-id`, g);
					await screenshot(page, `composer-${theme}-long-id-${g.baseWidth}-${g.stage}`);
				}
			}

			for (const [surface, route] of [["home", "/"], ["new", "/chat/new"]]) {
				await width(page, 1100);
				await goto(page, route);
				// SSR starts with the sidebar closed. Wait for the saved open
				// state to finish animating so the dock can't move under a click.
				await paneState(page, true, false);
				const samples = surface === "home" ? [["wide", 640], ["stacked", 380], ["icon", 205], ["truncated", 120]]
					: [["wide", 640], ["stacked", 270], ["icon", 205], ["truncated", 120]];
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
					const prefix = `composer-${theme}-${surface}-${stage}`;
					await screenshot(page, prefix);
					if (shots) await recording(page, prefix, prefix);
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
		for (const zoom of [.75, .9, 1, 1.1, 1.25, 1.5, 1.75, 2]) {
			const w = Math.round(640 / zoom);
			await width(desktop, w, Math.round(600 / zoom));
			await paneState(desktop, false, w >= 560);
			const g = await geometry(desktop);
			usable(g, `desktop layout at ${zoom}×`);
			assert.ok(g.pane >= 320 && closeTo(g.baseWidth, g.bar.w), `no rails borrowed at ${zoom}×`);
			report(`desktop UA, CSS viewport ${w}px for 640px at ${zoom}×`, g);
			await screenshot(desktop, `composer-desktop-${zoom}x`);
			await menus(desktop);
		}
	} finally { await desktop.browserContext().close(); }
}

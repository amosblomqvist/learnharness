/** Browser scroll regressions against the real dev UI and a keyless loopback fixture.
 * Run: node --test scripts/smoke-session-scroll.mjs (optional CHROME_PATH and LH_SCROLL_SMOKE_PORTS overrides). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";
import { checkNarrowComposer } from "./lib/narrow-composer-smoke.mjs";

const loopback = "127.0.0.1";
const model = "scroll-fixture";
const firstToken = "Scripted continuation from the scroll fixture.";
const thoughtToken = "Consider how the example fits.";
const columnSelector = "[data-session-find-root]";
const spacerSelector = '[data-testid="dock-spacer"]';
const composerButton = label => `[data-testid="composer"] button[aria-label="${label}"]`;
const inputSelector = name => `[data-testid="${name}"] [contenteditable=true]`;
const prose = (length) => Array.from({ length }, (_, i) => `${i + 1}. A synthetic paragraph compares a short path in a graph to its vector-space representation. No private records or external inference are used in this fixture.`).join("\n\n");
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const user = (id, content) => ({ id, role: "user", content, timestamp: 1 });
const assistant = (id, content, stopReason = "stop") => ({ id, role: "assistant", content, api: "openai-completions", provider: "custom", model, usage, stopReason, timestamp: 2 });
const reply = (id, length) => assistant(id, [{ type: "text", text: prose(length) }]);
const quiz = assistant("quiz", [{ type: "toolCall", id: "q1", name: "quiz", arguments: {
	question: "Which part of the example makes sense?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes is correct.",
} }], "toolUse");

function loopbackProvider(waitForStart, waitForFinish, withReasoning) {
	return createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/v1/models") {
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: model }] }));
			return;
		}
		if (req.method !== "POST" || req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer not-needed") {
			res.writeHead(404).end(); return;
		}
		try {
			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			assert.equal(JSON.parse(Buffer.concat(chunks).toString()).model, model);
			const finish = waitForFinish();
			await waitForStart();
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: "chatcmpl-scroll", object: "chat.completion.chunk", created: 1, model,
				choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			res.write(event({ role: "assistant" }));
			if (withReasoning()) {
				res.write(event({ reasoning_content: thoughtToken }));
				await finish; // Open the live row before any prose or settlement.
			} else await delay(900); // Leave time to distinguish the submit from streamed growth.
			res.write(event({ content: firstToken }));
			await finish; // Keep stream settlement separate from submit and first paint.
			res.end(event({}, "stop") + "data: [DONE]\n\n");
		} catch {
			if (!res.headersSent) res.writeHead(400);
			res.end();
		}
	});
}

function smokePortRange() {
	const setting = process.env.LH_SCROLL_SMOKE_PORTS ?? "3140-3149";
	assert.match(setting, /^\d{1,5}-\d{1,5}$/, "LH_SCROLL_SMOKE_PORTS must be FIRST-LAST");
	const [first, last] = setting.split("-").map(Number);
	assert.ok(first > 0 && last <= 65535 && first < last, "LH_SCROLL_SMOKE_PORTS must include at least two valid ports");
	return [first, last];
}

async function bindSmokePort(server, [first, last]) {
	for (let port = first; port <= last; port++) {
		try { server.listen(port, loopback); await once(server, "listening"); return port; }
		catch (error) { if (error.code !== "EADDRINUSE") throw error; }
	}
	throw new Error(`No free loopback smoke port in ${first}-${last}`);
}

async function request(base, endpoint, method = "GET", body, headers = {}) {
	const response = await fetch(base + endpoint, { method, headers: { origin: base, "content-type": "application/json", ...headers },
		body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
	const result = await response.json();
	assert.ok(response.ok, `${method} ${endpoint}: ${response.status} ${JSON.stringify(result)}`);
	return [response, result];
}

async function wheelTranscriptPadding(page, deltaY, label) {
	const margin = await page.$eval(columnSelector, node => {
		const column = node.getBoundingClientRect();
		const viewport = node.parentElement.parentElement.getBoundingClientRect();
		const x = Math.round(column.left + 18);
		const top = Math.ceil(Math.max(0, column.top, viewport.top));
		const bottom = Math.min(innerHeight, column.bottom, viewport.bottom);
		// The dock can overlap the scroll viewport. Aim at the actual
		// transcript padding, clear of the dock and nested scrollers.
		const coveredBy = new Set();
		for (let y = top + 8; y < bottom - 8; y += 8) {
			const hit = document.elementFromPoint(x, y);
			if (hit === node) return { x, y };
			coveredBy.add(hit?.outerHTML.split(">")[0] ?? "outside viewport");
		}
		return { x, top, bottom, coveredBy: [...coveredBy] };
	});
	assert.ok("y" in margin, `${label} has no exposed transcript padding for the wheel: ${JSON.stringify(margin)}`);
	await page.mouse.move(margin.x, margin.y);
	const covering = await page.$eval(columnSelector, (node, { x, y }) => {
		const hit = document.elementFromPoint(x, y);
		return hit === node ? null : hit?.outerHTML.split(">")[0] ?? "outside viewport";
	}, margin);
	assert.equal(covering, null, `${label} wheel targets the transcript padding`);
	await page.mouse.wheel({ deltaY });
	return margin;
}

async function startTrace(page, foldedSelector, postPaint = false) {
	return page.evaluate(({ columnSelector, spacerSelector, foldedSelector, postPaint }) => {
		const column = document.querySelector(columnSelector);
		const content = column.parentElement;
		const scroll = content.parentElement;
		const spacer = content.querySelector(spacerSelector);
		const snapshots = [];
		const visible = scroll.getBoundingClientRect();
		const anchor = foldedSelector && [...column.querySelectorAll("p")].find(p => {
			const r = p.getBoundingClientRect();
			return r.top >= visible.top && r.top < visible.top + visible.height / 6;
		});
		let frame, timer;
		let active = true;
		const record = () => {
			if (!active) return;
			const overlay = document.querySelector(".lh-chat-dock-overlay");
			const fixedTop = selector => overlay?.querySelector(selector)?.getBoundingClientRect().top ?? null;
			const sample = { top: scroll.scrollTop, total: scroll.scrollHeight, viewport: scroll.clientHeight, reserve: spacer.offsetHeight,
				...(foldedSelector ? {
					anchor: anchor?.getBoundingClientRect().top ?? null, folded: !!document.querySelector(foldedSelector),
					dock: overlay.getBoundingClientRect().height, dockTop: overlay.getBoundingClientRect().top,
					upperTop: fixedTop("[data-dock-scroll-area]"),
					fixed: [
						fixedTop('[data-testid="practice-thinking-field"],[data-testid="thinking-field"],[data-testid="answer-field"]'),
						fixedTop('[data-testid="practice-send"], form button[type="submit"]'),
						fixedTop("[data-question-options]"),
						document.querySelector('[data-testid="stats-bar"]')?.getBoundingClientRect().top ?? null,
					],
					innerHeight: overlay.querySelector("[data-dock-scroll-area]")?.scrollHeight ?? null,
					toEnd: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
				} : {}) };
			if (JSON.stringify(sample) !== JSON.stringify(snapshots.at(-1))) snapshots.push(sample);
		};
		const observer = new ResizeObserver(record);
		if (!postPaint) {
			observer.observe(content);
			observer.observe(spacer);
			scroll.addEventListener("scroll", record);
		}
		const tick = () => {
			// A WAAPI geometry sample can precede the reserve's own rAF
			// update. Only compare the two after that frame's paint.
			if (postPaint) timer = setTimeout(record, 0);
			else record();
			frame = requestAnimationFrame(tick);
		};
		record();
		frame = requestAnimationFrame(tick);
		window.stopScrollSmokeTrace = () => {
			active = false;
			cancelAnimationFrame(frame);
			clearTimeout(timer);
			observer.disconnect();
			scroll.removeEventListener("scroll", record);
			return snapshots;
		};
		return snapshots[0];
	}, { columnSelector, spacerSelector, foldedSelector, postPaint });
}

async function bottom(page) {
	await page.mouse.move(1100, 100);
	await page.mouse.wheel({ deltaY: 50000 });
	await page.waitForFunction(selector => {
		const scroll = document.querySelector(selector).parentElement.parentElement;
		return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2 && !document.querySelector('[aria-label="Scroll to bottom"]');
	}, {}, columnSelector);
}

async function waitForNaturalHeight(page, fitsViewport = false) {
	const dimensions = () => page.evaluate(({ columnSelector, spacerSelector }) => {
		const column = document.querySelector(columnSelector);
		const scroll = column.parentElement.parentElement;
		const natural = column.getBoundingClientRect().height + document.querySelector(spacerSelector).getBoundingClientRect().height;
		return { top: scroll.scrollTop, total: scroll.scrollHeight, viewport: scroll.clientHeight, natural };
	}, { columnSelector, spacerSelector });
	try {
		await page.waitForFunction(({ columnSelector, spacerSelector, fitsViewport }) => {
			const column = document.querySelector(columnSelector);
			const scroll = column.parentElement.parentElement;
			const natural = column.getBoundingClientRect().height + document.querySelector(spacerSelector).getBoundingClientRect().height;
			return fitsViewport ? scroll.scrollHeight === scroll.clientHeight : scroll.scrollHeight <= Math.ceil(Math.max(scroll.clientHeight, natural));
		}, { timeout: 3000 }, { columnSelector, spacerSelector, fitsViewport });
	} catch (error) {
		if (error.name !== "TimeoutError") throw error;
		assert.fail(`Unused space remains below the transcript: ${JSON.stringify(await dimensions())}`);
	}
}

async function checkExplicitDockInteractions(page, { bar, region, form, kind, atRest, fold }) {
	// Read after paint, not in the middle of React's layout effects. Record
	// the actual WAAPI timings without stretching or mocking the transition.
	const startRevealTrace = () => page.evaluate(() => {
		const samples = [], animations = [];
		const original = Element.prototype.animate;
		Element.prototype.animate = function (frames, options) {
			const animation = original.call(this, frames, options);
			if (this.closest(".lh-chat-dock-overlay")) {
				const keys = animation.effect.getKeyframes();
				const kind = keys.some(f => f.height !== undefined) ? "height" :
					keys.some(f => f.maxWidth !== undefined) ? "width" :
						keys.some(f => f.opacity !== undefined) ? "content" : null;
				if (kind) {
					const { duration, easing } = animation.effect.getTiming();
					animations.push({ kind, duration, easing });
				}
			}
			return animation;
		};
		let active = true;
		const read = () => {
			if (!active) return;
			const dock = document.querySelector(".lh-chat-dock-overlay").getBoundingClientRect().height;
			const spacer = document.querySelector('[data-testid="dock-spacer"]').getBoundingClientRect().height;
			samples.push({ dock, spacer });
			requestAnimationFrame(() => setTimeout(read, 0));
		};
		requestAnimationFrame(() => setTimeout(read, 0));
		window.stopExplicitDockTrace = () => {
			active = false;
			Element.prototype.animate = original;
			return { samples, animations };
		};
	});
	for (const motion of ["no-preference", "reduce"]) {
		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: motion }]);
		for (const input of ["click", "Enter"]) {
			await atRest();
			await fold("fold before " + motion + " " + input);
			await delay(300);
			if (input === "Enter") {
				// Enter activates a keyboard-focused control, not a control
				// that the app (or a test's bare .focus()) focused for us.
				await page.keyboard.down("ArrowRight");
				await page.$eval(bar, node => node.focus({ preventScroll: true }));
				await page.keyboard.up("ArrowRight");
				assert.ok(await page.$eval(bar, node => document.activeElement === node && !node.hasAttribute("data-lh-mouse-focus")), "bar has keyboard focus");
			}
			await startRevealTrace();
			if (input === "click") await page.click(bar);
			else await page.keyboard.press("Enter");
			await page.waitForSelector(region, { visible: true });
			await delay(300);
			const trace = await page.evaluate(() => window.stopExplicitDockTrace());
			const label = motion + " " + input;
			assert.ok(trace.samples.length >= 2, label + ": sampled painted frames");
			assert.ok(trace.samples.every(sample => Math.abs(sample.dock - sample.spacer) <= 10),
				label + ": the painted reserve tracks the dock " + JSON.stringify(trace.samples));
			const animations = trace.animations.filter(a => a.duration > 0);
			if (motion === "reduce") assert.deepEqual(animations, [], label + ": no dock motion");
			else {
				assert.ok(animations.some(a => a.kind === "height") && animations.some(a => a.kind === "content"),
					label + ": height and content should still animate");
				for (const a of animations) {
					assert.equal(a.duration, a.kind === "content" ? 160 : 120, label + ": main duration");
					assert.equal(a.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)", label + ": main easing");
				}
			}
			await atRest();
		}
	}
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);

	// The mouse can be on the transcript while focus remains in an answer.
	// Editing that answer breaks the pair of deliberately separate gestures.
	const field = form + ' [data-testid="' + (kind === "practice" ? "practice-thinking-field" : "thinking-field") + '"] [contenteditable=true]';
	for (const input of ["Backspace", "text"]) {
		await page.click(field);
		if (input === "Backspace") await page.keyboard.sendCharacter("X");
		await atRest();
		const contentBefore = await page.$eval(field, el => el.textContent);
		await wheelTranscriptPadding(page, -100, "before editor " + input);
		assert.equal(await page.$(bar), null, "first gesture only arms");
		await delay(300);
		if (input === "Backspace") await page.keyboard.press("Backspace");
		else await page.keyboard.sendCharacter("Q"); // trusted input without keydown
		assert.notEqual(await page.$eval(field, el => el.textContent), contentBefore, "answer was edited");
		await wheelTranscriptPadding(page, -100, "after editor " + input);
		await delay(300);
		assert.equal(await page.$(bar), null, "editing disarms the previous wheel vote");
		await wheelTranscriptPadding(page, -100, "fresh second gesture after editor " + input);
		await page.waitForSelector(bar, { visible: true });
		await delay(300);
		await page.click(bar);
		await page.waitForSelector(region, { visible: true });
		await atRest();
		if (input === "text") {
			await page.click(field);
			await page.keyboard.press("Backspace");
		}
		await delay(300);
	}
}

async function assertAppFonts(page, child) {
	const fonts = await page.evaluate(async () => {
		const root = getComputedStyle(document.documentElement);
		return Promise.all(["--font-jetbrains", "--font-sans3"].map(async property => {
			const [family] = root.getPropertyValue(property).trim().split(",");
			return family && (await document.fonts.load(`16px ${family}`)).some(face => face.status === "loaded") ? family : null;
		}));
	});
	assert.ok(fonts.every(Boolean), `expected both real app fonts: ${JSON.stringify(fonts)}`);
	child.diagnostic(`Loaded app fonts: ${fonts.join(", ")}`);
}

test("session scroll during submit (real Chrome)", { timeout: 180_000 }, async t => {
	assert.notEqual(process.platform, "win32", "This smoke uses owned POSIX process groups");
	const ports = smokePortRange();
	const root = path.resolve(import.meta.dirname, "..");
	const home = await mkdtemp(path.join(tmpdir(), "lh-session-scroll-"));
	const data = path.join(home, "data");
	await mkdir(path.join(data, "chats"), { recursive: true });
	await mkdir(path.join(home, "tmp"));
	const auth = path.join(home, "auth.json");
	await writeFile(auth, "{}");
	const childEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: path.join(home, "tmp"), npm_config_cache: path.join(home, "npm"),
		LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1" };
	let replyStart, replyDone;
	let withReasoning = false;
	const provider = loopbackProvider(() => replyStart?.promise, () => replyDone.promise, () => withReasoning);
	let browser, server, serverOutput = "";
	try {
		const reservation = createServer();
		const port = await bindSmokePort(reservation, ports);
		let providerPort;
		try { providerPort = await bindSmokePort(provider, ports); }
		finally { await new Promise(resolve => reservation.close(resolve)); }
		const base = `http://${loopback}:${port}`;
		server = spawn("npm", ["run", "dev", "--", "--hostname", loopback, "--port", String(port)],
			{ cwd: root, env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		server.stdout.on("data", chunk => { serverOutput += chunk; });
		server.stderr.on("data", chunk => { serverOutput += chunk; });
		const deadline = Date.now() + 30_000;
		for (;;) {
			if (serverOutput.includes("Ready in")) break;
			assert.ok(server.exitCode === null && Date.now() < deadline, `Next did not start:\n${serverOutput}`);
			await delay(50);
		}
		const [settings] = await request(base, "/api/custom-provider");
		const [, configured] = await request(base, "/api/custom-provider", "POST", { baseUrl: `http://${loopback}:${providerPort}/v1`, authMode: "keyless" }, { "if-match": settings.headers.get("etag") });
		assert.ok(configured.models.some(entry => entry.id === model));
		const slot = { model: { provider: "custom", id: model } };
		await request(base, "/api/settings/models", "PUT", { strong: slot, cheap: slot, vision: slot });
		await request(base, "/api/settings/graph", "PUT", { enabled: false, rendering: false });
		browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			env: childEnv, userDataDir: path.join(home, "browser"), headless: true, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"] });
		const smokeCase = process.env.LH_SCROLL_SMOKE_CASE;
		const runDockCases = smokeCase !== "narrow-composer" && smokeCase !== "sticky-thinking";
		if (runDockCases) {
			for (const kind of ["practice", "teach"]) await t.test(`${kind} dock shares the viewport and gives back folded space`, async child => {
				const id = `chat_scroll_dock_${kind}`;
				const at = new Date().toISOString();
				const problem = assistant("problem", [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: prose(24), modelSolution: "Synthetic answer." } }], "toolUse");
				const result = { id: "result", role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 };
				const tallQuiz = assistant("quiz", [{ ...quiz.content[0], arguments: { ...quiz.content[0].arguments, question: prose(24) } }], "toolUse");
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic dock", kind, createdAt: at, updatedAt: at,
					messages: [user("u1", "Synthetic lesson"), reply("a1", 36), ...(kind === "practice" ? [problem, result] : [tallQuiz])] }));
				const page = await browser.newPage();
				const card = kind === "practice" ? "practice-dock" : "question-dock";
				const bar = `[data-testid="${card}-bar"]`;
				const geometry = () => page.$eval(columnSelector, column => {
					const scroll = column.parentElement.parentElement;
					const overlay = document.querySelector(".lh-chat-dock-overlay").getBoundingClientRect();
					const spacer = document.querySelector('[data-testid="dock-spacer"]').getBoundingClientRect();
					return { column: scroll.clientHeight, dock: overlay.height, spacer: spacer.height,
						toEnd: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop };
				});
				try {
					await page.setViewport({ width: 1180, height: 880, hasTouch: true });
					await page.setRequestInterception(true);
					page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
					assert.equal((await page.goto(`${base}/chat/${id}`, { timeout: 60_000, waitUntil: "domcontentloaded" }))?.status(), 200);
					await page.waitForSelector(`[data-testid="${card}"] [data-dock-scroll-area]`, { visible: true });
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					await bottom(page);
					await delay(450); // Let mount/resize and keyboard-focus scroll settle.
					const open = await geometry();
					assert.ok(open.dock <= Math.floor(open.column * 5 / 6) + 2, JSON.stringify(open));
					assert.ok(open.dock > open.column * 2 / 3, "long content should use its available space");
					const form = `[data-testid="${card}"]`;
					const controls = await page.$eval(form, node => {
						const box = node.closest("[data-dock-viewport]").getBoundingClientRect();
						const submit = [...node.querySelectorAll("button")].find(button => button.textContent.includes("Submit"));
						return submit && submit.getBoundingClientRect().top >= box.top && submit.getBoundingClientRect().bottom <= box.bottom + 1;
					});
					assert.ok(controls, "submit control remains visible below the scrolling content");
					const overlay = ".lh-chat-dock-overlay";
					const region = form + " [data-dock-scroll-area]";
					// Use a quiet interval for unrelated setup steps. The rapid-pair
					// regression below deliberately does not wait for that interval.
					const quiet = () => delay(300);
					const atRest = async () => {
						const wait = () => page.waitForFunction(selector => {
							const el = document.querySelector(selector).parentElement.parentElement;
							return el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
						}, {}, columnSelector);
						await wait(); await delay(100); await wait();
					};
					const finishTrace = () => page.evaluate(() => window.stopScrollSmokeTrace());
					const assertStill = async (label, run, folded = false) => {
						await atRest();
						const first = await startTrace(page, bar);
						await run();
						await quiet();
						const trace = await finishTrace();
						const near = (a, b) => a === null ? b === null : b !== null && Math.abs(a - b) <= 2;
						assert.ok(trace.every(sample => sample.folded === folded
							&& near(sample.top, first.top) && near(sample.anchor, first.anchor)
							&& near(sample.reserve, first.reserve) && near(sample.dockTop, first.dockTop)
							&& near(sample.upperTop, first.upperTop) && sample.innerHeight === first.innerHeight
							&& sample.fixed.every((position, index) => near(position, first.fixed[index]))),
							label + ": the first gesture must not move any part of the dock or transcript: " + JSON.stringify(trace));
						assert.equal(await page.$(overlay + "[data-dock-pulling], " + overlay + "[data-dock-opening-pull]"), null, "no elastic preview");
					};
					const fold = async (label, delta = -8) => {
						await quiet();
						await wheelTranscriptPadding(page, -440, label + ": first gesture");
						await quiet();
						assert.equal(await page.$(bar), null, "first gesture must leave dock open");
						await wheelTranscriptPadding(page, delta, label + ": second gesture");
						await page.waitForSelector(bar, { visible: true });
					};

					await checkExplicitDockInteractions(page, { bar, region, form, kind, atRest, fold });

					// Two normal wheel notches should work on the second, even
					// when there wasn't 200 ms of silence between them.
					await wheelTranscriptPadding(page, -100, "rapid fold pair: first notch");
					assert.equal(await page.$(bar), null, "scrollable dock's first notch only arms");
					await delay(65);
					await page.mouse.wheel({ deltaY: -100 });
					await page.waitForSelector(bar, { visible: true });
					await delay(450);
					await wheelTranscriptPadding(page, 100, "one deliberate notch opens the folded dock");
					await page.waitForSelector(region, { visible: true });
					await delay(450);

					// A native inner scroll can leave the browser transaction non-cancelable
					// even for the next deliberate notch. Only its contained edge may fold.
					const nestedTop = await page.$eval(region, el => {
						el.scrollTop = 20;
						const box = el.getBoundingClientRect();
						return { x: box.left + box.width / 2, y: box.top + 10, contains: getComputedStyle(el).overscrollBehaviorY };
					});
					assert.equal(nestedTop.contains, "contain");
					await page.mouse.move(nestedTop.x, nestedTop.y);
					await page.mouse.wheel({ deltaY: -100 });
					await page.waitForFunction(sel => document.querySelector(sel).scrollTop === 0, {}, region);
					assert.equal(await page.$(bar), null, "native approach doesn't fold");
					await delay(90);
					await page.$eval(region, el => el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: false })));
					await page.waitForSelector(bar, { visible: true });
					await delay(450);

					// Probe the actual scrollport clamp at fractional scale, not a mock of
					// scrollTop. A pair still opens if the final packet cannot be canceled.
					const viewport = page.viewport(), scale = kind === "practice" ? 1.25 : 1.5;
					await page.setViewport({ ...viewport, deviceScaleFactor: scale });
					const clamp = await page.$eval(columnSelector, (column, scale) => {
						const scroll = column.parentElement.parentElement, zoom = scroll.style.zoom;
						scroll.style.zoom = String(scale);
						const shim = document.createElement("div");
						shim.dataset.scrollSmokeClamp = ""; shim.style.flex = "none"; scroll.append(shim);
						let residual = 0;
						for (let i = 0; i < 32; i++) {
							shim.style.height = `${10 + i / 8}px`;
							scroll.scrollTop = scroll.scrollHeight;
							const clamped = scroll.scrollTop;
							scroll.scrollTop += 100;
							residual = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
							if (scroll.scrollTop === clamped && residual > 0.01 && residual <= 2) break;
						}
						const t = performance.now();
						const wheel = (time, cancelable) => {
							const event = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable });
							Object.defineProperty(event, "timeStamp", { value: time });
							column.dispatchEvent(event);
						};
						scroll.scrollTop -= 24; wheel(t, true);
						scroll.scrollTop = scroll.scrollHeight; wheel(t + 90, false);
						return { residual, zoom };
					}, scale);
					assert.ok(clamp.residual > 0.01 && clamp.residual <= 2, `positive clamped residue at ${scale}x: ${clamp.residual}`);
					await page.waitForSelector(region, { visible: true });
					await page.$eval(columnSelector, (column, zoom) => {
						column.parentElement.parentElement.style.zoom = zoom;
						document.querySelector("[data-scroll-smoke-clamp]").remove();
					}, clamp.zoom);
					await page.setViewport(viewport); await bottom(page); await delay(450);

					// A single burst can contain one large wheel event, many packets,
					// or a long touchpad tail. None of its distance is a second gesture.
					let margin;
					await assertStill("one large upward burst", async () => {
						margin = await wheelTranscriptPadding(page, -1200, "first upward gesture");
						for (const deltaY of [-100, -90, -70, -50, -30, -10]) await page.mouse.wheel({ deltaY });
					});
					// A consumed first gesture may not escape use-stick-to-bottom.
					const beforeGrowth = await page.$eval(columnSelector, column => {
						const scroll = column.parentElement.parentElement;
						const before = { total: scroll.scrollHeight, top: scroll.scrollTop };
						const el = document.createElement("div"); el.id = "synthetic-growth"; el.style.height = "180px"; column.append(el);
						return before;
					});
					await page.waitForFunction((selector, before) => {
						const el = document.querySelector(selector).parentElement.parentElement;
						return el.scrollHeight >= before.total + 175 && el.scrollTop >= before.top + 175 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
					}, {}, columnSelector, beforeGrowth);
					assert.equal(await page.$('[aria-label="Scroll to bottom"]'), null);
					await page.$eval("#synthetic-growth", el => el.remove());
					await delay(450);
					await wheelTranscriptPadding(page, 80, "reverse direction");
					await quiet();
					await assertStill("first gesture after reversal", async () => {
						margin = await wheelTranscriptPadding(page, -120, "up again");
					});
					// A small second gesture, not a pixel threshold, commits a normal
					// height morph. The spacer must follow the actual painted dock.
					const beforeFold = await startTrace(page, bar, true);
					await wheelTranscriptPadding(page, -8, "second upward gesture");
					await page.waitForSelector(bar, { visible: true });
					await delay(450);
					const folded = await geometry();
					const foldTrace = await finishTrace();
					assert.ok(foldTrace.filter(sample => !sample.folded).every(sample => Math.abs(sample.top - beforeFold.top) <= 2 && Math.abs(sample.anchor - beforeFold.anchor) <= 2), "Transcript moved before fold");
					const firstMovement = foldTrace.find(sample => Math.abs(sample.top - beforeFold.top) > 2);
					assert.ok(firstMovement?.folded && firstMovement.reserve < beforeFold.reserve, "Movement preceded reclaim");
					assert.equal(foldTrace.filter((sample, index) => sample.folded && !foldTrace[index - 1]?.folded).length, 1, "one fold transition");
					assert.ok(open.spacer - folded.spacer > 100 && Math.abs(folded.spacer - folded.dock) <= 2, JSON.stringify({ open, folded }));
					assert.ok(folded.toEnd <= 2, "reserve shrink reaches the real bottom");
					const steps = foldTrace.filter(sample => sample.folded);
					assert.ok(new Set(steps.map(sample => sample.reserve)).size >= 3, "reserve follows multiple painted closing frames");
					assert.ok(steps.every(sample => Math.abs(sample.toEnd) <= 3), "transcript stays anchored to the moving reserve, even on a delayed frame");
					assert.ok(steps.every(sample => Math.abs(sample.reserve - sample.dock) <= 2), "painted geometry and reserve remain coupled");

					// A non-scroll control or a plugin-owned event does not arm
					// the folded dock. Nor does a native mixed-axis rounded alignment.
					await page.$eval(columnSelector, column => {
						const probe = document.createElement("div");
						probe.innerHTML = '<div role="tab" tabindex="0">Tab</div><div contenteditable="plaintext-only">Editor</div><details><summary>Disclosure</summary></details>';
						probe.style.cssText = "position:absolute;top:0;height:0;overflow:hidden";
						column.append(probe);
						for (const [selector, key] of [["[role=tab]", "ArrowDown"], ["[contenteditable]", "End"], ["summary", " "]]) {
							probe.querySelector(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
						}
						for (const wheel of [{ deltaX: 50, deltaY: 10 }, { shiftKey: true, deltaY: 50 }]) {
							probe.dispatchEvent(new WheelEvent("wheel", { ...wheel, bubbles: true, cancelable: true }));
						}
						const claimed = new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true });
						claimed.preventDefault();
						probe.dispatchEvent(claimed);
						probe.remove();
					});
					await quiet();
					assert.ok(await page.$(bar));
					await page.$eval(columnSelector, column => {
						const scroll = column.parentElement.parentElement;
						scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight - 1;
					});
					await delay(450);
					assert.ok((await geometry()).toEnd > 0 && (await geometry()).toEnd <= 2);
					await page.mouse.wheel({ deltaX: 5, deltaY: 1 });
					await quiet();
					assert.ok(await page.$(bar), "a lone pixel of mixed-axis return cannot reveal");
					assert.equal((await geometry()).toEnd, 0, "native alignment reaches the exact end");
					// A sideways-dominant approach can reach the end before its
					// own small vertical-dominant tail. That tail is not a new
					// deliberate edge gesture just because the axis ratio flipped.
					await page.$eval(columnSelector, column => {
						const scroll = column.parentElement.parentElement;
						scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight - 8;
					});
					await delay(450);
					await wheelTranscriptPadding(page, 0, "diagonal approach to bottom");
					await page.mouse.wheel({ deltaX: 20, deltaY: 10 });
					await page.mouse.wheel({ deltaX: 1, deltaY: 8 });
					await quiet();
					assert.ok(await page.$(bar), "diagonal arrival's vertical tail does not reopen");
					assert.ok((await geometry()).toEnd <= 2, "diagonal arrival reaches the true end");
					await wheelTranscriptPadding(page, 100, "fresh deliberate gesture after diagonal arrival");
					await page.waitForSelector(region, { visible: true });
					await delay(450);
					await fold("close before sideways touch arrival");
					await delay(450);
					// Chromium can also finish a single pixel of native alignment
					// during a sideways-dominant touch, even though no deliberate
					// vertical gesture has been recognized by the dock.
					await page.$eval(columnSelector, column => {
						const scroll = column.parentElement.parentElement;
						scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight - 1;
					});
					await delay(450);
					assert.ok((await geometry()).toEnd > 0 && (await geometry()).toEnd <= 2);
					const diagonalMargin = await wheelTranscriptPadding(page, 0, "sideways touch at rounded bottom");
					const touchY = diagonalMargin.y + 45;
					assert.ok(await page.$eval(columnSelector, (node, x, y) => document.elementFromPoint(x, y) === node, diagonalMargin.x, touchY), "diagonal touch starts on transcript padding");
					const diagonalFinger = await page.touchscreen.touchStart(diagonalMargin.x, touchY);
					for (const [x, y] of [[11, -9], [23, -19], [34, -28]]) {
						await diagonalFinger.move(diagonalMargin.x + x, touchY + y);
						await delay(35);
					}
					await diagonalFinger.end();
					await delay(450);
					assert.ok(await page.$(bar), "sideways-dominant native touch arrival is not an opening gesture");
					assert.equal((await geometry()).toEnd, 0, "native touch reaches the exact end");
					// A local pointerdown while the height morph is in flight must
					// not cancel the bottom anchor or revive the initiating gesture.
					await page.evaluate(({ overlay, bar }) => {
						window.scrollSmokeOpeningPointer = false;
						const dock = document.querySelector(overlay);
						const watch = () => {
							const shell = dock.querySelector("[data-attachment-composer]");
							const target = dock.querySelector('[data-testid="practice-thinking-field"],[data-question-options]');
							if (!dock.querySelector(bar) && target && shell.getAnimations().some(animation => animation.playState === "running")) {
								target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
								window.scrollSmokeOpeningPointer = true;
								observer.disconnect();
							}
						};
						const observer = new MutationObserver(watch);
						observer.observe(dock, { childList: true, attributes: true, subtree: true });
					}, { overlay, bar });
					await wheelTranscriptPadding(page, 440, "one vertical opening gesture after diagonal-only arrival");
					for (const deltaY of [90, 60, 30, 10]) await page.mouse.wheel({ deltaY });
					await page.waitForSelector(region, { visible: true });
					await delay(450);
					assert.ok(await page.evaluate(() => window.scrollSmokeOpeningPointer), "a local pointerdown arrived during the opening morph");
					assert.ok((await geometry()).toEnd <= 2, "opening preserves the bottom anchor");

					// Keep the opening morph observable while a reverse wheel burst
					// begins. Reversal at the dock padding must not forward scroll
					// to the transcript during the transition. Once the animation
					// settles, that same stream must be eligible to arm a close.
					await fold("close before reverse-wheel opening");
					await delay(450);
					const reviewShell = "[data-attachment-composer]";
					await page.$eval(reviewShell, node => {
						const animate = node.animate.bind(node);
						node.animate = (frames, options) => animate(frames, { ...options, duration: 700 });
					});
					await page.evaluate(({ overlay, bar, region, reviewShell, columnSelector }) => {
						// Start at the first animated frame, not after a Puppeteer
						// round trip that could accidentally become a new wheel burst.
						window.scrollSmokeReverse = new Promise((resolve, reject) => {
							const deadline = performance.now() + 3000;
							const samples = [];
							let post = 0;
							const step = () => {
								const dock = document.querySelector(overlay);
								const animate = !!dock?.querySelector(reviewShell)?.getAnimations().some(animation => animation.playState === "running");
								if (!samples.length && (document.querySelector(bar) || !document.querySelector(region) || !animate)) {
									if (performance.now() > deadline) { reject(new Error("No opening animation")); return; }
									requestAnimationFrame(step);
									return;
								}
								// Use dock padding: forwarding would synchronously move
								// the transcript, unlike a dispatch on a scrollable child.
								const scroll = document.querySelector(columnSelector).parentElement.parentElement;
								const before = scroll.scrollTop;
								const event = new WheelEvent("wheel", { deltaY: -120 / (1 + samples.length / 5), bubbles: true, cancelable: true });
								dock.dispatchEvent(event);
								samples.push({ animate, prevented: event.defaultPrevented, movement: scroll.scrollTop - before, folded: !!document.querySelector(bar) });
								if ((!animate && ++post >= 3) || performance.now() > deadline) { resolve(samples); return; }
								setTimeout(step, 50);
							};
							requestAnimationFrame(step);
						});
					}, { overlay, bar, region, reviewShell, columnSelector });
					await wheelTranscriptPadding(page, 8, "commit opening before reversal");
					const reversedWheel = await page.evaluate(() => window.scrollSmokeReverse);
					assert.ok(reversedWheel.some(sample => sample.animate) && reversedWheel.filter(sample => !sample.animate).length >= 3, JSON.stringify(reversedWheel));
					assert.ok(reversedWheel.filter(sample => sample.animate).every(sample => sample.prevented && Math.abs(sample.movement) <= 2), "reverse wheel cannot escape an opening dock: " + JSON.stringify(reversedWheel));
					assert.ok(reversedWheel.every(sample => !sample.folded), "one continuous reversed burst never folds the dock again");
					await quiet();
					assert.ok((await geometry()).toEnd <= 2, "opening anchor survives the reversed burst");
					await page.$eval(overlay, node => node.dispatchEvent(new WheelEvent("wheel", { deltaY: -8, bubbles: true, cancelable: true })));
					await page.waitForSelector(bar, { visible: true });
					await delay(850);

					// A new upward touch contact starting on either edge during
					// an opening transition must be explicitly
					// consumed. Synthetic TouchEvents prove cancellation (unlike
					// relying on a particular browser's inertial native behavior).
					await page.evaluate(({ overlay, bar, region, reviewShell, columnSelector }) => {
						window.scrollSmokeOpeningTouch = new Promise((resolve, reject) => {
							const deadline = performance.now() + 3000;
							const wait = () => {
								const dock = document.querySelector(overlay);
								const target = document.querySelector(region);
								const animate = dock?.querySelector(reviewShell)?.getAnimations().some(animation => animation.playState === "running");
								if (!target || document.querySelector(bar) || !animate) {
									if (performance.now() > deadline) { reject(new Error("No opening animation for touch")); return; }
									requestAnimationFrame(wait);
									return;
								}
								target.scrollTop = 0;
								const scroll = document.querySelector(columnSelector).parentElement.parentElement;
								const contact = (surface, identifier) => {
									const r = surface.getBoundingClientRect();
									const y = Math.max(0, r.top) + 20;
									const touch = clientY => new Touch({ identifier, target: surface, clientX: r.x + 18, clientY });
									const send = (type, clientY) => {
										const changed = [touch(clientY)];
										const active = type === "touchend" ? [] : changed;
										const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: active, targetTouches: active, changedTouches: changed });
										surface.dispatchEvent(event);
										return event.defaultPrevented;
									};
									const before = scroll.scrollTop;
									send("touchstart", y);
									const prevented = send("touchmove", y + 70);
									const movement = scroll.scrollTop - before;
									send("touchend", y + 70);
									return { prevented, movement };
								};
								resolve({
									inner: contact(target, 99),
									transcript: contact(document.querySelector(columnSelector), 100),
								});
							};
							requestAnimationFrame(wait);
						});
					}, { overlay, bar, region, reviewShell, columnSelector });
					const openingMargin = await wheelTranscriptPadding(page, 8, "commit opening before fresh touch");
					const freshTouch = await page.evaluate(() => window.scrollSmokeOpeningTouch);
					assert.ok(Object.values(freshTouch).every(sample => sample.prevented && Math.abs(sample.movement) <= 2), "fresh touch cannot escape either edge of the opening dock: " + JSON.stringify(freshTouch));
					// Also exercise a real new CDP touch contact on transcript
					// padding during this same stretched opening, the repro
					// where native scrolling displaced the transcript.
					assert.ok(await page.$eval(reviewShell, node => node.getAnimations().some(animation => animation.playState === "running")), "opening still animating");
					assert.ok(await page.$eval(columnSelector, (node, point) => document.elementFromPoint(point.x, point.y) === node, openingMargin), "fresh touch starts on transcript padding");
					const openingFinger = await page.touchscreen.touchStart(openingMargin.x, openingMargin.y);
					await openingFinger.move(openingMargin.x, openingMargin.y + 45);
					await openingFinger.move(openingMargin.x, openingMargin.y + 150);
					await openingFinger.end();
					await delay(850);
					assert.ok((await geometry()).toEnd <= 2 && !await page.$(bar));
					await page.$eval(reviewShell, node => { delete node.animate; });

					// Native inner scrolling gets its own entire burst, including
					// packets after the scrollbar reaches the edge. That arrival is
					// gesture one; the next deliberate gesture may fold the dock.
					const nested = await page.$eval(region, el => {
						el.scrollTop = 100;
						const box = el.getBoundingClientRect();
						return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 24), top: el.scrollTop };
					});
					assert.ok(nested.top >= 100);
					await assertStill("nested wheel stays native", async () => {
						await page.mouse.move(nested.x, nested.y);
						await page.mouse.wheel({ deltaY: -50 });
						await page.waitForFunction((selector, top) => document.querySelector(selector).scrollTop < top - 20, {}, region, nested.top);
					});
					await assertStill("inner arrival and inertia", async () => {
						await page.$eval(region, el => { el.scrollTop = 20; });
						await page.mouse.move(nested.x, nested.y);
						await page.mouse.wheel({ deltaY: -120 });
						await page.waitForFunction(selector => document.querySelector(selector).scrollTop === 0, {}, region);
						await page.$eval(region, el => {
							for (const wheel of [{ deltaX: 2, deltaY: -1 }, { deltaX: 0, deltaY: 0 }]) {
								el.dispatchEvent(new WheelEvent("wheel", { ...wheel, bubbles: true, cancelable: true }));
							}
						});
						for (const deltaY of [-100, -70, -30, -10]) await page.mouse.wheel({ deltaY });
						await page.$eval(region, el => el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: false })));
					});
					await page.mouse.move(nested.x, nested.y);
					await page.mouse.wheel({ deltaY: -8 });
					await page.waitForSelector(bar, { visible: true });
					await delay(450);
					assert.ok((await geometry()).toEnd <= 2);

					// Return through the transcript normally (the arrival burst
					// never reopens); a separate downward gesture does.
					await wheelTranscriptPadding(page, -160, "read older history");
					await page.waitForFunction(selector => { const el = document.querySelector(selector).parentElement.parentElement; return el.scrollHeight - el.clientHeight - el.scrollTop >= 100; }, {}, columnSelector);
					await quiet();
					await wheelTranscriptPadding(page, 200, "reach latest transcript");
					await page.mouse.wheel({ deltaY: 120 });
					await delay(300);
					assert.ok(await page.$(bar), "arrival burst does not reveal the dock");
					assert.ok((await geometry()).toEnd <= 2);
					await wheelTranscriptPadding(page, 8, "separate downward gesture at bottom");
					await page.waitForSelector(region, { visible: true });
					await delay(450);

					// Consume both committing overshoot and continuation. A new
					// scroll after folding is ordinary native transcript movement.
					await quiet();
					await wheelTranscriptPadding(page, -440, "first gesture before overshoot");
					await quiet();
					const beforeExcess = await startTrace(page, bar);
					await wheelTranscriptPadding(page, -440, "second oversized gesture");
					await page.waitForSelector(bar, { visible: true });
					await page.mouse.wheel({ deltaY: -40 });
					await delay(650);
					const excess = await geometry();
					const excessTrace = await finishTrace();
					assert.ok(excessTrace.filter(sample => sample.folded).every(sample => Math.abs(sample.toEnd) <= 3), "committed gesture never replays overshoot");
					assert.ok(excessTrace.filter(sample => !sample.folded).every(sample => Math.abs(sample.top - beforeExcess.top) <= 2));
					assert.ok(excess.toEnd <= 2);
					await wheelTranscriptPadding(page, -40, "new scroll after fold");
					await page.waitForFunction(selector => { const el = document.querySelector(selector).parentElement.parentElement; return el.scrollHeight - el.clientHeight - el.scrollTop >= 37; }, {}, columnSelector);
					assert.ok((await geometry()).toEnd <= 43, "only new scroll distance is applied");
					assert.ok(await page.$(bar));
					await page.click(bar);
					await page.waitForSelector(region, { visible: true });
					await delay(450);

					// Explicit navigation remains immediate, including a key
					// pressed before the closing animation has settled.
					if (kind === "practice") {
						const shell = "[data-attachment-composer]";
						await page.$eval(shell, node => {
							const animate = node.animate.bind(node);
							node.animate = (frames, options) => animate(frames, { ...options, duration: 700 });
						});
						for (const key of ["End", "PageDown"]) {
							await atRest();
							await page.$eval(columnSelector, column => { const el = column.parentElement.parentElement; el.tabIndex = 0; el.focus({ preventScroll: true }); });
							await fold("fold before " + key);
							assert.ok(await page.$eval(shell, node => node.getAnimations().some(animation => animation.playState === "running")));
							await page.keyboard.press(key);
							await page.waitForSelector(region, { visible: true, timeout: 3000 });
							await delay(850);
							await atRest();
							assert.ok((await geometry()).toEnd <= 2 && !await page.$(bar), key + " reveals immediately");
						}
						await fold("fold before external navigation");
						const externalTop = await page.$eval(columnSelector, column => {
							const scroll = column.parentElement.parentElement;
							scroll.scrollTop = Math.max(0, scroll.scrollTop - 900);
							return scroll.scrollTop;
						});
						await delay(850);
						const preservedTop = await page.$eval(columnSelector, column => column.parentElement.parentElement.scrollTop);
						assert.ok(Math.abs(preservedTop - externalTop) <= 2, "independent scroll navigation takes precedence");
						await page.click(bar);
						await page.waitForSelector(region, { visible: true });
						await delay(850);
						// External movement in the same task as the committing
						// event cannot remove the animated reserve.
						for (let attempt = 0; attempt < 2; attempt++) {
							await atRest();
							await quiet();
							await wheelTranscriptPadding(page, -120, "first gesture before same-task navigation");
							await quiet();
							await startTrace(page, bar);
							await page.$eval(columnSelector, column => {
								const scroll = column.parentElement.parentElement;
								scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -350, bubbles: true, cancelable: true }));
								scroll.scrollTop -= 120;
							});
							await page.waitForSelector(bar, { visible: true });
							await delay(850);
							const trace = await finishTrace();
							const closing = trace.filter(sample => sample.folded);
							assert.ok(new Set(closing.map(sample => sample.reserve)).size >= 5);
							assert.ok(closing.every((sample, i) => (!i || Math.abs(sample.top - closing[i - 1].top) < 150) && Math.abs(sample.reserve - sample.dock) < 100));
							await page.click(bar);
							await page.waitForSelector(region, { visible: true });
							await delay(850);
						}
						await page.$eval(shell, node => { delete node.animate; });
					}

					// Both native docks: a tap is not a swipe; multiple moves in
					// one contact are not a second gesture even after a pause.
					await atRest();
					margin = await wheelTranscriptPadding(page, 0, "touch test location");
					await assertStill("first touch contact", async () => {
						const tap = await page.touchscreen.touchStart(margin.x, margin.y);
						await tap.end();
						const finger = await page.touchscreen.touchStart(margin.x, margin.y);
						await finger.move(margin.x, margin.y + 80);
						await delay(300);
						await finger.move(margin.x, margin.y + 168);
						await finger.end();
					});
					const secondClose = await page.touchscreen.touchStart(margin.x, margin.y);
					await secondClose.move(margin.x, margin.y + 28);
					await page.waitForSelector(bar, { visible: true });
					await secondClose.move(margin.x, margin.y + 130);
					await secondClose.end();
					await delay(650);
					assert.ok((await geometry()).toEnd <= 2, "touch overshoot is consumed");
					const openFinger = await page.touchscreen.touchStart(margin.x, margin.y + 210);
					await openFinger.move(margin.x, margin.y + 138);
					await openFinger.move(margin.x, margin.y + 40);
					await openFinger.end();
					await page.waitForSelector(region, { visible: true });
					await delay(450);
					await atRest();

					if (kind === "practice") {
						await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
						await assertStill("reduced motion first gesture", async () => {
							await wheelTranscriptPadding(page, -440, "reduced motion first gesture");
						});
						await wheelTranscriptPadding(page, -8, "reduced motion second gesture");
						await page.waitForSelector(bar, { visible: true });
						await delay(450);
						await page.click(bar);
						await page.waitForSelector(region, { visible: true });
						await atRest();
						await page.$eval(columnSelector, column => { const el = column.parentElement.parentElement; el.tabIndex = 0; el.focus({ preventScroll: true }); });
						await page.keyboard.press("PageUp");
						await page.waitForSelector(bar, { visible: true });
						await delay(450);
						assert.ok((await geometry()).toEnd <= 2, "first PageUp closes before reading movement");
						await page.keyboard.press("PageUp");
						await page.waitForFunction(selector => { const el = document.querySelector(selector).parentElement.parentElement; return el.scrollHeight - el.clientHeight - el.scrollTop > 100; }, {}, columnSelector);
						assert.ok(await page.$(bar));
					}
					child.diagnostic(JSON.stringify({ open, folded, excess }));
				} finally { await page.close(); }
			});
		}
		if (runDockCases) {
			for (const kind of ["practice", "teach"]) await t.test(`${kind} non-scrollable dock folds and unfolds on one gesture`, async () => {
				const id = `chat_scroll_short_dock_${kind}`, at = new Date().toISOString();
				const problem = assistant("problem", [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "What is voltage?", modelSolution: "Potential difference." } }], "toolUse");
				const result = { id: "result", role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 };
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Short dock", kind, createdAt: at, updatedAt: at,
					messages: [user("u1", "Synthetic lesson"), reply("a1", 36), ...(kind === "practice" ? [problem, result] : [quiz])] }));
				const page = await browser.newPage();
				const card = kind === "practice" ? "practice-dock" : "question-dock";
				const bar = `[data-testid="${card}-bar"]`, region = `[data-testid="${card}"] [data-dock-scroll-area]`;
				try {
					await page.setViewport({ width: 1180, height: 880, hasTouch: true });
					await page.setRequestInterception(true);
					page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
					assert.equal((await page.goto(`${base}/chat/${id}`, { timeout: 60_000, waitUntil: "domcontentloaded" }))?.status(), 200);
					await page.waitForSelector(region, { visible: true });
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					await bottom(page); await delay(450);
					const scrollers = await page.$eval(".lh-chat-dock-overlay", el => [...el.querySelectorAll("*")].filter(n =>
						n instanceof HTMLElement && n.clientHeight > 0 && n.getClientRects().length && /^(auto|scroll)$/.test(getComputedStyle(n).overflowY)
						&& n.scrollHeight > n.clientHeight && getComputedStyle(n).visibility === "visible").map(n => n.outerHTML.slice(0, 100)));
					assert.deepEqual(scrollers, [], "the test's short dock must have no actual vertical scrolling");
					await wheelTranscriptPadding(page, -100, "one wheel on non-scrollable dock");
					await page.waitForSelector(bar, { visible: true });
					await delay(450);
					await wheelTranscriptPadding(page, 100, "one wheel at folded bottom");
					await page.waitForSelector(region, { visible: true });
					await delay(450);
					const margin = await wheelTranscriptPadding(page, 0, "single touch fold location");
					const close = await page.touchscreen.touchStart(margin.x, margin.y);
					await close.move(margin.x, margin.y + 70); await close.end();
					await page.waitForSelector(bar, { visible: true });
					await delay(450);
					const open = await page.touchscreen.touchStart(margin.x, margin.y + 100);
					await open.move(margin.x, margin.y + 30); await open.end();
					await page.waitForSelector(region, { visible: true });
					await delay(450);
					assert.ok(await page.$eval(columnSelector, column => {
						const el = column.parentElement.parentElement;
						return el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
					}), "one touch reopening follows the bottom");
				} finally { await page.close(); }
			});
			await t.test("the scroll-down button stays reachable when the entire dock scrolls", async () => {
				const id = "chat_tiny_dock";
				const at = new Date().toISOString();
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic tiny dock",
					createdAt: at, updatedAt: at, messages: [user("u1", "Synthetic lesson"), reply("a1", 36)] }));
				const page = await browser.newPage();
				const button = '[aria-label="Scroll to bottom"]';
				try {
					await page.setViewport({ width: 1180, height: 880 });
					await page.setRequestInterception(true);
					page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
					assert.equal((await page.goto(`${base}/chat/${id}`, { timeout: 60_000, waitUntil: "domcontentloaded" }))?.status(), 200);
					await page.waitForSelector(inputSelector("composer"));
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					await bottom(page);
					await delay(450);
					await wheelTranscriptPadding(page, -1500, "park the transcript");
					await delay(450);
					await wheelTranscriptPadding(page, -400, "continue reading");
					await page.waitForSelector(button);
					await delay(400);
					await page.setViewport({ width: 1180, height: 230 });
					await page.waitForFunction(() => getComputedStyle(document.querySelector(".lh-chat-dock-overlay").lastElementChild).overflowY === "auto");
					await delay(250);
					const hit = await page.$eval(button, node => {
						const r = node.getBoundingClientRect();
						return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
					});
					assert.ok(hit, "scroll button must be clickable even when its former parent scrolls");
					await page.click(button);
					await page.waitForSelector(button, { hidden: true });
				} finally { await page.close(); }
			});
		}

		if (smokeCase === "dock-budget") return;
		if (smokeCase !== "sticky-thinking") await t.test("narrow composer controls", async child => {
			try { await checkNarrowComposer({ browser, base, data, request, child, customModel: model, quiz }); }
			finally { await request(base, "/api/settings/appearance", "PUT", {}); }
		});
		if (smokeCase === "narrow-composer") return;
		await t.test("long Thinking pins within its block, behind the dock, and collapses back to its start", async child => {
			const id = "chat_sticky_thinking";
			const at = new Date().toISOString();
			// Keep the reasoning in the latest turn, with enough prose below it
			// that the browser need not clamp the return after collapse.
			const messages = [user("before", "Try an example."), reply("prior", 30),
				assistant("thought", [{ type: "thinking", thinking: prose(60) }]), reply("after", 30)];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Sticky Thinking", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			const trigger = `${columnSelector} [data-slot="collapsible-trigger"]`;
			const place = (edge, location) => page.$eval(trigger, (button, { edge, location, column }) => {
				const scroll = button.closest(column).parentElement.parentElement;
				const viewport = scroll.getBoundingClientRect();
				const dock = document.querySelector("[data-dock-viewport]").getBoundingClientRect();
				const rect = button.parentElement.getBoundingClientRect();
				const y = location === "dock" ? (dock.top + dock.bottom) / 2 : viewport.top + location;
				scroll.scrollTo({ top: scroll.scrollTop + rect[edge] - y, behavior: "instant" });
			}, { edge, location, column: columnSelector });
			const geometry = () => page.$eval(trigger, (button, column) => {
				const viewport = button.closest(column).parentElement.parentElement.getBoundingClientRect();
				const rect = button.getBoundingClientRect();
				const dock = document.querySelector("[data-dock-viewport]").getBoundingClientRect();
				const x = (Math.max(rect.left, dock.left) + Math.min(rect.right, dock.right)) / 2;
				const y = (rect.top + rect.bottom) / 2;
				const hit = document.elementFromPoint(x, y);
				return { top: rect.top - viewport.top, bottom: rect.bottom - viewport.top, x, y,
					buttonHit: button.contains(hit), dockHit: !!hit?.closest("[data-dock-viewport]"), pageX: scrollX, pageY: scrollY };
			}, columnSelector);
			try {
				await page.setViewport({ width: 1200, height: 800 });
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				const load = { timeout: 45_000 };
				const [response] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { ...load, waitUntil: "domcontentloaded" }),
					page.waitForResponse(`${base}/api/chats/${id}?view=stats`, load),
				]);
				assert.equal(response?.status(), 200, serverOutput);
				await assertAppFonts(page, child);
				await page.waitForSelector(`${trigger}[aria-expanded="false"]`);
				await page.waitForFunction(selector => {
					const scroll = document.querySelector(selector).parentElement.parentElement;
					return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 4;
				}, {}, columnSelector);
				await wheelTranscriptPadding(page, -260, "leave the transcript's bottom-follow lock");
				await place("top", 120);
				const closed = await geometry();
				assert.ok(closed.buttonHit, `closed heading is reachable: ${JSON.stringify(closed)}`);
				await page.mouse.click(closed.x, closed.y);
				await page.waitForSelector(`${trigger}[aria-expanded="true"]`);
				await place("top", "dock");
				const behindDock = await geometry();
				assert.ok(behindDock.dockHit && !behindDock.buttonHit, `the dock keeps its hit area: ${JSON.stringify(behindDock)}`);
				await place("bottom", -24);
				assert.ok((await geometry()).bottom < 0, "the toggle leaves with the end of the block");
				await place("top", -240);
				const pinned = await geometry();
				assert.ok(Math.abs(pinned.top) < 2 && pinned.buttonHit, `the toggle pins at the transcript edge: ${JSON.stringify(pinned)}`);
				const contentId = await page.$eval(trigger, button => button.getAttribute("aria-controls"));
				assert.ok(contentId, "the open toggle controls the Thinking text");
				await page.mouse.click(pinned.x, pinned.y);
				await page.waitForSelector(`${trigger}[aria-expanded="false"]`);
				// Radix removes aria-controls on close, before the CSS exit finishes.
				await page.waitForFunction(id => !document.getElementById(id)?.getClientRects().length, {}, contentId);
				await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
				const returned = await geometry();
				assert.ok(returned.top >= 0 && returned.top < 32 && returned.buttonHit, `collapse leaves the block start reachable: ${JSON.stringify(returned)}`);
				assert.deepEqual([returned.pageX, returned.pageY], [pinned.pageX, pinned.pageY], "collapse doesn't scroll the page");
			} finally {
				await page.close();
			}
		});
		if (smokeCase === "sticky-thinking") return;
		await t.test("plan marginalia stays inside the log on resize and still opens the plan", async child => {
			const id = "chat_scroll_plan";
			const tree = { nodes: [{ id: "a", title: "Short paths" }, { id: "b", title: "Vector spaces" }], edges: [{ from: "a", to: "b" }], version: 1 };
			const messages = [user("u1", "Compare a graph and a vector space."),
				assistant("plan", [{ type: "toolCall", id: "p1", name: "plan_init", arguments: { tree } }], "toolUse"),
				{ id: "plan-result", role: "toolResult", toolCallId: "p1", toolName: "plan_init", content: [{ type: "text", text: "ok" }], details: { ok: true, tree }, isError: false, timestamp: 2 },
				reply("a1", 1), quiz];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Scroll Smoke", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
			const page = await browser.newPage();
			const wide = 1600;
			const width = value => page.setViewport({ width: value, height: 900 });
			const plan = '[data-testid="plan-marginalia"]';
			const waitForOpacity = opacity => page.waitForFunction((selector, value) => {
				const button = document.querySelector(selector);
				return button && Number(getComputedStyle(button).opacity) === value;
			}, { timeout: 5000 }, plan, opacity);
			try {
				await width(wide);
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				const response = await page.goto(`${base}/chat/${id}`, { timeout: 45_000, waitUntil: "domcontentloaded" });
				assert.equal(response?.status(), 200, serverOutput);
				await page.waitForSelector('aside[aria-hidden="false"] [aria-label="Close sidebar"]', { visible: true });
				await page.waitForSelector('[data-testid="question-dock"] button[role="radio"]', { visible: true });
				await page.evaluate(() => document.fonts.ready.then(() => undefined));
				await waitForOpacity(1);
				const marginalia = await page.waitForSelector(`${plan}:has(svg[aria-label="Plan diagram"])`, { visible: true });
				const narrow = [];
				for (const viewport of [900, 640]) {
					await width(viewport);
					await waitForOpacity(0);
					await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
					const dimensions = await page.$eval('[role="log"]', log => ({ scroll: log.scrollWidth, client: log.clientWidth }));
					narrow.push({ viewport, ...dimensions });
					assert.ok(await marginalia.evaluate(button => button.isConnected), "the pending question's marginalia must stay mounted");
				}
				await width(wide);
				await waitForOpacity(1);
				assert.ok(await marginalia.evaluate(button => button.isConnected), "the same marginalia must fade back in");
				await marginalia.click();
				await page.waitForSelector('[data-testid="plan-popup"] svg[aria-label="Plan diagram"]', { visible: true, timeout: 5000 });
				child.diagnostic(`Log widths with the sidebar open: ${JSON.stringify(narrow)}`);
				assert.deepEqual(narrow.filter(({ scroll, client }) => scroll !== client), [], "narrow log must not overflow horizontally");
			} finally {
				await page.close();
			}
		});
		for (const [scenario, description] of [
			["send", "sending after a tall reply keeps the transcript from jumping up"],
			["resize", "erased-thinking submit stays put and releases spare space on a height-only resize"],
			["short", "erased-thinking submit stays put and a settled short reply leaves no extra space"],
			["stop", "stopping a short reply leaves no extra space"],
			["reading", "settling after a small scroll up preserves the reading position"],
		]) {
			const answer = scenario !== "send";
			const short = scenario === "short" || scenario === "stop";
			await t.test(description, async child => {
				const id = `chat_scroll_${scenario}`;
				replyStart = scenario === "send" ? Promise.withResolvers() : undefined;
				replyDone = Promise.withResolvers();
				const history = [user("u1", "Earlier synthetic question."), reply("a1", answer ? 12 : 2), user("u2", "Another synthetic question."), reply("a2", answer ? 14 : 3)];
				// Keep enough history to be scrolled with a tall draft, even in
				// short sessions whose settled transcript fits the viewport.
				const messages = [...(short ? [] : history), user("u3", "Synthetic start of the last turn."), reply("a3", answer ? 4 : 36), ...(answer ? [quiz] : [])];
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Scroll Smoke", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
				const page = await browser.newPage();
				const navigations = [];
				page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
				const browserErrors = [];
				page.on("pageerror", error => browserErrors.push(String(error)));
				page.on("console", msg => { if (["warning", "error"].includes(msg.type())) browserErrors.push(msg.text()); });
				try {
					page.setDefaultTimeout(15_000);
					await page.setViewport({ width: 1180, height: short ? 960 : 880 });
					await page.setRequestInterception(true);
					page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
					const load = { timeout: answer ? 15_000 : 45_000 }; // First route compiles cold.
					const [response] = await Promise.all([
						page.goto(`${base}/chat/${id}`, { ...load, waitUntil: "domcontentloaded" }),
						// The stats read is kicked off by ChatView's mount effect, not SSR.
						page.waitForResponse(`${base}/api/chats/${id}?view=stats`, load),
					]);
					assert.equal(response?.status(), 200, serverOutput);
					const selector = inputSelector(answer ? "thinking-field" : "composer");
					await page.waitForFunction(selector => document.querySelector(selector)?.getBoundingClientRect().height > 0, {}, selector);
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					if (answer) {
						await page.click('[data-testid="question-dock"] button[role="radio"]:first-of-type');
						await page.waitForSelector('[data-testid="question-dock"] button[role="radio"][aria-checked="true"]');
					}
					await page.focus(selector);
					if (answer) {
						const reserveBefore = await page.$eval(spacerSelector, el => el.offsetHeight);
						const fieldBefore = await page.$eval(selector, el => el.scrollHeight);
						for (let i = 0; i < 14; i++) {
							if (i) {
								await page.keyboard.down("Shift");
								await page.keyboard.press("Enter");
								await page.keyboard.up("Shift");
							}
							await page.keyboard.type(`Example draft line ${i + 1}`);
						}
						// A tall draft must really grow, but the overlay stops at its
						// viewport budget; additional draft lines scroll within it.
						await page.waitForFunction(({ field, spacer, column, reserveBefore, fieldBefore }) => {
							const scroll = document.querySelector(column).parentElement.parentElement;
							const maximum = Math.floor(scroll.clientHeight * 5 / 6);
							return document.querySelector(field).scrollHeight > fieldBefore + 100
								&& document.querySelector(spacer).offsetHeight >= Math.min(reserveBefore + 101, maximum) - 1;
						}, {}, { field: selector, spacer: spacerSelector, column: columnSelector, reserveBefore, fieldBefore });
						await page.$eval(selector, el => {
							const selection = getSelection(), range = document.createRange();
							range.selectNodeContents(el);
							selection.removeAllRanges(); selection.addRange(range);
						});
						await page.keyboard.press("Backspace");
					}
					await page.keyboard.type("Synthetic input.");
					if (short) {
						// Keep the pre-submit form visibly tall with editable blank
						// lines, not stale spacer height. The submitted text trims
						// to one line, so the real submit handoff has space to give back.
						await page.keyboard.down("Shift");
						try { for (let i = 0; i < 13; i++) await page.keyboard.press("Enter"); }
						finally { await page.keyboard.up("Shift"); }
					}
					assert.equal(await page.$eval(selector, el => el.textContent.trim()), "Synthetic input.");
					await bottom(page);
					const before = await startTrace(page);
					assert.ok(before.top > (short ? 0 : 200) && before.total - before.viewport - before.top <= 2, JSON.stringify(before));
					await page.keyboard.press("Enter");
					if (replyStart) {
						const thinking = `${columnSelector} [data-testid="braille-spinner"][aria-label="Thinking"]`;
						await page.waitForSelector(thinking, { visible: true });
						const geometry = await page.$eval(thinking, (spinner, selector) => {
							const column = spinner.closest(selector);
							const learner = [...column.querySelectorAll('[data-testid="user-message"]')].at(-1);
							const style = getComputedStyle(column);
							return { gap: spinner.parentElement.getBoundingClientRect().top - learner.getBoundingClientRect().bottom,
								line: parseFloat(style.getPropertyValue("--lh-prose-size")) * parseFloat(style.getPropertyValue("--lh-prose-leading")) };
						}, columnSelector);
						assert.ok(Math.abs(geometry.gap - geometry.line) < 1, `optimistic Thinking gap must be one reading line: ${JSON.stringify(geometry)}`);
						child.diagnostic(`Optimistic Thinking: ${geometry.gap}px gap, ${geometry.line}px reading line`);
						replyStart.resolve();
					}
					await page.waitForFunction((selector, token) => document.querySelector(selector).textContent.includes(token), {}, columnSelector, firstToken);
					const trace = await page.evaluate(() => window.stopScrollSmokeTrace());
					const lowest = trace.reduce((a, b) => a.top <= b.top ? a : b);
					assert.ok(lowest.top >= before.top - 8, `Transcript jumped up ${before.top - lowest.top}px: ${JSON.stringify({ before, lowest })}`);
					await page.waitForSelector(composerButton("Stop"));
					if (scenario === "resize") {
						await page.setViewport({ width: 1180, height: 660 });
						await waitForNaturalHeight(page);
					}
					if (scenario === "reading") {
						await bottom(page);
						await page.mouse.wheel({ deltaY: -20 });
						await page.waitForFunction(selector => {
							const scroll = document.querySelector(selector).parentElement.parentElement;
							return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop >= 18;
						}, {}, columnSelector);
						const reading = await startTrace(page);
						replyDone.resolve();
						await page.waitForSelector(composerButton("Send"));
						await delay(400); // Include the settle animation, not just the status flip.
						const settled = await page.evaluate(() => window.stopScrollSmokeTrace());
						assert.ok(settled.every(({ top }) => Math.abs(top - reading.top) <= 1), `Settle moved the reader: ${JSON.stringify(settled)}`);
						// Spare height may have gone away when the draft was erased, before
						// settlement. Only real content or the floor protecting this reader
						// (three pixels past the viewport) can justify remaining space.
						const natural = await page.$eval(columnSelector, column =>
							column.getBoundingClientRect().height + document.querySelector(".lh-chat-dock-overlay").getBoundingClientRect().height);
						const allowed = Math.ceil(Math.max(natural, reading.top + reading.viewport + 3));
						assert.ok(settled.at(-1).total <= allowed + 1,
							`Space below the reading viewport was not released: ${JSON.stringify({ reading, settled, natural, allowed })}`);
						await bottom(page);
						await waitForNaturalHeight(page);
						return;
					}
					if (scenario === "stop") await page.click(composerButton("Stop"));
					else replyDone.resolve();
					await page.waitForSelector(composerButton("Send"));
					await waitForNaturalHeight(page, short);
				} catch (error) {
					if (error.name !== "AssertionError") child.diagnostic(`${navigations.slice(-3).join(" → ")}\n${browserErrors.slice(-3).join("\n")}\n${serverOutput.slice(-6000)}`);
					throw error;
				} finally {
					replyStart?.resolve();
					replyDone.resolve();
					await page.close();
				}
			});
		}
		await t.test("an open Thinking row keeps focus through a saved reply and stays open", async child => {
			const id = "chat_thinking_settle";
			const at = new Date().toISOString();
			const messages = [user("before", "Try an example."), reply("prior", 1)];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Thinking settlement", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			replyStart = undefined;
			replyDone = Promise.withResolvers();
			withReasoning = true;
			const trigger = `${columnSelector} [data-slot="collapsible-trigger"]`;
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				const load = { timeout: 45_000 }; // This can be the first chat route to compile.
				const [response] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { ...load, waitUntil: "domcontentloaded" }),
					page.waitForResponse(`${base}/api/chats/${id}?view=stats`, load),
				]);
				assert.equal(response?.status(), 200);
				await assertAppFonts(page, child);
				await page.focus(inputSelector("composer"));
				await page.keyboard.type("Explain the example.");
				await page.keyboard.press("Enter");
				await page.waitForSelector(`${trigger} [aria-label="Thinking"]`, { visible: true });
				await page.waitForSelector(composerButton("Stop"), { visible: true });
				await page.focus(trigger);
				await page.keyboard.press("Space");
				const original = await page.waitForSelector(`${trigger}[aria-expanded="true"]`);
				assert.ok(original);
				await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, columnSelector, thoughtToken);
				replyDone.resolve();
				// The turn-start window also reads this endpoint before persistence.
				// Sample it ourselves only after the browser has settled the stream.
				await page.waitForSelector(composerButton("Send"), { visible: true });
				const [, record] = await request(base, `/api/chats/${id}`);
				assert.equal(record.turnInFlight, false);
				const savedStep = record.messages.find(step => step.role === "assistant" && step.content.some(part => part.thinking === thoughtToken));
				assert.ok(savedStep?.id, "the server persisted the streamed thought");
				await page.waitForFunction(id => document.getElementById(`message-${id}`), {}, savedStep.id);
				await delay(1200); // Past the former one-second auto-close.
				assert.deepEqual(await page.evaluate((node, selector) => ({
					same: node === document.querySelector(selector), open: node.getAttribute("aria-expanded"), focused: node === document.activeElement,
				}), original, trigger), { same: true, open: "true", focused: true });
				await page.keyboard.press("Space");
				await page.waitForSelector(`${trigger}[aria-expanded="false"]`);
			} finally {
				replyDone.resolve();
				withReasoning = false;
				await page.close();
			}
		});
		await t.test("a page opened mid-turn keeps Thinking mounted after loading saved grep output", async child => {
			const id = "chat_seed_during_turn";
			const endpoint = `/api/chats/${id}`;
			const at = new Date().toISOString();
			// Grep can cut an emoji at its 500-unit per-line limit. Flight
			// uses raw UTF-8 for the combined result; the saved JSON does not.
			const grep = Array.from({ length: 3 }, (_, i) => `lesson.txt:${i + 1}:${"x".repeat(499)}\ud83d… [truncated]`).join("\n");
			const history = [user("before", "Try an example."), assistant("grep", [{ type: "toolCall", id: "grep-call", name: "grep", arguments: { pattern: "x" } }], "toolUse"),
				{ id: "grep-result", role: "toolResult", toolCallId: "grep-call", toolName: "grep", content: [{ type: "text", text: grep }], details: grep, isError: false, timestamp: 3 }, reply("prior", 1)];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Mid-turn seed", createdAt: at, updatedAt: at, messages: history }));
			const page = await browser.newPage();
			replyStart = undefined;
			replyDone = Promise.withResolvers();
			withReasoning = true;
			const disclosure = '[data-slot="collapsible-trigger"]';
			const trigger = `${columnSelector} ${disclosure}:has([aria-label="Thinking"])`;
			let checkpoint = "starting the turn";
			let failed = false;
			const onExit = (code, signal) => child.diagnostic(`Chrome exited: ${JSON.stringify({ code, signal, checkpoint })}`);
			const chrome = browser.process();
			chrome?.once("exit", onExit);
			try {
				await request(base, "/api/chat", "POST", { chatId: id, input: { type: "text", text: "Explain the example." } });
				const [, running] = await request(base, endpoint);
				assert.equal(running.turnInFlight, true, "the turn is running before page load");
				assert.deepEqual(running.messages.slice(0, history.length), history);
				checkpoint = "opening and attaching to the page";
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				const [response, attach] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { timeout: 45_000, waitUntil: "domcontentloaded" }),
					page.waitForRequest(`${base}${endpoint}/stream`, { timeout: 45_000 }),
				]);
				assert.equal(response?.status(), 200);
				assert.equal(attach.method(), "GET");
				checkpoint = "loading fonts and opening the live Thinking row";
				await assertAppFonts(page, child);
				await page.waitForSelector(trigger, { visible: true });
				await page.focus(trigger);
				await page.keyboard.press("Space");
				const original = await page.waitForSelector(`${trigger}[aria-expanded="true"]`);
				await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, columnSelector, thoughtToken);
				checkpoint = "settling the open Thinking row";
				replyDone.resolve();
				await page.waitForSelector(composerButton("Send"), { visible: true });
				const [, settled] = await request(base, endpoint);
				assert.equal(settled.turnInFlight, false);
				assert.deepEqual(settled.messages.slice(0, -1), running.messages, "the write-ahead and saved prefix are unchanged");
				const savedStep = settled.messages.at(-1);
				assert.ok(savedStep?.role === "assistant" && savedStep.content.some(part => part.thinking === thoughtToken));
				await page.waitForFunction(id => document.getElementById(`message-${id}`), {}, savedStep.id);
				// The live spinner is gone at settlement. Find the disclosure in
				// the saved reply's group, not by its former streaming label.
				assert.deepEqual(await page.evaluate((node, id, selector) => {
					const saved = document.getElementById(`message-${id}`)?.closest(".lh-transcript-assistant")?.querySelector(selector);
					return { same: node === saved, open: saved?.getAttribute("aria-expanded"), focused: saved === document.activeElement };
				}, original, savedStep.id, disclosure), { same: true, open: "true", focused: true }, "settlement keeps the original open, focused Thinking mount");
			} catch (error) {
				failed = true;
				if (error.name !== "AssertionError") child.diagnostic(`${checkpoint}; Chrome child ${chrome?.pid}; connected=${browser.connected}\n${serverOutput.slice(-5000)}`);
				throw error;
			} finally {
				replyDone.resolve();
				withReasoning = false;
				try { await page.close(); } catch (error) {
					if (!failed) throw error;
					child.diagnostic(`Closing the failed page: ${error.message}`);
				} finally { chrome?.off("exit", onExit); }
			}
		});
		await t.test("reading size scales transcript gaps without moving side actions off their entries", async child => {
			const id = "chat_transcript_rhythm";
			const step = (id, names) => [assistant(id, names.map(name => ({ type: "toolCall", id: `c_call_${name}`, name, arguments: {} })), "toolUse"),
				...names.map(name => ({ id: `result_${name}`, role: "toolResult", toolName: name, toolCallId: `c_call_${name}`,
					content: [{ type: "text", text: "Fixture output" }], details: null, isError: false, timestamp: 3 }))];
			const handoff = { id: "phase", role: "custom", customType: "probe-handoff", display: true, content: "Fixture handoff", timestamp: 3, details: { chatId: id } };
			const compaction = { id: "cut", role: "custom", customType: "compaction", display: true, content: "Fixture summary", timestamp: 6,
				details: { firstKeptMessageId: "kept", tokensBefore: 2000, at: "fixture" } };
			const sendProse = assistant("output", [{ type: "toolCall", id: "send", name: "send_to_user", arguments: { message: "Another paragraph of the same lesson." } }], "toolUse");
			const messages = [assistant("prelude", [{ type: "text", text: "A short tutor passage." }]), user("before", "Learner prompt."), ...step("parallel", ["ls", "find"]), ...step("later", ["read"]),
				assistant("blank", [{ type: "text", text: " " }]), ...step("after_blank", ["grep"]), reply("lesson", 1), sendProse, handoff,
				reply("plan", 1), user("kept", "Continue."), compaction, reply("tail", 1)];
			const save = (id, messages) => writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Transcript Rhythm", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
			await save(id, messages);
			const questionOnlyId = `${id}_question_only`;
			await save(questionOnlyId, [user("before", "Try a quiz."), quiz]);
			const firstQuestion = assistant("answered", [{ type: "toolCall", id: "answered-call", name: "ask_user_question", arguments: { question: "Describe your first step." } }], "toolUse");
			const answered = { id: "answered-result", role: "toolResult", toolName: "ask_user_question", toolCallId: "answered-call", isError: false, timestamp: 3,
				content: [{ type: "text", text: "I drew the route." }], details: { kind: "ask", questionText: "Describe your first step.", text: "I drew the route.", answers: [], dontKnow: false, answeredAt: "fixture" } };
			const precedingLesson = [user("before", "Try a quiz."), assistant("lesson", [{ type: "text", text: "Try the next route." }]), firstQuestion, answered];
			const neighboringIds = [false, true].map(thinking => `${id}_neighbor_${thinking}`);
			await save(neighboringIds[0], [...precedingLesson, quiz]);
			await save(neighboringIds[1], [...precedingLesson, { ...quiz, content: [{ type: "thinking", thinking: "Help the learner make the connection." }, ...quiz.content] }]);
			const minReadingId = `${id}_minimum_reading`;
			await save(minReadingId, [user("before", "Try a quiz."), firstQuestion, answered,
				assistant("short", [{ type: "text", text: "Try the next route." }]), quiz]);
			const tallId = `${id}_tall`;
			await save(tallId, [user("before", "Try a quiz."), reply("tall", 4), quiz]);
			const page = await browser.newPage();
			const speaker = '[data-testid="fixture-side-speaker"]';
			const menu = '[data-testid="transcript-action-menu"]';
			const actionTrigger = side => `.lh-transcript-action-rail:has(${side}) [data-transcript-action-trigger]`;
			// Simulate Local TTS's observed DOM insertion without loading a plugin.
			const insertAction = (selector, label = "Read explanation aloud", testId = "fixture-side-speaker") => page.$eval(selector, (node, { label, testId }) => {
				const button = document.createElement("button");
				button.type = "button";
				button.dataset.testid = testId;
				button.style.cssText = "width:24px;height:24px;flex-shrink:0";
				button.setAttribute("aria-label", label);
				button.textContent = "♫";
				button.onclick = () => { button.dataset.clicked = ""; };
				node.before(button);
			}, { label, testId });
			// Use transcript coordinates: closing the question popover can
			// restore a slightly different scroll offset on a narrow window.
			const rect = selector => page.$eval(selector, (node, column) => {
				const rect = node.getBoundingClientRect();
				return new DOMRect(rect.x, rect.y - document.querySelector(column).getBoundingClientRect().top, rect.width, rect.height).toJSON();
			}, columnSelector);
			const watchRailFrames = selector => page.$eval(selector, button => {
				const rail = button.closest('.lh-transcript-action-rail');
				const frames = [];
				window.railFrames = frames;
				const record = () => {
					const trigger = rail.querySelector('[data-transcript-action-trigger]');
					const ours = Array.from(rail.querySelectorAll('button')).filter(node => getComputedStyle(node).visibility === 'visible');
					const overfull = ours.length > 1 && button.parentElement.offsetHeight > rail.offsetHeight;
					const bad = trigger ? ours.length !== 1 || ours[0] !== trigger : !ours.includes(button) || overfull;
					frames.push({ mode: trigger ? 'menu' : 'direct', bad, visible: ours.map(node => node.getAttribute('aria-label')) });
					// Check past layout/ResizeObserver, not at the start of rAF
					// before the browser has delivered that frame's resize.
					if (window.railFrames === frames) requestAnimationFrame(() => setTimeout(record, 0));
				};
				record();
			});
			const verifyRailFrames = async (before, after) => {
				const frames = await page.evaluate(async () => {
					for (let i = 0; i < 5; i++) await new Promise(resolve => requestAnimationFrame(resolve));
					const frames = window.railFrames;
					window.railFrames = undefined;
					return frames;
				});
				assert.equal(frames[0].mode, before);
				assert.equal(frames.at(-1).mode, after);
				assert.deepEqual(frames.filter(frame => frame.bad), [], "every sampled frame shows only the active control mode");
			};
			const expectFocus = selector => page.waitForFunction(selector => document.querySelector(selector) === document.activeElement, { timeout: 5000 }, selector);
			const openFixture = async id => {
				const [response] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }),
					page.waitForResponse(response => response.url().endsWith(`/api/chats/${id}/side-chats`)),
				]);
				assert.equal(response?.status(), 200);
				await page.evaluate(() => document.fonts.ready.then(() => undefined));
				await page.waitForFunction(() => {
					const sidebar = document.querySelector('aside.sidebar-motion');
					const width = sidebar.getBoundingClientRect().width;
					return sidebar.getAttribute('aria-hidden') === 'true' ? width < 0.1 : width >= 288;
				});
			};
			const assertSpeakerRan = async () => {
				assert.ok(await page.$(`${speaker}[data-clicked]`), "the inserted action still receives clicks");
				assert.equal(await page.$('[data-testid="side-thread-popover"]'), null);
			};
			const pickMenuItem = async (side, label) => {
				await page.click(actionTrigger(side));
				await page.waitForSelector(menu, { visible: true });
				const option = await page.waitForSelector(`::-p-aria([name="${label}"][role="menuitem"])`, { timeout: 5000 });
				await option.click();
				await page.waitForSelector(menu, { hidden: true });
			};
			try {
				await page.setViewport({ width: 1180, height: 880 });
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				await openFixture(id);
				const measure = () => page.$eval(columnSelector, column => {
					const rect = selector => column.querySelector(selector).getBoundingClientRect();
					const source = id => `[data-source-message-id="${id}"]`;
					const rule = '[data-testid="transcript-prose-rule"]';
					const rows = ['[data-learner-passage]', ...["ls", "find", "read", "grep"].map(name => `[data-tool="${name}"]`), source("lesson"), source("output")].map(rect);
					const prelude = rect(source("prelude"));
					const rail = column.querySelector('[data-side-segment-id="prelude"]').closest('.lh-transcript-action-rail');
					const railBox = rail.getBoundingClientRect();
					const scroller = column.parentElement.parentElement;
					const nativeGutter = (scroller.offsetWidth - scroller.clientWidth) / 2;
					const side = (rail.querySelector('[data-transcript-action-trigger]') ?? rail.querySelector('[data-side-segment-id]')).getBoundingClientRect();
					const ruleBox = rect(rule);
					const line = rect(`${rule} [data-slot="separator"]`);
					return {
						rules: column.querySelectorAll(rule).length,
						lineHeight: parseFloat(getComputedStyle(column.querySelector(`${source("lesson")} .lh-prose`)).lineHeight),
						gaps: rows.slice(1).map((row, i) => row.top - rows[i].bottom),
						dividerHeights: [ruleBox.height, rect('[data-testid="phase-divider-plan"]').height, rect('[data-testid="compaction-cut-divider"]').height],
						centerOffset: line.top + line.height / 2 - (ruleBox.top + ruleBox.height / 2),
						ruleEdges: [ruleBox.top - prelude.bottom, rows[0].top - ruleBox.bottom],
						side: { inset: side.left - prelude.right, bottomOffset: side.bottom - prelude.bottom, width: side.width,
							railWidth: railBox.width, railHeight: railBox.height, passageHeight: prelude.height, nativeGutter,
							horizontalOverflow: scroller.scrollWidth - scroller.clientWidth },
					};
				});
				const verify = geometry => {
					const near = (a, b, tolerance = 0.05) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}: ${JSON.stringify(geometry)}`);
					assert.equal(geometry.rules, 1, "only the prose-to-learner transition uses a plain rule");
					const [toTools, ...withinTools] = geometry.gaps.slice(0, 4);
					near(toTools, geometry.lineHeight);
					withinTools.forEach(gap => near(gap, 0.5 * toTools));
					near(geometry.gaps[4], toTools); // tools → prose has only air
					near(geometry.gaps[5], 0.5 * toTools); // adjoining prose reads as one passage
					geometry.dividerHeights.forEach(height => near(height, 3 * toTools));
					geometry.ruleEdges.forEach(delta => near(delta, 0));
					near(geometry.centerOffset, 0);
					const { nativeGutter, railWidth, width: hitWidth, inset } = geometry.side;
					near(inset + hitWidth / 2, Math.min((railWidth + nativeGutter) / 2, railWidth - hitWidth / 2), 0.5);
					assert.equal(geometry.side.horizontalOverflow, 0, "the alignment does not create transcript-wide horizontal overflow");
					near(geometry.side.bottomOffset, 0, 0.5);
					near(geometry.side.width, 24, 0.5);
					near(geometry.side.railHeight, geometry.side.passageHeight, 0.5);
				};
				const initial = await measure();
				verify(initial);
				assert.equal(initial.lineHeight, 24);
				assert.deepEqual(initial.gaps, [24, 12, 12, 12, 24, 12]);
				assert.deepEqual(initial.dividerHeights, [72, 72, 72]);
				for (const proseFontSize of [12, 16, 19, 21, 24]) {
					await request(base, "/api/settings/appearance", "PUT", { proseFontSize });
					await openFixture(id);
					const measured = await measure();
					assert.equal(measured.lineHeight, proseFontSize * 1.5);
					verify(measured);
					child.diagnostic(`Reading ${proseFontSize}px: ${measured.gaps[0]}px gap / ${measured.dividerHeights[0]}px divider / ${measured.gaps[1]}px compact`);
				}
				await request(base, "/api/settings/appearance", "PUT", {});
				await openFixture(id);
				verify(await measure());
				await page.addStyleTag({ content: ':root { --lh-prose-size: 20px !important; }' });
				verify(await measure());
				await page.setViewport({ width: 640, height: 880 });
				await page.$eval(columnSelector, column => { column.parentElement.parentElement.scrollTop = 0; });
				const sideButton = '[data-side-segment-id="prelude"]';
				const beforeSibling = await measure();
				const { inset, railWidth, width: hitWidth, nativeGutter } = beforeSibling.side;
				assert.equal(hitWidth, 24);
				assert.equal(inset, Math.min((railWidth + nativeGutter - hitWidth) / 2, railWidth - hitWidth), "the compact button moves toward center but never into the scrollbar");
				assert.equal(beforeSibling.side.horizontalOverflow, 0);
				const transition = await page.$eval(sideButton, node => getComputedStyle(node).transitionProperty);
				assert.doesNotMatch(transition, /\b(all|visibility)\b/, "a hidden original does not transition visibility");
				const trigger = actionTrigger(sideButton);
				await page.focus(sideButton);
				await watchRailFrames(sideButton);
				await insertAction(sideButton);
				await expectFocus(trigger);
				await verifyRailFrames('direct', 'menu');
				assert.deepEqual(await measure(), beforeSibling, "adding another action leaves transcript and the visible trigger in place");
				// The app placed this focus, so Space presses it and Enter does not.
				await page.keyboard.press("Space");
				await page.waitForSelector(menu, { visible: true });
				await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), {}, menu);
				await page.keyboard.press("Escape");
				await page.waitForSelector(menu, { hidden: true });
				await expectFocus(trigger);
				await watchRailFrames(sideButton);
				await page.$eval(speaker, node => node.remove());
				await expectFocus(sideButton);
				await verifyRailFrames('menu', 'direct');
				assert.deepEqual(await measure(), beforeSibling);
				await insertAction(sideButton);
				await expectFocus(trigger);
				await page.keyboard.press("Space");
				await page.waitForSelector(menu, { visible: true });
				await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), {}, menu);
				await page.keyboard.press("ArrowDown");
				await page.keyboard.press("Enter");
				await assertSpeakerRan();
				await page.waitForSelector(menu, { hidden: true });
				const copy = '[data-testid="fixture-side-copy"]';
				const focusFirstMenuItem = async () => {
					await page.keyboard.press("Space");
					await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), {}, menu);
					await page.keyboard.press("ArrowDown");
					await expectFocus(`${menu} [role="menuitem"]`);
				};
				await insertAction(sideButton, "Copy explanation", "fixture-side-copy");
				await expectFocus(trigger);
				await focusFirstMenuItem();
				await page.$eval(speaker, node => node.remove());
				await expectFocus(trigger); // The rail still overflows.
				await page.waitForSelector(menu, { hidden: true });
				await focusFirstMenuItem();
				await page.$eval(copy, node => node.remove());
				await expectFocus(sideButton);
				await page.waitForSelector(menu, { hidden: true });
				await insertAction(sideButton);
				await expectFocus(trigger);
				const preludeEntry = '[data-source-message-id="prelude"]';
				await watchRailFrames(sideButton);
				await page.$eval(preludeEntry, node => { node.style.minHeight = '100px'; });
				await expectFocus(speaker);
				await verifyRailFrames('menu', 'direct');
				await watchRailFrames(sideButton);
				await page.$eval(preludeEntry, node => { node.style.minHeight = ''; });
				await expectFocus(trigger);
				await verifyRailFrames('direct', 'menu');
				await pickMenuItem(sideButton, "Ask a side question");
				await page.waitForSelector('[data-testid="side-thread-popover"]');
				await page.keyboard.press("Escape");
				await page.waitForSelector('[data-testid="side-thread-popover"]', { hidden: true });

				// A teacher segment can consist of nothing but the pending dock
				// question. Its side action still needs a reachable gutter target.
				await page.setViewport({ width: 580, height: 880 });
				await openFixture(questionOnlyId);
				const questionSide = '[data-side-segment-id="quiz"]';
				await page.waitForSelector(questionSide, { visible: true });
				assert.equal(await page.$eval(questionSide, node => node.closest('[data-transcript-anchor]').getBoundingClientRect().height), 0);
				await page.click(questionSide);
				await page.waitForSelector('[data-testid="side-thread-popover"]');

				// A dock question after an answered question can start a new
				// segment with a short Thinking row or no transcript row at all.
				await page.setViewport({ width: 640, height: 880 });
				for (const neighborId of neighboringIds) {
					await openFixture(neighborId);
					const lessonSide = '[data-side-segment-id="lesson"]';
					await page.waitForSelector(questionSide, { visible: true });
					const hit = await page.$eval(questionSide, node => {
						const box = node.getBoundingClientRect();
						const hits = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2);
						return { hit: node.contains(hits[0]), box: box.toJSON(), hits: hits.slice(0, 5).map(el => el.outerHTML.split(">")[0]) };
					});
					assert.ok(hit.hit, `${neighborId}: ${JSON.stringify(hit)}`);
					await page.click(questionSide);
					await page.waitForSelector('[data-testid="side-thread-popover"]', { timeout: 5000 });
					await page.keyboard.press("Escape");
					await page.waitForSelector('[data-testid="side-thread-popover"]', { hidden: true });
					const hostBoxes = await Promise.all([rect(lessonSide), rect(questionSide)]);
					assert.ok(hostBoxes[0].bottom <= hostBoxes[1].top + 0.5, `${neighborId}: the segment buttons do not overlap`);
					assert.ok(await page.$eval(lessonSide, node => !!node.closest('.lh-transcript-action-entry').querySelector('[data-source-message-id="lesson"]')), "in a mixed segment the explanation owns the rail");
					await insertAction(lessonSide);
					const lessonTrigger = actionTrigger(lessonSide);
					await page.waitForSelector(lessonTrigger, { visible: true });
					assert.deepEqual(await Promise.all([rect(lessonTrigger), rect(questionSide)]), hostBoxes);
					await pickMenuItem(lessonSide, "Read explanation aloud");
					await assertSpeakerRan();
					await page.click(questionSide);
					await page.waitForSelector('[data-testid="side-thread-popover"]');
				}

				await request(base, "/api/settings/appearance", "PUT", { proseFontSize: 12 });
				await openFixture(minReadingId);
				const previousSide = '[data-side-segment-id="answered"]', shortSide = '[data-side-segment-id="short"]';
				await page.waitForSelector(shortSide, { visible: true });
				assert.ok(await page.$eval(previousSide, node => !!node.closest('.lh-transcript-action-entry').querySelector('[data-testid="answered-card"]')), "without prose the answered card owns the rail");
				const prior = await rect(previousSide);
				const short = await rect(shortSide);
				const shortRow = await rect('[data-source-message-id="short"]');
				assert.equal(shortRow.height, 18);
				assert.ok(Math.abs(short.bottom - shortRow.bottom) <= 0.5, "a short entry's lone action aligns to its bottom");
				await insertAction(shortSide);
				await page.waitForSelector(actionTrigger(shortSide), { visible: true });
				assert.deepEqual(await rect(actionTrigger(shortSide)), short);
				assert.deepEqual(await rect(previousSide), prior);
				assert.ok(prior.bottom <= short.top + 0.5, "the short successor does not take any of the previous control's area");
				await page.click(previousSide);
				await page.waitForSelector('[data-testid="side-thread-popover"]');
				await page.keyboard.press("Escape");
				await page.waitForSelector('[data-testid="side-thread-popover"]', { hidden: true });
				await pickMenuItem(shortSide, "Read explanation aloud");
				await assertSpeakerRan();

				await request(base, "/api/settings/appearance", "PUT", {});
				await openFixture(tallId);
				const tallSide = '[data-side-segment-id="tall"]';
				await page.waitForSelector(tallSide, { visible: true });
				const tallRow = '[data-source-message-id="tall"]';
				const beforeTall = await rect(tallRow);
				await insertAction(tallSide);
				await insertAction(tallSide, "Copy explanation", "fixture-side-copy");
				const [top, middle, bottom] = await Promise.all([rect(speaker), rect(copy), rect(tallSide)]);
				assert.equal(top.x, middle.x);
				assert.equal(middle.x, bottom.x);
				assert.equal(middle.top - top.bottom, 2, "the first pair has a 2px vertical gap");
				assert.equal(bottom.top - middle.bottom, 2, "the second pair has a 2px vertical gap");
				assert.ok(Math.abs(bottom.bottom - beforeTall.bottom) <= 0.5, "the full stack ends at the bottom of its entry");
				assert.deepEqual(await rect(tallRow), beforeTall);
				assert.equal(await page.$(actionTrigger(tallSide)), null);
				// The pending dock overlaps this viewport. Exercise real scroll
				// from the start of the passage and expose the stack before clicking.
				const waitForTallScroll = atTop => page.waitForFunction((selector, atTop) => {
					const scroll = document.querySelector(selector).parentElement.parentElement;
					const max = scroll.scrollHeight - scroll.clientHeight;
					return max > 0 && (atTop ? scroll.scrollTop === 0 : max - scroll.scrollTop <= 2);
				}, { timeout: 5000 }, columnSelector, atTop);
				const speakerHit = () => page.$eval(speaker, (node, column) => {
					const { left, top, width, height } = node.getBoundingClientRect();
					const x = left + width / 2, y = top + height / 2;
					const hit = document.elementFromPoint(x, y);
					const scroll = document.querySelector(column).parentElement.parentElement;
					return { x, y, scrollTop: scroll.scrollTop, maxScroll: scroll.scrollHeight - scroll.clientHeight,
						blockedBy: node.contains(hit) ? null : hit?.outerHTML.split(">")[0] ?? "outside viewport",
						inDock: !!hit?.closest("[data-dock-viewport]") };
				}, columnSelector);
				await waitForTallScroll(false);
				await wheelTranscriptPadding(page, -50000, "tall rail fixture");
				await waitForTallScroll(true);
				child.diagnostic(`tall rail at transcript top: ${JSON.stringify(await speakerHit())}`);
				await wheelTranscriptPadding(page, 50000, "tall rail fixture");
				await waitForTallScroll(false);
				const exposed = await speakerHit();
				assert.equal(exposed.blockedBy, null, `the speaker is reachable after scrolling: ${JSON.stringify(exposed)}`);
				await page.mouse.click(exposed.x, exposed.y);
				await assertSpeakerRan();
				await page.$eval(speaker, node => node.remove());
				await expectFocus(copy);
			} finally { await page.close(); }
		});
		await t.test("a compacted chat keeps separate React keys for its cut and demo", async child => {
			const id = "chat_compacted_demo";
			const at = new Date().toISOString();
			const demo = { id: "steer_cut_demo", role: "custom", customType: "subagent-steer", display: true, timestamp: 2,
				content: "The demo is ready.", details: { jobId: "cut_demo", kind: "demo", toolCallId: "demo", result: {
					title: "Compacted demo", html: "<!doctype html><p>Demo fixture</p>", tested: true,
				} } };
			const cut = { id: "summary", role: "custom", customType: "compaction", display: true, timestamp: 4, content: "Summary.",
				details: { firstKeptMessageId: demo.id, tokensBefore: 150_001, at } };
			const messages = [user("before", "Try an example."), demo, reply("settled", 1), cut];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Compacted demo", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			const warnings = [];
			page.on("console", message => {
				if (/same key|duplicate key/i.test(message.text())) warnings.push(message.text());
			});
			try {
				await page.setViewport({ width: 1360, height: 900 });
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				const [response] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }),
					page.waitForResponse(`${base}/api/chats/${id}?view=stats`),
				]);
				assert.equal(response?.status(), 200);
				await assertAppFonts(page, child);
				const opener = '[data-testid="demo-preview"][aria-label="Open Compacted demo in right panel"]:not([disabled])';
				const divider = '[data-testid="compaction-cut-divider"]';
				await page.waitForSelector(opener, { visible: true });
				await page.waitForSelector(divider, { visible: true });
				assert.ok(await page.evaluate((divider, opener) => document.querySelector(divider).compareDocumentPosition(document.querySelector(opener)) & Node.DOCUMENT_POSITION_FOLLOWING, divider, opener));
				await page.click(opener);
				await page.waitForSelector('[data-right-panel] [data-testid="demo-iframe"][title="Compacted demo"]', { visible: true });
				assert.equal((await page.$$(divider)).length, 1);
				assert.deepEqual(warnings, [], "neither hydration nor opening the demo emits a duplicate key warning");
			} finally {
				await page.close();
			}
		});
		await t.test("Thinking after a failed Research brief uses the full card gap", async child => {
			const at = new Date().toISOString();
			const fixtures = [["Research failed: Sign-in required.", "research-brief-card", 1],
				["A brief from the research agent.", "research-complete-badge", 0.5]];
			for (const [brief, card] of fixtures) {
				const id = `chat_${card.replaceAll("-", "_")}`;
				const marker = { id: "steer_research", role: "custom", customType: "subagent-steer", display: true,
					content: brief, timestamp: 2, details: { jobId: "research", kind: "research", toolCallId: "research", result: { brief, sources: [] } } };
				const reply = assistant("thought", [{ type: "thinking", thinking: "Consider the result." }, { type: "text", text: "Here is the best available explanation." }]);
				const messages = [user("before", "Try to find a reference."), marker, reply];
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Research spacing", createdAt: at, updatedAt: at, messages }));
			}
			const page = await browser.newPage();
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				for (const [proseFontSize, width] of [[16, 1360], [24, 640]]) {
					await request(base, "/api/settings/appearance", "PUT", { proseFontSize });
					await page.setViewport({ width, height: 900 });
					for (const [, card, lines] of fixtures) {
						const id = `chat_${card.replaceAll("-", "_")}`;
						assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
						await page.waitForSelector(`${columnSelector} [data-slot="collapsible-trigger"]`, { timeout: 5000 });
						// The SSR trigger can appear before AppearanceProvider applies the reading size.
						await page.waitForFunction(font => getComputedStyle(document.documentElement).getPropertyValue("--lh-prose-size").trim() === font, { timeout: 5000 }, `${proseFontSize}px`);
						const gap = await page.$eval(columnSelector, async (column, card) => {
							await document.fonts.ready;
							const artifact = column.querySelector(`[data-testid="${card}"]`);
							const thinking = column.querySelector('[data-slot="collapsible-trigger"]').closest(".lh-transcript-action-entry");
							return thinking.getBoundingClientRect().top - artifact.getBoundingClientRect().bottom;
						}, card);
						const expected = lines * proseFontSize * 1.5;
						assert.ok(Math.abs(gap - expected) < 0.1, `${card} at ${width}px: ${gap}px vs ${expected}px`);
						child.diagnostic(`${card} at ${width}px and ${proseFontSize}px reading size: ${gap}px`);
					}
				}
			} finally {
				await page.close();
				await request(base, "/api/settings/appearance", "PUT", {});
			}
		});
		await t.test("the prose rule stays at its seam when a live-only parallel trace disappears", async () => {
			const id = "chat_parallel_live_rhythm";
			const intro = assistant("intro", [{ type: "text", text: "A saved explanation." }]);
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Parallel Tools", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [intro] }));
			const page = await browser.newPage();
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				await page.evaluateOnNewDocument(id => {
					const nativeFetch = window.fetch.bind(window);
					window.fetch = (input, ...args) => String(input).endsWith(`/api/chats/${id}/stream`)
						? Promise.resolve(new Response(new ReadableStream({ start(controller) { window.fixtureToolStream = controller; } })))
						: nativeFetch(input, ...args);
					window.EventSource = class extends EventTarget {
						constructor() { super(); window.fixtureSessionEvents = this; }
						close() {}
					};
				}, id);
				await request(base, "/api/settings/appearance", "PUT", { proseFontSize: 20 });
				assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
				await page.evaluate(() => document.fonts.ready.then(() => undefined));
				await page.waitForFunction(() => window.fixtureSessionEvents);
				await page.evaluate(chatId => window.fixtureSessionEvents.dispatchEvent(new MessageEvent("turn-started", { data: JSON.stringify({ chatId }) })), id);
				await page.waitForFunction(() => window.fixtureToolStream);
				const emit = frame => page.evaluate(frame => window.fixtureToolStream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)), frame);
				const pair = assistant("parallel", [{ type: "toolCall", id: "plan", name: "plan_init", arguments: {} },
					{ type: "toolCall", id: "read", name: "read", arguments: { path: "fixture.txt" } }], "toolUse");
				await emit({ type: "message_start", message: pair });
				await page.waitForSelector('[data-testid="live-tool-card"][data-tool="read"]');
				const measure = () => page.$eval(columnSelector, column => {
					const prose = column.querySelector('[data-source-message-id="intro"]').getBoundingClientRect();
					const rule = column.querySelector('[data-testid="transcript-prose-rule"]');
					return { top: rule.getBoundingClientRect().top - prose.bottom, height: rule.getBoundingClientRect().height, count: column.querySelectorAll('[data-testid="transcript-prose-rule"]').length };
				});
				const before = await measure();
				assert.equal(before.count, 1);
				assert.equal(before.height, 90, "the live seam uses three reading lines");
				assert.ok(Math.abs(before.top) <= 0.5, "the rule follows prose, not the live plan trace");
				assert.ok(await page.$('[data-tool="plan_init"]'));
				await emit({ type: "message_end", message: pair });
				await emit({ type: "tool_execution_end", toolName: "plan_init", toolCallId: "plan", result: { content: [{ type: "text", text: "ACK" }], details: { ok: true } }, isError: false });
				await page.waitForSelector('[data-tool="plan_init"]', { hidden: true });
				assert.ok(await page.$('[data-tool="read"]'));
				assert.deepEqual(await measure(), before, "settling the live-only sibling must not move or duplicate the divider");
			} finally {
				await page.close();
				await request(base, "/api/settings/appearance", "PUT", {});
			}
		});
		await t.test("transcript disclosures share their hover and rotation without changing keyboard activation", async () => {
			const id = "chat_transcript_disclosures";
			const call = (name, args) => assistant(`${name}_step`, [{ type: "toolCall", id: `${name}_call`, name, arguments: args }], "toolUse");
			const result = (name, details) => ({ id: `${name}_result`, role: "toolResult", toolName: name, toolCallId: `${name}_call`,
				content: [{ type: "text", text: "Fixture output" }], details, isError: false, timestamp: 3 });
			const messages = [user("before", "Learner prompt."), assistant("thought", [{ type: "thinking", thinking: "A saved thought." }]),
				call("read", { path: "inline-argument.txt" }), result("read", null),
				call("grep", { pattern: "fixture" }), { ...result("grep", null), isError: true },
				call("probe_done", { assessment: { strands: [{ strand: "Fixture", assessment: "Understood." }], summary: "A saved assessment." } }), result("probe_done", { ok: true }),
				call("ask_user_question", { question: "Why?" }), result("ask_user_question", { kind: "ask", questionText: "Why?", text: "A response", answers: [], dontKnow: false, thinking: "Learner thought.", answeredAt: "fixture" }),
				call("probe", { ...quiz.content[0].arguments, question: "Which option is **supported**?", details: "Compare $x^2$." }),
				result("probe", { kind: "quiz", questionText: "Which option is **supported**?", dismissed: true, answers: [], dontKnow: false, answeredAt: "fixture" }),
				{ id: "steer_fixture", role: "custom", customType: "subagent-steer", display: true, content: "Research complete.", timestamp: 4,
					details: { jobId: "fixture", kind: "research", toolCallId: "research_call", result: { brief: "A saved brief.", sources: [] } } },
				{ id: "compaction_fixture", role: "custom", customType: "compaction", display: true, content: "Synthetic summary", timestamp: 5,
					details: { firstKeptMessageId: "before", tokensBefore: 2000, at: "fixture" } }];
			const pendingId = `${id}_pending`;
			const save = (id, messages) => writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Transcript Disclosures", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
			await save(id, messages);
			const pluginFallback = { id: "steer_plugin", role: "custom", customType: "subagent-steer", display: true, content: "Synthetic worker finished", timestamp: 6,
				details: { jobId: "fixture-plugin-job", kind: "plugin", toolCallId: "fixture-plugin-call", result: { pluginId: "fixture-only", toolName: "fixture_worker",
					input: {}, text: "The sample was checked.", outcome: { id: "fixture-task", status: "succeeded", result: {} } } } };
			const invalidDiagram = assistant("diagram", [{ type: "text", text: "```mermaid\nnot a valid diagram declaration\n```" }]);
			await save(pendingId, [...messages, pluginFallback, invalidDiagram, call("quiz", { ...quiz.content[0].arguments, nodeId: "fixture-node", type: "check" })]);
			const page = await browser.newPage();
			let submits = 0;
			try {
				await page.setViewport({ width: 1180, height: 880 });
				await page.setRequestInterception(true);
				page.on("request", req => {
					if (req.url() === `${base}/api/chat` && req.method() === "POST") {
						submits++;
						return req.abort();
					}
					return req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort();
				});
				assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
				await page.evaluate(() => document.fonts.ready.then(() => undefined));
				const selectors = ['[data-slot="collapsible-trigger"]', '[data-tool="read"] > summary', '[data-testid="your-thinking-trigger"]', '[data-testid="research-complete-badge"] > summary', '[data-testid="probe-done-card"] > summary', '[data-testid="dismissed-question-card"] > summary']
					.map(selector => `${columnSelector} ${selector}`);
				assert.match(await page.$eval(selectors[1], node => node.textContent), /inline-argument\.txt/);
				assert.doesNotMatch(await page.$eval(selectors[3], node => node.textContent), /view brief|hide brief/);
				const typography = await page.evaluate(selectors => selectors.map(selector => {
					const node = document.querySelector(selector);
					const { fontFamily, fontSize, color } = getComputedStyle(node);
					const width = node.querySelector(".lh-transcript-chevron").getBoundingClientRect().width;
					return { fontFamily, fontSize, color, width };
				}), selectors);
				assert.ok(typography.every(style => style.fontFamily === typography[0].fontFamily && style.fontSize === typography[0].fontSize && style.color === typography[0].color && style.width === 14), JSON.stringify(typography));
				const isOpen = selector => page.$eval(selector, node => node.tagName === "SUMMARY" ? node.parentElement.open : node.getAttribute("aria-expanded") === "true");
				const keyboardFocus = async selector => {
					await page.mouse.move(2, 2);
					await page.keyboard.press("ArrowRight");
					// Avoid folding the active dock by scrolling to an old card.
					await page.$eval(selector, node => node.focus({ preventScroll: true }));
					await page.keyboard.press("ArrowRight");
					const focus = await page.$eval(selector, node => ({
						active: document.activeElement === node, visible: node.matches(":focus-visible"),
						detailsOpen: node.closest("details")?.open,
						activeElement: document.activeElement?.outerHTML.slice(0, 180),
					}));
					assert.ok(focus.active && focus.visible, `${selector} must have keyboard focus: ${JSON.stringify(focus)}`);
				};
				const toggle = async (selector, key) => {
					const wasOpen = await isOpen(selector);
					await page.keyboard.press(key);
					assert.equal(await isOpen(selector), !wasOpen, `${key} should toggle ${selector}`);
					await page.waitForFunction((selector, wasOpen) => {
						const node = document.querySelector(selector);
						const chevron = node.querySelector(".lh-transcript-chevron");
						return document.activeElement === node && getComputedStyle(chevron).rotate === (wasOpen ? "none" : "90deg");
					}, { timeout: 3000 }, selector, wasOpen);
				};
				// The script places focus on these rows, so Space presses them: Enter
				// presses a control only when the keyboard put focus on it.
				for (const selector of selectors) {
					await page.hover(selector);
					await page.waitForFunction((selector, baseColor) => getComputedStyle(document.querySelector(selector)).color !== baseColor, {}, selector, typography[0].color);
					await keyboardFocus(selector);
					await toggle(selector, "Space");
					await toggle(selector, "Space");
				}
				const dismissed = '[data-testid="dismissed-question-card"]';
				const dismissedTrigger = `${dismissed} > summary`;
				const prompt = `${dismissed} strong`;
				const why = `${dismissed} [data-testid="tucked-explanation"] button`;
				assert.equal(await isOpen(dismissedTrigger), false, "dismissal starts collapsed");
				assert.equal(await page.$eval(prompt, node => node.checkVisibility({ contentVisibilityAuto: true })), false);
				const dismissedChevron = `${dismissedTrigger} .lh-transcript-chevron`;
				await page.$eval(dismissedTrigger, node => node.blur());
				await page.mouse.move(2, 2);
				const collapsed = await page.$eval(dismissedTrigger, node => {
					const chevron = node.querySelector(".lh-transcript-chevron");
					return { color: getComputedStyle(chevron).color, inset: node.getBoundingClientRect().right - chevron.getBoundingClientRect().right,
						padding: parseFloat(getComputedStyle(node).paddingRight), badge: node.querySelector('[data-slot="status-badge"]').textContent };
				});
				assert.equal(collapsed.badge, "Dismissed");
				assert.equal(collapsed.inset, collapsed.padding, "collapsed chevron sits at the right edge");
				await page.hover(dismissedTrigger);
				await page.waitForFunction((selector, color) => getComputedStyle(document.querySelector(selector)).color !== color, { timeout: 5000 }, dismissedChevron, collapsed.color);
				await keyboardFocus(dismissedTrigger);
				await toggle(dismissedTrigger, "Space");
				await page.waitForSelector(prompt, { visible: true });
				assert.equal(await page.$eval(prompt, node => node.textContent), "supported");
				assert.equal(await page.$$eval(`${dismissed} [data-answered-option-label]`, list => list.length), 2);
				assert.equal(await page.$(`${dismissed} [data-mark], ${dismissed} input`), null);
				await keyboardFocus(why);
				await toggle(why, "Space");
				assert.match(await page.$eval(dismissed, node => node.textContent), /Yes is correct\./);
				await keyboardFocus(dismissedTrigger);
				await toggle(dismissedTrigger, "Space");
				assert.equal(await isOpen(why), true, "closing a card does not reset its nested Why disclosure");
				const learnerAnswer = '[data-testid="your-answer"]';
				assert.equal(await page.$eval(learnerAnswer, node => node.querySelector('.whitespace-pre-wrap').textContent), "A response");
				assert.equal(await page.$(`${learnerAnswer} button`), null);

				await keyboardFocus(selectors[3]);
				await toggle(selectors[3], "Space");
				assert.equal(await page.$eval('[data-testid="research-complete-badge"]', node => node.open && node.textContent.includes("A saved brief.")), true);
				const notes = await page.evaluate(() => ["tool-retry", "compaction-divider"].map(id => {
					const { color, justifyContent } = getComputedStyle(document.querySelector(`[data-testid="${id}"]`));
					return { color, justifyContent };
				}));
				assert.deepEqual(notes[0], notes[1]);
				assert.equal(notes[0].justifyContent, "center");
				assert.notEqual(notes[0].color, typography[0].color, "notices are quieter than disclosure triggers");

				assert.equal((await page.goto(`${base}/chat/${pendingId}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
				const check = '[data-testid="teach-check-reveal"]';
				await page.waitForSelector(check);
				const read = selectors[1];
				await keyboardFocus(read);
				await toggle(read, "Space");
				assert.ok(await page.$(check), "keyboard-focused READ should not reveal a waiting check");
				const assertImeUnclaimed = async (selector, key) => {
					for (const [isComposing, keyCode] of [[true, 0], [false, 229]]) {
						const result = await page.$eval(selector, (node, { key, isComposing, keyCode }) => {
							const event = new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true });
							Object.defineProperty(event, "keyCode", { value: keyCode });
							node.dispatchEvent(event);
							return { focusPreserved: node === document.activeElement, prevented: event.defaultPrevented };
						}, { key, isComposing, keyCode });
						assert.deepEqual(result, { focusPreserved: true, prevented: false }, `${key} should not claim a composing key (${isComposing}, ${keyCode})`);
					}
				};
				const readInput = '[data-tool="read"] [aria-label="Tool input"]';
				await assertImeUnclaimed(read, "ArrowRight");
				await page.keyboard.press("ArrowRight");
				assert.equal(await page.$eval(readInput, node => node === document.activeElement && node.matches(":focus-visible")), true);
				await assertImeUnclaimed(readInput, "ArrowLeft");
				assert.ok(await page.$(check), "entering the payload should leave the waiting check alone");
				await page.keyboard.press("Enter");
				assert.ok(await page.$(check), "a focused payload must not reveal a waiting check");
				await page.keyboard.press("ArrowLeft");
				// The arrow keys brought focus back to the summary, so Enter presses it.
				await toggle(read, "Enter");
				await toggle(read, "Enter");
				assert.ok(await page.$(check), "Enter on a keyboard-focused summary should not reveal a waiting check");
				await page.click(read);
				assert.equal(await page.$eval(read, node => node.matches(":focus-visible")), false);
				assert.equal(await isOpen(read), false);
				await page.keyboard.press("Enter");
				await page.waitForSelector(check, { hidden: true });
				assert.equal(await isOpen(read), false, "Enter after a pointer click should reveal the check, not re-toggle READ");

				const worker = '[data-testid="plugin-worker-result"] > summary';
				await keyboardFocus(worker);
				await toggle(worker, "Space");
				assert.equal(await isOpen(worker), true);
				const choices = '[data-testid="question-dock"] button[role="radio"]';
				await page.click(choices);
				await page.waitForSelector(`${choices}[aria-checked="true"]`);
				for (const selector of ['[data-testid="plugin-worker-fallback"] summary', '[data-streamdown="mermaid-error"] summary', dismissedTrigger]) {
					await page.waitForSelector(selector, { visible: true });
					await keyboardFocus(selector);
					await toggle(selector, "Space");
					await toggle(selector, "Space");
					assert.ok(await page.$(`${choices}[aria-checked="true"]`), "the valid answer remains in the dock");
				}
				assert.equal(submits, 0, "focused disclosures must not submit the valid answer");
			} finally { await page.close(); }
		});
		await t.test("Recall and Explain Answer use the Why setting, style, and shortcut", async () => {
			const id = "chat_answer_disclosure";
			const at = new Date().toISOString();
			const result = (toolName, toolCallId, details) => ({
				id: `${toolCallId}-result`, role: "toolResult", toolName, toolCallId, isError: false, timestamp: 3,
				content: [{ type: "text", text: "My answer." }], details: { answers: [], dontKnow: false, answeredAt: at, ...details },
			});
			const messages = [user("before", "Try a few examples."), quiz,
				result("quiz", "q1", { kind: "quiz", questionText: quiz.content[0].arguments.question, explanation: "A quiz explanation." }),
				...["recall", "explain"].flatMap(tool => {
					const question = `What do you remember about ${tool}?`;
					const committed = `The committed **${tool} reference**.`;
					return [assistant(`${tool}-step`, [{ type: "toolCall", id: tool, name: tool, arguments: { question, correctAnswer: committed } }], "toolUse"),
						result(tool, tool, { kind: "explain", tool, questionText: question, committed, text: "My answer." })];
				}), reply("settled", 1)];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Answer disclosures", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			const fields = ':is([data-testid="tucked-explanation"], [data-testid="tucked-answer"])';
			const waitForOpen = open => page.waitForFunction((selector, wanted) => {
				const buttons = [...document.querySelectorAll(`${selector} > button`)];
				return buttons.length === 3 && buttons.every((button, i) => button.getAttribute("aria-expanded") === String(wanted[i]));
			}, { timeout: 5000 }, fields, open);
			const toggle = async () => {
				const mod = process.platform === "darwin" ? "Meta" : "Control";
				await page.keyboard.down(mod);
				try { await page.keyboard.press("y"); }
				finally { await page.keyboard.up(mod); }
			};
			try {
				await page.setViewport({ width: 1180, height: 900 });
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				await request(base, "/api/settings/appearance", "PUT", { expandByDefault: { why: false } });
				const [response] = await Promise.all([
					page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }),
					// The mount effect requests stats; the server already renders the buttons.
					page.waitForResponse(`${base}/api/chats/${id}?view=stats`),
				]);
				assert.equal(response?.status(), 200);
				await waitForOpen([false, false, false]);
				await page.$eval('[data-testid="tucked-answer"] > button', button => button.click());
				await waitForOpen([false, true, false]);
				await toggle();
				await waitForOpen([true, true, true]);
				const appearance = await page.$$eval(fields, rows => rows.map(row => {
					const button = row.querySelector("button");
					const panel = button.nextElementSibling;
					const triggerStyle = getComputedStyle(button), panelStyle = getComputedStyle(panel);
					return { label: button.textContent, strong: panel.querySelector("strong")?.textContent,
						style: [triggerStyle.fontFamily, triggerStyle.fontSize, triggerStyle.color, panelStyle.color,
							panelStyle.backgroundColor, panelStyle.borderRadius, panelStyle.paddingBlockStart, panelStyle.marginBlockStart] };
				}));
				assert.deepEqual(appearance.map(row => row.label), ["Hide why", "Hide answer", "Hide answer"]);
				assert.deepEqual(appearance.slice(1).map(row => row.strong), ["recall reference", "explain reference"]);
				assert.ok(appearance.every(row => JSON.stringify(row.style) === JSON.stringify(appearance[0].style)), "Answer and Why share the rendered style");
				await toggle();
				await waitForOpen([false, false, false]);
				await request(base, "/api/settings/appearance", "PUT", { expandByDefault: { why: true } });
				assert.equal((await page.reload({ waitUntil: "domcontentloaded" }))?.status(), 200);
				await waitForOpen([true, true, true]);
			} finally {
				await page.close();
				await request(base, "/api/settings/appearance", "PUT", {});
			}
		});
		await t.test("saved reading thoughts are learner entries before native and plugin question cards", async () => {
			const id = "chat_saved_reading_thoughts";
			const at = new Date().toISOString();
			const occurrence = { messageId: "plugin-check", contentIndex: 0, toolCallId: "plugin-call", toolName: "fixture_question" };
			const input = { question: "Why does order matter here?", payload: {}, type: "check", nodeId: "node" };
			const identity = { pluginId: "fixture", typeId: "check", questionId: "plugin-question", contractVersion: 1 };
			const posed = { ...identity, protocolVersion: 1, label: "Fixture check", variant: "teach", occurrence, input,
				questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: true, requiresAnswerRefinement: false };
			const messages = [user("before", "Try two examples."), reply("native-lesson", 1), quiz, {
				id: "native-result", role: "toolResult", toolName: "quiz", toolCallId: "q1", isError: false, timestamp: 3, content: [{ type: "text", text: "Yes" }],
				details: { kind: "quiz", questionText: quiz.content[0].arguments.question, text: "Yes", answers: [], dontKnow: false,
					readingThinking: "Native reading thought", thinking: "Native answer thought", answeredAt: at },
			}, reply("plugin-lesson", 1), {
				...assistant(occurrence.messageId, [{ type: "toolCall", id: occurrence.toolCallId, name: occurrence.toolName, arguments: input }], "toolUse"),
				lhQuestions: { 0: posed },
			}, {
				id: "plugin-result", role: "toolResult", toolName: occurrence.toolName, toolCallId: occurrence.toolCallId, isError: false, timestamp: 4,
				content: [{ type: "text", text: "A plugin answer" }], lhQuestionOccurrence: occurrence,
				details: { ...identity, kind: "plugin-question", answer: "A plugin answer", readingThinking: "Plugin reading thought", thinking: "Plugin answer thought", answeredAt: at },
			}];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Saved reading thoughts", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				for (const [proseFontSize, theme, width] of [[12, "default", 640], [16, "default", 1360], [20, "ivory", 640]]) {
					await request(base, "/api/settings/appearance", "PUT", { proseFontSize, theme, expandByDefault: { userThinking: true } });
					await page.setViewport({ width, height: 1100 });
					assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
					await page.waitForFunction(font => getComputedStyle(document.documentElement).getPropertyValue("--lh-prose-size").trim() === font, { timeout: 5000 }, `${proseFontSize}px`);
					const rows = await page.evaluate(async () => {
						await document.fonts.ready;
						return Promise.all(Array.from(document.querySelectorAll('[data-testid="reading-thinking-block"]'), async reading => {
							const entry = reading.closest(".lh-transcript-action-entry");
							const divider = entry?.previousElementSibling;
							const spacer = entry?.nextElementSibling;
							const card = spacer?.nextElementSibling?.querySelector('[data-testid="answered-card"], [data-testid="plugin-question-answered"]');
							if (!divider || !card) return null;
							await Promise.allSettled([reading, card].flatMap(node => node.getAnimations().map(anim => anim.finished)));
							return { card: card.dataset.testid, reading: reading.textContent, inCard: card.querySelector('[data-testid="your-thinking"]')?.textContent,
								seam: spacer.className, divider: divider.getAttribute("data-testid"), dividerHeight: divider.getBoundingClientRect().height,
								gap: card.getBoundingClientRect().top - reading.getBoundingClientRect().bottom };
						}));
					});
					assert.equal(rows.length, 2);
					for (const [i, [card, kind]] of [["answered-card", "Native"], ["plugin-question-answered", "Plugin"]].entries()) {
						const row = rows[i];
						assert.ok(row, `${kind} reading and card have separate transcript entries`);
						assert.equal(row.card, card);
						assert.equal(row.seam, "lh-transcript-space lh-transcript-space-change");
						assert.equal(row.divider, "transcript-prose-rule", "the prose rule precedes the reading entry, not its check card");
						assert.match(row.reading, new RegExp(`${kind} reading thought`));
						assert.match(row.inCard, new RegExp(`${kind} answer thought`));
						const expected = proseFontSize * 1.5;
						assert.ok(Math.abs(row.gap - expected) <= 0.1, `${kind}: ${row.gap} vs ${expected}`);
						assert.ok(Math.abs(row.dividerHeight - 3 * expected) <= 0.1, `${kind}: ${row.dividerHeight} vs ${3 * expected}`);
					}
				}
			} finally { await page.close(); }
		});
		for (const forceMathFallback of [false, true]) await t.test(forceMathFallback
			? "inline math stays aligned and reachable without baseline-source"
			: "narrow transcript wraps long words and scrolls wide math, code, and tables locally", async child => {
			const id = "chat_narrow_wrapping";
			const word = "sampletoken".repeat(32);
			const tableWords = ["thermodynamics", "electrochemistry", "crystallographic", "bioluminescence"];
			const table = `| First | Second | Third | Fourth |\n|---|---|---|---|\n| ${tableWords.join(" | ")} |`;
			const label = String.raw`\text{${"a long synthetic diagram label ".repeat(4).trim()}}`;
			const brace = String.raw`\overbrace{${label}}^{t}`;
			const findFormula = String.raw`a = \overbrace{\text{findstart ${"sample diagram label ".repeat(6)} findending}}^{n} + b`;
			const text = [`A sample token:\n\n${word}`, `A small formula ($x+y$), stays with the text.`, `A plain formula $x$ stays with the text.`, `A bare formula $x = ${label} + y$ follows.`,
				`A formula with punctuation ($w = ${brace} + z$), follows.`, `> [!NOTE]\n> A callout with $r = ${brace} + s$ as an example.`, `$$\nw = ${brace} + z\n$$`,
				`Find either end of this formula (**$${findFormula}$**), using Session Find.`,
				`\`\`\`js\n  const sample = "${word}";\n\`\`\``, table, prose(12)].join("\n\n");
			const at = new Date().toISOString();
			const option = `The example $u = ${label} + v$ is long.`;
			const messages = [user("before", word), assistant("lesson", [{ type: "text", text }]), quiz, {
				id: "answered", role: "toolResult", toolName: "quiz", toolCallId: "q1", isError: false, timestamp: 3, content: [{ type: "text", text: "Yes" }],
				details: { kind: "quiz", questionText: quiz.content[0].arguments.question, options: [{ index: 1, label: option }], answers: [1], dontKnow: false, correct: true, answeredAt: at },
			}];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic narrow content", createdAt: at, updatedAt: at, messages }));
			const page = await browser.newPage();
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				await request(base, "/api/settings/appearance", "PUT", {});
				await page.setViewport({ width: 640, height: 1100 });
				assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
				await page.waitForFunction(() => document.querySelector('aside.sidebar-motion[aria-hidden="false"]')?.getBoundingClientRect().width >= 288, { timeout: 5000 });
				if (forceMathFallback) {
					// Run the shipped fallback in the Chrome harness, not a second copy of
					// the CSS. This simulates the missing feature, not Safari's engine.
					const fallbackCss = await page.evaluate(() => {
						const fallback = [...document.styleSheets]
							.filter(sheet => !sheet.href || new URL(sheet.href).origin === location.origin)
							.flatMap(sheet => [...sheet.cssRules])
							.find(rule => rule instanceof CSSSupportsRule && rule.conditionText.replace(/\s/g, '') === 'not(baseline-source:first)');
						if (!fallback) throw new Error('Missing inline math baseline fallback in the app stylesheet');
						const style = document.createElement('style');
						style.textContent = '.lh-transcript-column * { baseline-source: auto !important; }';
						document.head.append(style);
						return [...fallback.cssRules].map(rule => rule.cssText).join('\n');
					});
					await assertAppFonts(page, child);
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					const geometry = () => page.$eval(columnSelector, column => {
						const prose = prefix => [...column.querySelectorAll('p')].find(p => p.textContent.startsWith(prefix));
						const marker = () => {
							const span = document.createElement('span');
							span.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
							return span;
						};
						const compare = (insertFirst, insertSecond) => {
							const first = marker(), second = marker();
							insertFirst(first);
							insertSecond(second);
							const dy = second.getBoundingClientRect().top - first.getBoundingClientRect().top;
							first.remove();
							second.remove();
							return dy;
						};
						const bare = prose('A plain formula').querySelector('.katex');
						const group = prose('A small formula').querySelector('.lh-nobreak');
						const short = group.querySelector('.katex');
						const wide = prose('A formula with punctuation').querySelector('.katex');
						const bases = wide.querySelectorAll('.katex-html > .katex-base');
						const markFirst = mark => bases[0].prepend(mark);
						const markLast = mark => bases[bases.length - 1].append(mark);
						return {
							bare: compare(mark => bare.before(mark), mark => bare.querySelector('.katex-base').prepend(mark)),
							group: compare(mark => group.before(mark), mark => short.before(mark)),
							wrap: compare(markFirst, markLast),
							closing: compare(markLast, mark => wide.parentNode.append(mark)),
						};
					});
					const before = await geometry();
					assert.ok(before.bare < -1 && before.group < -1, `without the fallback both formulas sit too high: ${JSON.stringify(before)}`);
					await page.addStyleTag({ content: fallbackCss });
					const lines = await geometry();
					assert.ok(Math.abs(lines.bare) <= 1, `bare inline formula shares the prose baseline: ${lines.bare}px`);
					assert.ok(Math.abs(lines.group) <= 1, `punctuated inline formula shares the prose baseline: ${lines.group}px`);
					assert.ok(lines.wrap > 1, 'overwide multi-piece math still wraps before scrolling');
					assert.ok(Math.abs(lines.closing) <= 1, `closing punctuation stays on the last line: ${lines.closing}px`);
				}
				const sizes = await page.$eval(columnSelector, async (column, word) => {
					await document.fonts.ready;
					const scroller = column.parentElement.parentElement;
					const learner = column.querySelector('[data-learner-passage] .lh-prose');
					const tutor = [...column.querySelectorAll('[data-source-message-id="lesson"] p')].find(p => p.textContent === word);
					const fits = text => {
						const bounds = text.getBoundingClientRect();
						const content = document.createRange();
						content.selectNodeContents(text);
						const lines = [...content.getClientRects()];
						return lines.length > 1 && lines.every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
					};
					const local = target => {
						for (let p = target; p && p !== column; p = p.parentElement) {
							if (p.scrollWidth <= p.clientWidth || !/^(auto|scroll)$/.test(getComputedStyle(p).overflowX)) continue;
							p.scrollLeft = p.scrollWidth;
							const moved = p.scrollLeft > 0;
							p.scrollLeft = 0;
							return moved;
						}
						return false;
					};
					const p = start => [...column.querySelectorAll('p')].find(node => node.textContent.startsWith(start));
					const table = column.querySelector('[data-streamdown="table"]');
					const tableWordLines = [...table.querySelectorAll('td')].map(cell => {
						const range = document.createRange();
						range.selectNodeContents(cell);
						return range.getClientRects().length;
					});
					return { learnerWraps: fits(learner), tutorWraps: fits(tutor), codeScrolls: local(column.querySelector('[data-streamdown="code-block"] code')),
						tableScrolls: local(table), tableWordLines, shortMathScrolls: local(p('A small formula').querySelector('.katex')),
						bareMathScrolls: local(p('A bare formula').querySelector('.katex')), wrappedMathScrolls: local(p('A formula with punctuation').querySelector('.katex')),
						displayMathScrolls: local(column.querySelector('.katex-display .katex')), calloutMathScrolls: local(column.querySelector('[data-testid="md-callout"] .katex')),
						optionMathScrolls: local(column.querySelector('[data-answered-option-label] .katex')),
						excess: [document.documentElement, scroller.closest('[role="log"]'), scroller].map(el => el.scrollWidth - el.clientWidth) };
				}, word);
				assert.deepEqual(sizes, { learnerWraps: true, tutorWraps: true, codeScrolls: true, tableScrolls: true, tableWordLines: [1, 1, 1, 1], shortMathScrolls: false, bareMathScrolls: true,
					wrappedMathScrolls: true, displayMathScrolls: true, calloutMathScrolls: true, optionMathScrolls: true, excess: [0, 0, 0] });

				await page.evaluate(() => window.dispatchEvent(new Event('lh:kbd-find')));
				const findSelector = '[aria-label="Find in session"]';
				await page.waitForSelector(findSelector, { visible: true });
				const typeFindQuery = async query => {
					// Replace via normal input events; Locator.fill can clear a controlled field silently.
					await page.$eval(findSelector, input => {
						input.focus({ preventScroll: true });
						input.select();
					});
					await page.keyboard.type(query);
					assert.equal(await page.$eval(findSelector, input => input.value), query, "Find input contains the exact query");
				};
				for (const phrase of ['formula x stays', 'formula (x+y), stays']) {
					await typeFindQuery(phrase);
					await page.waitForFunction(query => {
						const range = [...(CSS.highlights.get('lh-session-find-active') ?? [])][0];
						return document.querySelector('[aria-label="Find in session"]')?.value === query &&
							range?.startContainer.textContent?.slice(range.startOffset) === 'formula ' &&
							range.endContainer.textContent?.slice(0, range.endOffset) === ' stays' &&
							range.startContainer.parentElement?.textContent?.startsWith(query.includes('(') ? 'A small formula ' : 'A plain formula ');
					}, { timeout: 5000 }, phrase);
				}
				const ensureVisible = async word => {
					await typeFindQuery(word);
					try {
						await page.waitForFunction(query => [...(CSS.highlights.get('lh-session-find-active') ?? [])][0]?.toString() === query, { timeout: 5000 }, word);
					} catch (error) {
						const state = await page.evaluate(query => {
							const input = document.querySelector('[aria-label="Find in session"]');
							return { value: input?.value, focused: input === document.activeElement,
								count: document.querySelector('[data-testid="session-find-count"]')?.textContent,
								active: [...(CSS.highlights.get('lh-session-find-active') ?? [])][0]?.toString(),
								inLesson: [...document.querySelectorAll('[data-source-message-id="lesson"]')].some(node => node.textContent.includes(query)) };
						}, word).catch(() => null);
						child.diagnostic(`Find ${word} at timeout: ${JSON.stringify(state)}`);
						throw error;
					}
					const result = await page.$eval(columnSelector, column => {
						const range = [...CSS.highlights.get('lh-session-find-active')][0];
						const local = range.startContainer.parentElement.closest('.lh-nobreak');
						const box = local.getBoundingClientRect();
						const rect = range.getBoundingClientRect();
						return { localX: local.scrollLeft, transcriptX: column.parentElement.parentElement.scrollLeft,
							visible: rect.left >= box.left - 1 && rect.right <= box.right + 1 };
					});
					assert.equal(result.transcriptX, 0, "Find never moves the transcript sideways");
					assert.ok(result.visible, `the active ${word} highlight is inside the formula's scrollport`);
					return result.localX;
				};
				const far = await ensureVisible('findending');
				assert.ok(far > 0);
				assert.ok(await ensureVisible('findstart') < far, "a hit on the other end scrolls the formula back");

				// Citation also passes a Range to session navigation, but doesn't
				// opt into changing the learner's reading position within math.
				await page.evaluate(() => {
					const range = [...CSS.highlights.get('lh-session-find-active')][0];
					document.querySelector('[aria-label="Close Find"]').click();
					window.getSelection().removeAllRanges();
					window.getSelection().addRange(range);
				});
				await page.locator('[data-testid="selection-toolbar"] button[aria-label="Cite selection in your input"]').setTimeout(5000).click();
				const comment = '[data-testid="citation-comment-popover"] [aria-label="Comment on selected text"]';
				await page.waitForSelector(comment, { visible: true });
				await page.focus(comment);
				await page.keyboard.press('Enter');
				const citation = '[data-testid="citation-chip"] button[aria-label^="View cited tutor text:"]';
				await page.waitForSelector(citation, { visible: true });
				const position = (prepare = false) => page.$eval(columnSelector, (column, prepare) => {
					const scroller = column.parentElement.parentElement;
					const math = [...column.querySelectorAll('.lh-nobreak')].find(node => node.textContent.includes('findstart'));
					if (prepare) { math.scrollLeft = math.scrollWidth; scroller.scrollTop = scroller.scrollHeight; }
					return { formulaX: math.scrollLeft, transcriptX: scroller.scrollLeft, transcriptY: scroller.scrollTop };
				}, prepare);
				const citationBefore = await position(true);
				assert.ok(citationBefore.formulaX > far);
				await page.click(citation);
				await page.waitForFunction(() => CSS.highlights.get('lh-citation')?.size > 0, { timeout: 5000 });
				const citationAfter = await position();
				assert.equal(citationAfter.formulaX, citationBefore.formulaX, 'Go to source preserves the formula scroll position');
				assert.equal(citationAfter.transcriptX, 0);
				assert.ok(citationAfter.transcriptY < citationBefore.transcriptY, `Go to source still jumps vertically (${citationBefore.transcriptY} → ${citationAfter.transcriptY})`);
			} finally { await page.close(); }
		});
		await t.test("transcript surfaces keep their own space, scroll, and readable quiet ink", async child => {
			const id = "chat_transcript_surfaces";
			const smallInput = { path: "diagram.md" };
			const longInput = { pattern: Array.from({ length: 16 }, (_, i) => `paragraph-${i}`), path: "notes/" + "long-token".repeat(16) };
			const longOutput = Array.from({ length: 55 }, (_, i) => `notes/diagram-${i}.md: A labeled edge joins two nodes.`).join("\n");
			const run = (toolName, args, details, error) => [assistant(`${toolName}_step`, [{ type: "toolCall", id: `${toolName}_call`, name: toolName, arguments: args }], "toolUse"), {
				id: `${toolName}_result`, role: "toolResult", toolName, toolCallId: `${toolName}_call`,
				content: [{ type: "text", text: error ?? "Synthetic result" }], details, isError: !!error, timestamp: 3,
			}];
			const answer = { id: "quiz_answer", role: "toolResult", toolName: "quiz", toolCallId: "q1", content: [{ type: "text", text: "Yes" }], isError: false, timestamp: 3,
				details: { kind: "quiz", questionText: quiz.content[0].arguments.question, text: "Yes", answers: [], dontKnow: false, correct: true,
					readingThinking: "A path is a sequence of nodes, not just a set.", answeredAt: "fixture" } };
			const messages = [user("before", "How does a path differ from a set?"),
				assistant("thought", [{ type: "thinking", thinking: "Start from the learner’s distinction between membership and order." }]),
				...run("read", smallInput, { text: "A route lists nodes in order." }),
				...run("grep", longInput, { text: longOutput }), ...run("ls", { path: "notes/" }, null, "The example folder was unavailable."),
				...run("find", { pattern: "paths" }, null, "Operation aborted"),
				assistant("lesson", [{ type: "text", text: "Order matters in a route: A → B → C is not C → B → A.\n\n```text\nA → B → C\n```" }]), quiz, answer,
				assistant("feedback", [{ type: "text", text: "Exactly: changing the order changes the route.\n\n" +
					Array.from({ length: 10 }, (_, i) => `Route ${i + 1} starts at node A and ends at node C.`).join("\n\n") }])];
			await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "A path through a graph", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
			const page = await browser.newPage();
			const lesson = '[data-source-message-id="lesson"]';
			const thinking = '[data-slot="collapsible-content"] p';
			const note = '[data-testid="tool-retry"]';
			const read = '[data-tool="read"]';
			const grep = '[data-tool="grep"]';
			const error = '[data-tool="find"]';
			const region = (tool, kind) => `${tool} [role="region"][aria-label="Tool ${kind}"]`;
			const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 0.5, `${label}: ${a} vs ${b}`);
			const thumb = selector => `${selector} + [data-testid="overlay-scroll-thumb"]`;
			const thumbOpacity = async (selector, opacity) => {
				try {
					await page.waitForFunction((selector, opacity) => {
						const node = document.querySelector(selector);
						return node && Number(getComputedStyle(node).opacity) === opacity;
					}, { timeout: 5000 }, thumb(selector), opacity);
				} catch (error) {
					const state = await page.$eval(selector, node => ({
						x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y,
						hover: [...document.querySelectorAll(":hover")].map(el => el.tagName + ":" + (el.getAttribute("data-tool") ?? el.className)),
						thumb: node.nextElementSibling?.outerHTML, opacity: node.nextElementSibling && getComputedStyle(node.nextElementSibling).opacity,
					}));
					throw new Error(`${selector} did not reach thumb opacity ${opacity}: ${JSON.stringify(state)}`, { cause: error });
				}
			};
			const scrollPosition = selector => page.$eval(selector, node => node.scrollTop);
			const waitForScroll = (selector, start) => page.waitForFunction((selector, start) => document.querySelector(selector).scrollTop > start, { timeout: 5000 }, selector, start);
			try {
				await page.setRequestInterception(true);
				page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
				// Use a cap different from the dock's own 46rem limit so this
				// catches both a hard-coded transcript cap and a dock tied to it.
				for (const [theme, width, cap] of [["default", 1360, null], ["default", 640, null], ["ivory", 1360, 46], ["ivory", 640, 46], ["ivory", 1480, 58]]) {
					await request(base, "/api/settings/appearance", "PUT", { theme, ...(cap ? { transcriptMaxWidth: cap } : {}), expandByDefault: { agentThinking: true, userThinking: true } });
					await page.setViewport({ width, height: 1200 });
					assert.equal((await page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded" }))?.status(), 200);
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					await page.waitForSelector(thinking, { visible: true });
					// This fixture uses the browser's default open sidebar. Its
					// server-rendered closed shell is not the settled layout.
					await page.waitForFunction(() => {
						const sidebar = document.querySelector('aside.sidebar-motion[aria-hidden="false"]');
						return sidebar?.getBoundingClientRect().width >= 288;
					}, { timeout: 5000 });
					// The previous test exercises real pointer and keyboard activation.
					// Open these disclosures directly for layout and payload checks.
					await page.evaluate(async selectors => {
						for (const selector of selectors) document.querySelector(selector).open = true;
						const reading = document.querySelector('[data-testid="reading-thinking-block"]');
						const card = document.querySelector('[data-testid="answered-card"]');
						await Promise.allSettled([reading, card].flatMap(node => node.getAnimations().map(animation => animation.finished)));
					}, [read, grep, error]);
					assert.equal(await page.$eval(region(read, "input"), node => node.textContent), JSON.stringify(smallInput, null, 2));
					assert.equal(await page.$eval(region(read, "output"), node => node.textContent), "A route lists nodes in order.");
					assert.equal(await page.$eval(region(grep, "input"), node => node.textContent), JSON.stringify(longInput, null, 2));
					assert.equal(await page.$eval(region(grep, "output"), node => node.textContent), longOutput);
					assert.match(await page.$eval(error, node => node.innerText), /\nError\nOperation aborted/i);
					const sizes = await page.evaluate(({ read, small, input, output }) => {
						const panel = selector => {
							const node = document.querySelector(selector);
							return { width: node.parentElement.getBoundingClientRect().width, height: node.parentElement.getBoundingClientRect().height,
								viewport: node.clientHeight, scroll: node.scrollHeight, horizontalScroll: node.scrollWidth - node.clientWidth,
								gutter: node.offsetWidth - node.clientWidth };
						};
						const naturalWidth = selector => {
							const node = document.querySelector(selector).parentElement;
							const clone = node.cloneNode(true);
							Object.assign(clone.style, { position: "absolute", visibility: "hidden", width: "max-content" });
							node.after(clone);
							const width = clone.getBoundingClientRect().width;
							clone.remove();
							return width;
						};
						return { row: document.querySelector(read).getBoundingClientRect().width, small: small.map(panel), natural: small.map(naturalWidth),
							input: panel(input), output: panel(output) };
					}, { read, small: [region(read, "input"), region(read, "output")], input: region(grep, "input"), output: region(grep, "output") });
					near(sizes.small[0].width, sizes.small[1].width, "short payload boxes match");
					assert.ok(sizes.natural[0] < sizes.natural[1] && sizes.natural[1] < sizes.row, JSON.stringify(sizes));
					near(sizes.small[1].width, sizes.natural[1], "short wells fit the wider payload, not the whole row");
					near(sizes.input.width, sizes.output.width, "long payload boxes match");
					near(sizes.input.width, sizes.row, "long payload boxes stop at the row's cap");
					for (const [size, cap] of [[sizes.input, 128], [sizes.output, 256]]) {
						assert.ok(size.height <= cap && size.scroll > size.viewport && size.horizontalScroll === 0 && size.gutter === 0, JSON.stringify(size));
					}
					const input = region(grep, "input"), output = region(grep, "output");
					if (width !== 1480) {
						const transcriptTop = () => page.$eval(columnSelector, column => column.parentElement.parentElement.scrollTop);
						// Opening the traces grows the transcript while it is pinned at the bottom.
						// Read back from the top as a user would, without fighting that pin.
						await page.waitForFunction(selector => {
							const scroll = document.querySelector(selector).parentElement.parentElement;
							return scroll.scrollTop > 100 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;
						}, { timeout: 5000 }, columnSelector);
						const margin = await wheelTranscriptPadding(page, -50000, `${theme}/${width}`);
						try {
							await page.waitForFunction(selector => document.querySelector(selector).parentElement.parentElement.scrollTop === 0 && !!document.querySelector('[aria-label="Scroll to bottom"]'), { timeout: 5000 }, columnSelector);
						} catch (error) {
							const state = await page.evaluate(({ selector, x, y }) => {
								const scroll = document.querySelector(selector).parentElement.parentElement;
								return { top: scroll.scrollTop, total: scroll.scrollHeight, height: scroll.clientHeight, hit: document.elementFromPoint(x, y)?.outerHTML.split(">")[0] };
							}, { selector: columnSelector, ...margin });
							throw new Error(`${theme}/${width} did not wheel to top: ${JSON.stringify(state)}`, { cause: error });
						}
						await thumbOpacity(input, 0);
						await thumbOpacity(output, 0);
						for (const [panel, other] of [[input, output], [output, input]]) {
							const hit = await page.$eval(panel, node => {
								const { left, top, width, height } = node.getBoundingClientRect();
								const x = left + width / 2, y = top + height / 2;
								return { x, y, blockedBy: node.contains(document.elementFromPoint(x, y)) ? null : document.elementFromPoint(x, y)?.outerHTML.slice(0, 200) ?? "outside viewport" };
							});
							assert.equal(hit.blockedBy, null, `${theme}/${width} ${panel} hit: ${JSON.stringify(hit)}`);
							await page.mouse.move(hit.x, hit.y);
							await thumbOpacity(panel, 1);
							const [top, start, otherStart] = await Promise.all([transcriptTop(), scrollPosition(panel), scrollPosition(other)]);
							await page.mouse.wheel({ deltaY: 72 });
							await waitForScroll(panel, start);
							assert.equal(await scrollPosition(other), otherStart, "wheel scroll stays in its own well");
							assert.equal(await transcriptTop(), top, "wheel scroll stays out of the transcript");
						}
						await page.mouse.move(2, 2);
						await thumbOpacity(input, 0);
						await thumbOpacity(output, 0);
						await page.keyboard.press("Tab"); // Set keyboard modality before focusing the summary.
						const summary = `${grep} > summary`;
						await page.$eval(summary, node => node.focus({ preventScroll: true }));
						for (const [panel, other] of [[input, output], [output, input]]) {
							await page.keyboard.press("ArrowRight");
							assert.equal(await page.$eval(panel, node => node === document.activeElement && node.matches(":focus-visible")), true);
							await thumbOpacity(panel, 1);
							const [top, start, otherStart] = await Promise.all([transcriptTop(), scrollPosition(panel), scrollPosition(other)]);
							await page.keyboard.press("ArrowDown");
							await waitForScroll(panel, start);
							assert.equal(await scrollPosition(other), otherStart, "keyboard scroll stays in its own well");
							assert.equal(await transcriptTop(), top, "keyboard scroll stays out of the transcript");
						}
						await page.keyboard.press("ArrowLeft");
						assert.equal(await page.$eval(input, node => node === document.activeElement), true);
						await page.keyboard.press("ArrowLeft");
						assert.equal(await page.$eval(summary, node => node === document.activeElement), true);
						await page.$eval(summary, node => node.blur());
					}
					const geometry = await page.evaluate(({ columnSelector, lesson }) => {
						const column = document.querySelector(columnSelector);
						const scroller = column.parentElement.parentElement;
						const box = scroller.getBoundingClientRect(), prose = document.querySelector(lesson).getBoundingClientRect();
						const reading = document.querySelector('[data-testid="reading-thinking-block"]').getBoundingClientRect();
						const card = document.querySelector('[data-testid="answered-card"]').getBoundingClientRect();
						const viewport = document.querySelector('[data-dock-viewport]');
						const dock = viewport.parentElement.getBoundingClientRect();
						const dockBlock = viewport.parentElement.parentElement.getBoundingClientRect();
						const shell = viewport.querySelector('[data-attachment-composer]').getBoundingClientRect();
						const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
						return { left: prose.left - box.left, right: box.right - prose.right, prose: prose.width, rootSize, paneWidth: box.width,
							column: column.getBoundingClientRect().width, available: column.parentElement.getBoundingClientRect().width,
							dock: dock.width, dockAvailable: dockBlock.width, dockLeft: shell.left - dock.left, dockRight: dock.right - shell.right,
							shellLeft: shell.left - box.left, shellRight: box.right - shell.right,
							gap: card.top - reading.bottom, gutters: scroller.offsetWidth - scroller.clientWidth, gutterRule: getComputedStyle(scroller).scrollbarGutter };
					}, { columnSelector, lesson });
					near(geometry.gap, 24, "at default settings saved reading thoughts use a one-line gap before their quiz card");
					near(geometry.left, geometry.right, "visible prose is centered including the native gutter");
					const narrow = geometry.paneWidth <= 46 * geometry.rootSize;
					const rail = narrow ? 28 : 36;
					const capBox = cap ? (cap - 2) * geometry.rootSize + 2 * rail : Infinity;
					near(geometry.column, Math.min(geometry.available, capBox), cap ? "capped box includes its padding up to available width" : "unset cap leaves the box full width");
					near(geometry.prose, geometry.column - 2 * rail, "usable prose width excludes the two side pads");
					if (geometry.available <= capBox) near(geometry.left, rail + geometry.gutters / 2, "full-width prose includes symmetric native and action space");
					near(geometry.dock, Math.min(geometry.dockAvailable, 46 * geometry.rootSize), "composer dock has its own 46rem limit even when the transcript width changes");
					near(geometry.dockLeft, narrow ? rail : 16, "composer shell uses the current layout's inset");
					near(geometry.dockRight, geometry.dockLeft, "the dock shell has symmetrical padding");
					near(geometry.shellLeft, geometry.shellRight, "composer is centered in the chat pane, including native gutters");
					if (narrow) {
						near(geometry.shellLeft, geometry.left, "composer and transcript left edges match");
						near(geometry.shellRight, geometry.right, "composer and transcript right edges match");
					}
					assert.equal(geometry.gutterRule, "stable both-edges");

					const ink = await page.evaluate(({ thinking, note, input, read }) => {
						const sample = document.createElement("canvas");
						sample.width = sample.height = 1;
						const ctx = sample.getContext("2d", { willReadFrequently: true });
						const luminance = color => {
							ctx.clearRect(0, 0, 1, 1);
							ctx.fillStyle = color;
							ctx.fillRect(0, 0, 1, 1);
							const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map(c => {
								const v = c / 255;
								return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
							});
							return 0.2126 * r + 0.7152 * g + 0.0722 * b;
						};
						const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
						const style = selector => getComputedStyle(document.querySelector(selector));
						const pageBg = luminance(getComputedStyle(document.documentElement).getPropertyValue("--background"));
						const payloadBg = getComputedStyle(document.querySelector(input).parentElement).backgroundColor;
						const quiet = style(thinking).color;
						return { quiet, notes: style(note).color, payload: style(input).color, onPage: contrast(luminance(quiet), pageBg),
							onWell: contrast(luminance(quiet), luminance(payloadBg)), heading: contrast(luminance(style(`${read} > summary`).color), pageBg),
							wellMatchesCode: payloadBg === style('[data-streamdown="code-block"]').backgroundColor };
					}, { thinking, note, input, read });
					assert.equal(ink.quiet, ink.notes);
					assert.equal(ink.quiet, ink.payload);
					assert.ok(ink.onPage >= 4.5 && ink.onWell >= 4.5 && ink.heading > ink.onPage && ink.wellMatchesCode, JSON.stringify(ink));
					child.diagnostic(`${theme} ${width}px (${cap ? `${cap}rem` : "Full"}): quiet ink ${ink.onPage.toFixed(2)}:1 on page, ${ink.onWell.toFixed(2)}:1 on code well; disclosure ${ink.heading.toFixed(2)}:1; ${geometry.column}px box/${geometry.prose}px prose/${geometry.dock}px dock; native gutters ${geometry.gutters}px total; matched wells ${sizes.small[0].width.toFixed(1)}px / ${sizes.input.width.toFixed(1)}px`);
					if (process.env.LH_TRANSCRIPT_SURFACE_SHOTS) {
						await page.$eval(columnSelector, column => { column.parentElement.parentElement.scrollTop = 0; });
						await page.$eval(input, node => { node.scrollTop = 0; });
						await page.$eval(output, node => { node.scrollTop = 0; });
						const shot = `${theme}-${width}${cap ? `-${cap}rem` : ""}`;
						await page.screenshot({ path: path.join(process.env.LH_TRANSCRIPT_SURFACE_SHOTS, `${shot}.png`) });
						await page.$eval('[data-testid="answered-card"]', node => node.scrollIntoView({ block: "center", behavior: "instant" }));
						await page.screenshot({ path: path.join(process.env.LH_TRANSCRIPT_SURFACE_SHOTS, `${shot}-answered.png`) });
					}
				}
			} finally { await page.close(); }
		});
	} finally {
		try { await browser?.close(); }
		finally {
			provider.closeAllConnections();
			await new Promise(resolve => provider.close(resolve));
			if (server?.pid) await stopOwnedSmokeServer(server);
			await rm(home, { recursive: true, force: true });
		}
	}
});

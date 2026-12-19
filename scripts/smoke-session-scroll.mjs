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

const loopback = "127.0.0.1";
const model = "scroll-fixture";
const firstToken = "Scripted continuation from the scroll fixture.";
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

function loopbackProvider(waitForFinish) {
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
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: "chatcmpl-scroll", object: "chat.completion.chunk", created: 1, model,
				choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			const finish = waitForFinish();
			res.write(event({ role: "assistant" }));
			await delay(900); // Leave time to distinguish the submit from streamed growth.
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

async function startTrace(page) {
	return page.evaluate(({ columnSelector, spacerSelector }) => {
		const column = document.querySelector(columnSelector);
		const content = column.parentElement;
		const scroll = content.parentElement;
		const spacer = content.querySelector(spacerSelector);
		const snapshots = [];
		let frame;
		const record = () => {
			const sample = { top: scroll.scrollTop, total: scroll.scrollHeight, viewport: scroll.clientHeight, reserve: spacer.offsetHeight };
			if (JSON.stringify(sample) !== JSON.stringify(snapshots.at(-1))) snapshots.push(sample);
		};
		const observer = new ResizeObserver(record);
		observer.observe(content);
		observer.observe(spacer);
		scroll.addEventListener("scroll", record);
		const tick = () => { record(); frame = requestAnimationFrame(tick); };
		tick();
		window.stopScrollSmokeTrace = () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			scroll.removeEventListener("scroll", record);
			return snapshots;
		};
		return snapshots[0];
	}, { columnSelector, spacerSelector });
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
	let replyDone;
	const provider = loopbackProvider(() => replyDone.promise);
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
				replyDone = Promise.withResolvers();
				const history = [user("u1", "Earlier synthetic question."), reply("a1", answer ? 12 : 2), user("u2", "Another synthetic question."), reply("a2", answer ? 14 : 3)];
				// With the tall draft this still overflows the viewport even when
				// the transcript has no extra padding; after submit it fits again.
				const messages = [...(short ? [] : history), user("u3", "Synthetic start of the last turn."), reply("a3", short ? 2 : answer ? 4 : 36), ...(answer ? [quiz] : [])];
				await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ id, title: "Synthetic Scroll Smoke", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
				const page = await browser.newPage();
				const navigations = [];
				page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
				const browserErrors = [];
				page.on("pageerror", error => browserErrors.push(String(error)));
				page.on("console", msg => { if (["warning", "error"].includes(msg.type())) browserErrors.push(msg.text()); });
				try {
					page.setDefaultTimeout(15_000);
					await page.setViewport({ width: 1180, height: short ? 920 : 880 });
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
						for (let i = 0; i < 14; i++) {
							if (i) {
								await page.keyboard.down("Shift");
								await page.keyboard.press("Enter");
								await page.keyboard.up("Shift");
							}
							await page.keyboard.type(`Example draft line ${i + 1}`);
						}
						await page.waitForFunction((spacer, prior) => document.querySelector(spacer).offsetHeight > prior + 100, {}, spacerSelector, reserveBefore);
						await page.$eval(selector, el => {
							const selection = getSelection(), range = document.createRange();
							range.selectNodeContents(el);
							selection.removeAllRanges(); selection.addRange(range);
						});
						await page.keyboard.press("Backspace");
					}
					await page.keyboard.type("Synthetic input.");
					assert.equal(await page.$eval(selector, el => el.textContent.trim()), "Synthetic input.");
					await bottom(page);
					const before = await startTrace(page);
					assert.ok(before.top > (short ? 0 : 200) && before.total - before.viewport - before.top <= 2, JSON.stringify(before));
					await page.keyboard.press("Enter");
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
						assert.ok(settled.at(-1).total < reading.total, "Space below the reading viewport was not released");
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
					replyDone.resolve();
					await page.close();
				}
			});
		}
		await t.test("transcript spacing preserves tool runs, matches divider heights, and floats the side action", async () => {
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
						side: { inset: side.left - prelude.right, center: (side.top + side.bottom - prelude.top - prelude.bottom) / 2, width: side.width, railHeight: rail.getBoundingClientRect().height, passageHeight: prelude.height },
					};
				});
				const verify = geometry => {
					const near = (a, b) => assert.ok(Math.abs(a - b) <= 0.5, JSON.stringify(geometry));
					assert.equal(geometry.rules, 1, "only the prose-to-learner transition uses a plain rule");
					const [toTools, ...withinTools] = geometry.gaps.slice(0, 4);
					near(toTools, geometry.lineHeight);
					withinTools.forEach(gap => near(gap, 12));
					near(geometry.gaps[4], geometry.lineHeight); // tools → prose has only air
					near(geometry.gaps[5], 12); // adjoining prose reads as one passage
					geometry.dividerHeights.forEach(height => near(height, 2 * geometry.lineHeight));
					geometry.ruleEdges.forEach(delta => near(delta, 0));
					near(geometry.centerOffset, 0);
					near(geometry.side.inset, 6);
					near(geometry.side.center, 0);
					near(geometry.side.width, 24);
					near(geometry.side.railHeight, geometry.side.passageHeight);
				};
				verify(await measure());
				await page.addStyleTag({ content: ':root { --lh-prose-size: 20px !important; }' });
				verify(await measure());
				await page.setViewport({ width: 640, height: 880 });
				await page.$eval(columnSelector, column => { column.parentElement.parentElement.scrollTop = 0; });
				const sideButton = '[data-side-segment-id="prelude"]';
				const beforeSibling = await measure();
				const transition = await page.$eval(sideButton, node => getComputedStyle(node).transitionProperty);
				assert.doesNotMatch(transition, /\b(all|visibility)\b/, "a hidden original does not transition visibility");
				const trigger = actionTrigger(sideButton);
				await page.focus(sideButton);
				await watchRailFrames(sideButton);
				await insertAction(sideButton);
				await expectFocus(trigger);
				await verifyRailFrames('direct', 'menu');
				assert.deepEqual(await measure(), beforeSibling, "adding another action leaves transcript and the visible trigger in place");
				await page.keyboard.press("Enter");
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

				await openFixture(minReadingId);
				await page.addStyleTag({ content: ':root { --lh-prose-size: 12px !important; }' });
				const previousSide = '[data-side-segment-id="answered"]', shortSide = '[data-side-segment-id="short"]';
				await page.waitForSelector(shortSide, { visible: true });
				assert.ok(await page.$eval(previousSide, node => !!node.closest('.lh-transcript-action-entry').querySelector('[data-testid="answered-card"]')), "without prose the answered card owns the rail");
				const prior = await rect(previousSide);
				const short = await rect(shortSide);
				assert.equal(await page.$eval('[data-source-message-id="short"]', node => node.getBoundingClientRect().height), 18);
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
				assert.equal(top.bottom, middle.top);
				assert.equal(middle.bottom, bottom.top);
				assert.ok(Math.abs((top.top + bottom.bottom - beforeTall.top - beforeTall.bottom) / 2) <= 0.5, "the full stack is centered in its entry");
				assert.deepEqual(await rect(tallRow), beforeTall);
				assert.equal(await page.$(actionTrigger(tallSide)), null);
				await page.click(speaker);
				await assertSpeakerRan();
				await page.$eval(speaker, node => node.remove());
				await expectFocus(copy);
			} finally { await page.close(); }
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
				assert.ok(Math.abs(before.top) <= 0.5, "the rule follows prose, not the live plan trace");
				assert.ok(await page.$('[data-tool="plan_init"]'));
				await emit({ type: "message_end", message: pair });
				await emit({ type: "tool_execution_end", toolName: "plan_init", toolCallId: "plan", result: { content: [{ type: "text", text: "ACK" }], details: { ok: true } }, isError: false });
				await page.waitForSelector('[data-tool="plan_init"]', { hidden: true });
				assert.ok(await page.$('[data-tool="read"]'));
				assert.deepEqual(await measure(), before, "settling the live-only sibling must not move or duplicate the divider");
			} finally { await page.close(); }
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
				for (const selector of selectors) {
					await page.hover(selector);
					await page.waitForFunction((selector, baseColor) => getComputedStyle(document.querySelector(selector)).color !== baseColor, {}, selector, typography[0].color);
					await keyboardFocus(selector);
					await toggle(selector, "Enter");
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
				await toggle(dismissedTrigger, "Enter");
				await page.waitForSelector(prompt, { visible: true });
				assert.equal(await page.$eval(prompt, node => node.textContent), "supported");
				assert.equal(await page.$$eval(`${dismissed} [data-answered-option-label]`, list => list.length), 2);
				assert.equal(await page.$(`${dismissed} [data-mark], ${dismissed} input`), null);
				await keyboardFocus(why);
				await toggle(why, "Space");
				assert.match(await page.$eval(dismissed, node => node.textContent), /Yes is correct\./);
				await keyboardFocus(dismissedTrigger);
				await toggle(dismissedTrigger, "Enter");
				assert.equal(await isOpen(why), true, "closing a card does not reset its nested Why disclosure");
				const learnerAnswer = '[data-testid="your-answer"]';
				assert.equal(await page.$eval(learnerAnswer, node => node.querySelector('.whitespace-pre-wrap').textContent), "A response");
				assert.equal(await page.$(`${learnerAnswer} button`), null);

				await keyboardFocus(selectors[3]);
				await toggle(selectors[3], "Enter");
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
				await toggle(read, "Enter");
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
				await page.click(read);
				assert.equal(await page.$eval(read, node => node.matches(":focus-visible")), false);
				assert.equal(await isOpen(read), false);
				await page.keyboard.press("Enter");
				await page.waitForSelector(check, { hidden: true });
				assert.equal(await isOpen(read), false, "Enter after a pointer click should reveal the check, not re-toggle READ");

				const worker = '[data-testid="plugin-worker-result"] > summary';
				await keyboardFocus(worker);
				await toggle(worker, "Enter");
				assert.equal(await isOpen(worker), true);
				const choices = '[data-testid="question-dock"] button[role="radio"]';
				await page.click(choices);
				await page.waitForSelector(`${choices}[aria-checked="true"]`);
				for (const selector of ['[data-testid="plugin-worker-fallback"] summary', '[data-streamdown="mermaid-error"] summary', dismissedTrigger]) {
					await page.waitForSelector(selector, { visible: true });
					await keyboardFocus(selector);
					await toggle(selector, "Enter");
					await toggle(selector, "Space");
					assert.ok(await page.$(`${choices}[aria-checked="true"]`), "the valid answer remains in the dock");
				}
				assert.equal(submits, 0, "focused disclosures must not submit the valid answer");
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
					await page.waitForFunction(() => {
						const sidebar = document.querySelector("aside.sidebar-motion");
						const width = sidebar.getBoundingClientRect().width;
						return sidebar.getAttribute("aria-hidden") === "true" ? width < 0.1 : width >= 288;
					});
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
						const margin = await page.$eval(columnSelector, node => {
							const column = node.getBoundingClientRect();
							const viewport = node.parentElement.parentElement.getBoundingClientRect();
							return { x: column.left + 18, y: viewport.top + viewport.height / 2 };
						});
						await page.mouse.move(margin.x, margin.y);
						await page.mouse.wheel({ deltaY: -50000 });
						await page.waitForFunction(selector => document.querySelector(selector).parentElement.parentElement.scrollTop === 0 && !!document.querySelector('[aria-label="Scroll to bottom"]'), { timeout: 5000 }, columnSelector);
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
						return { left: prose.left - box.left, right: box.right - prose.right, prose: prose.width, rootSize,
							column: column.getBoundingClientRect().width, available: column.parentElement.getBoundingClientRect().width,
							dock: dock.width, dockAvailable: dockBlock.width, dockLeft: shell.left - dock.left, dockRight: dock.right - shell.right,
							gap: card.top - reading.bottom, gutters: scroller.offsetWidth - scroller.clientWidth, gutterRule: getComputedStyle(scroller).scrollbarGutter };
					}, { columnSelector, lesson });
					near(geometry.gap, 8, "saved reading thoughts are separated from their quiz card");
					near(geometry.left, geometry.right, "visible prose is centered including the native gutter");
					const capBox = cap ? (cap - 2) * geometry.rootSize + 72 : Infinity;
					near(geometry.column, Math.min(geometry.available, capBox), cap ? "capped box includes its padding up to available width" : "unset cap leaves the box full width");
					near(geometry.prose, geometry.column - 72, "usable prose width excludes the two 36px side pads");
					if (geometry.available <= capBox) near(geometry.left, 36 + geometry.gutters / 2, "full-width prose includes symmetric native and action space");
					near(geometry.dock, Math.min(geometry.dockAvailable, 46 * geometry.rootSize), "composer dock has its own 46rem limit even when the transcript width changes");
					near(geometry.dockLeft, 16, "composer shell keeps the dock's left inset");
					near(geometry.dockRight, 16, "composer shell keeps the dock's right inset");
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

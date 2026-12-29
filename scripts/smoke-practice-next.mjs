/** Real UI regression for the host Next transition, with a synthetic local
 * provider. Run: CHROME_PATH=/path/to/chrome node --test scripts/smoke-practice-next.mjs */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

const loopback = "127.0.0.1";
const model = "practice-next-fixture";
const statement = "Synthetic second problem: name two even numbers.";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id, content, stopReason = "stop") => ({ id, role: "assistant", provider: "custom", model, api: "openai-completions", stopReason, content, timestamp: 2, usage });
const call = (id, name, args) => assistant(`a_${id}`, [{ type: "toolCall", id, name, arguments: args }], "toolUse");
const ack = (id, toolName) => ({ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 });
const previous = [
	{ id: "u1", role: "user", content: "Practice parity.", timestamp: 1 },
	call("p1", "problem", { statement: "Synthetic first exercise.", mode: "recall", modelSolution: "Example." }), ack("p1", "problem"),
];
const between = [...previous, call("c1", "conclude", { outcome: "solved", verdict: "Correct." }), ack("c1", "conclude"), assistant("explanation", [{ type: "text", text: Array.from({ length: 30 }, (_, i) => `Synthetic explanation paragraph ${i + 1}.`).join("\n\n") }])];
const bar = '[data-testid="practice-dock-bar"]';
const form = '[data-testid="practice-thinking-field"]';
const next = '[data-testid="next-problem-button"]';
const column = '[data-session-find-root]';

async function bind(server) {
	server.listen(0, loopback);
	await once(server, "listening");
	return server.address().port;
}
async function request(base, endpoint, method = "GET", body, headers = {}) {
	const response = await fetch(base + endpoint, { method, headers: { origin: base, "content-type": "application/json", ...headers }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
	const result = await response.json();
	assert.ok(response.ok, `${method} ${endpoint}: ${response.status} ${JSON.stringify(result)}`);
	return [response, result];
}

test("explicit practice Next arrives folded and can still be opened (real Chromium)", { timeout: 270_000 }, async t => {
	assert.notEqual(process.platform, "win32", "This smoke uses owned POSIX process groups");
	const home = await mkdtemp(path.join(tmpdir(), "lh-practice-next-"));
	const data = path.join(home, "data");
	await mkdir(path.join(data, "chats"), { recursive: true });
	await mkdir(path.join(home, "tmp"));
	const auth = path.join(home, "auth.json");
	await writeFile(auth, "{}");
	const require = createRequire(import.meta.url);
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
	await writeFile(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
	const env = { PATH: process.env.PATH, HOME: home, TMPDIR: path.join(home, "tmp"), npm_config_cache: path.join(home, "npm"), LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
	let calls = 0, output = "", browser, server;
	const provider = createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: model }] }));
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
		for await (const _chunk of req) { /* discard synthetic input */ }
		calls++;
		const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: `chatcmpl-next-${calls}`, object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		res.write(event({ role: "assistant" }));
		await delay(400);
		res.write(event({ tool_calls: [{ index: 0, id: `p2_${calls}`, type: "function", function: { name: "problem", arguments: JSON.stringify({ statement, mode: "recall", modelSolution: "2 and 4." }) } }] }));
		res.end(event({}, "tool_calls") + "data: [DONE]\n\n");
	});
	try {
		const providerPort = await bind(provider);
		const reserve = createServer();
		const port = await bind(reserve);
		await new Promise(resolve => reserve.close(resolve));
		const base = `http://${loopback}:${port}`;
		const seed = async (id, messages) => writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, kind: "practice", title: id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages }));
		await seed("chat_next_fresh", previous);
		await seed("chat_next_click", between);
		await seed("chat_next_enter", between);
		await seed("chat_next_dock_wheel", between);
		await seed("chat_next_discard", between);
		server = spawn("npm", ["run", "dev", "--", "--hostname", loopback, "--port", String(port)], { cwd: path.resolve(import.meta.dirname, ".."), env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { output += chunk; });
		const deadline = Date.now() + 60_000;
		while (!output.includes("Ready in")) { assert.ok(server.exitCode === null && Date.now() < deadline, output); await delay(50); }
		const [settings] = await request(base, "/api/custom-provider");
		await request(base, "/api/custom-provider", "POST", { baseUrl: `http://${loopback}:${providerPort}/v1`, authMode: "keyless" }, { "if-match": settings.headers.get("etag") });
		const slot = { model: { provider: "custom", id: model } };
		await request(base, "/api/settings/models", "PUT", { strong: slot, cheap: slot, vision: slot });
		await request(base, "/api/settings/graph", "PUT", { enabled: false, rendering: false });
		browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", env, userDataDir: path.join(home, "browser"), headless: true, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps", ...(process.env.LH_CHROME_NO_SANDBOX ? ["--no-sandbox"] : [])] });
		const page = await browser.newPage();
		page.on("pageerror", error => t.diagnostic(String(error)));
		page.setDefaultTimeout(60_000);
		await page.setViewport({ width: 1280, height: 900 });
		await page.setRequestInterception(true);
		page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
		const load = async id => {
			const [response] = await Promise.all([page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 100_000 }), page.waitForResponse(`${base}/api/chats/${id}?view=stats`, { timeout: 100_000 })]);
			assert.equal(response?.status(), 200, output);
			await page.evaluate(() => document.fonts.ready.then(() => undefined));
		};
		await load("chat_next_fresh");
		await page.waitForSelector(form, { visible: true });
		for (const [id, submit, reveal] of [["chat_next_click", "click", "keyboard"], ["chat_next_enter", "enter", "transcript-wheel"], ["chat_next_dock_wheel", "click", "dock-wheel"], ["chat_next_discard", "click", "discard"]]) {
			await load(id);
			await page.waitForSelector(next, { visible: true });
			await page.evaluate(selector => {
				window.openedNext = false;
				const observer = new MutationObserver(() => { if (document.querySelector(selector)?.getBoundingClientRect().height > 0) window.openedNext = true; });
				observer.observe(document.body, { childList: true, subtree: true, attributes: true });
			}, form);
			if (submit === "click") await page.click(next);
			else { await page.focus('[data-testid="composer"] [contenteditable=true]'); await page.keyboard.press("Enter"); }
			await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text) && document.querySelector(selector).getBoundingClientRect().height > 0, { timeout: 60_000 }, bar, statement);
			await delay(1000);
			assert.equal(await page.evaluate(() => window.openedNext), false, "Next must not briefly paint the form or reopen during streaming/settlement");
			assert.equal(await page.$(form), null);
			// Resizing and an automatic scroll-to-bottom must not count as
			// deliberate learner reveal, even after the initial settle window.
			await page.setViewport({ width: 1280, height: 850 });
			await page.$eval(column, el => { const scroller = el.parentElement.parentElement; scroller.scrollTop = scroller.scrollHeight; });
			await delay(600);
			assert.equal(await page.$(form), null);
			const [, record] = await request(base, `/api/chats/${id}`);
			assert.equal(record.turnInFlight, false);
			assert.ok(record.messages.some(m => m.customType === "practice-next"));
			if (reveal === "keyboard") {
				assert.equal(await page.$eval(bar, el => el !== document.activeElement), true, "do not focus the bar artificially");
				await page.keyboard.press("Enter"); // the ordinary global Open action
			} else if (reveal === "discard") {
				await page.keyboard.press("Escape");
				await page.waitForSelector('[data-testid="abort-turn-confirm"]', { visible: true });
				const [dismissed] = await Promise.all([
					page.waitForResponse(response => response.url() === `${base}/api/chats/${id}/dismiss` && response.request().method() === "POST"),
					page.click('[data-testid="abort-turn-confirm"]'),
				]);
				assert.ok(dismissed.ok(), "discard was accepted by the server, not just shown optimistically");
				// The route may park the dismissal while the previous turn's
				// owner settles. Do not start a new turn before it was saved.
				await page.waitForFunction(async id => {
					const saved = await (await fetch(`/api/chats/${id}`)).json();
					return !saved.turnInFlight && saved.messages.some(message => message.customType === "problem-dismissed");
				}, { polling: 250, timeout: 20_000 }, id);
				const composer = '[data-testid="composer"] [contenteditable=true]';
				await page.waitForSelector(composer, { visible: true });
				await page.focus(composer);
				await page.keyboard.type("Please pose a different exercise.");
				await page.keyboard.press("Enter");
			} else {
				// Real downward wheel input, not a synthetic scrollTop change.
				const coords = reveal === "dock-wheel"
					? await page.$eval(bar, el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })
					: await page.$eval(column, el => { const r = el.parentElement.parentElement.getBoundingClientRect(); return { x: Math.round(r.right - 20), y: Math.round(r.top + 50) }; });
				await page.mouse.move(coords.x, coords.y);
				await page.mouse.wheel({ deltaX: 500, deltaY: 1 });
				await page.keyboard.down("Shift");
				await page.mouse.wheel({ deltaY: 300 });
				await page.keyboard.up("Shift");
				await delay(400);
				assert.equal(await page.$(form), null, "horizontal and Shift+wheel gestures must not reveal");
				await page.mouse.wheel({ deltaY: 50000 });
			}
			await page.waitForSelector(form, { visible: true });
			assert.match(await page.$eval('[data-testid="practice-dock"]', el => el.textContent), /Synthetic second problem/);
			assert.equal(await page.$eval(`${form} [contenteditable=true]`, el => el.textContent.trim()), "");
			t.diagnostic(`${submit}: folded after Next; ${reveal} opened the new empty form`);
		}
		assert.equal(calls, 5);
	} catch (error) { t.diagnostic(output.slice(-8000)); throw error; }
	finally {
		await browser?.close();
		if (server) await stopOwnedSmokeServer(server);
		provider.closeAllConnections(); provider.close();
		await rm(home, { recursive: true, force: true });
	}
});

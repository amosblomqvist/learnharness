/** Native Practice feedback arrival in the real UI, using a local fixture
 * provider. CHROME_PATH=/path/to/chrome node --test scripts/smoke-practice-feedback.mjs */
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

const loopback = "127.0.0.1", model = "practice-fixture";
const column = '[data-session-find-root]';
const bar = '[data-testid="practice-dock-bar"]', form = '[data-testid="practice-thinking-field"]';
const send = '[data-testid="practice-send"]', next = '[data-testid="next-problem-button"]';
const statement = "Two resistors are in series with a 12 V ideal source.\n\n| Resistor | Resistance |\n|---|---:|\n| R1 | 200 Ω |\n| R2 | 400 Ω |\n\n<!-- lh:task -->\n\nCalculate the circuit current and voltage across both resistors.";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id, content, stopReason = "stop") => ({ id, role: "assistant", content, api: "openai-completions", provider: "custom", model, usage, stopReason, timestamp: 2 });
const call = (id, name, args) => assistant(`a_${id}`, [{ type: "toolCall", id, name, arguments: args }], "toolUse");
const ack = (id, name) => ({ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 });

async function bind(server) {
	server.listen(0, loopback);
	await once(server, "listening");
	return server.address().port;
}
async function request(base, endpoint, method = "GET", body, headers = {}) {
	const response = await fetch(base + endpoint, { method, headers: { origin: base, "content-type": "application/json", ...headers }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
	const result = await response.json();
	assert.ok(response.ok, `${method} ${endpoint}: ${response.status} ${JSON.stringify(result)}`);
	return [response, result];
}

test("same-problem feedback opens the waiting Practice input once", { timeout: 270_000 }, async t => {
	assert.notEqual(process.platform, "win32", "Uses owned POSIX process groups");
	const home = await mkdtemp(path.join(tmpdir(), "lh-practice-feedback-")), data = path.join(home, "data");
	await mkdir(path.join(data, "chats"), { recursive: true }); await mkdir(path.join(home, "tmp"));
	const auth = path.join(home, "auth.json"); await writeFile(auth, "{}");
	const require = createRequire(import.meta.url);
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
	await writeFile(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
	const env = { PATH: process.env.PATH, HOME: home, TMPDIR: path.join(home, "tmp"), npm_config_cache: path.join(home, "npm"), LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
	let browser, server, output = "", calls = 0;
	const responses = [];
	const provider = createServer(async (req, res) => {
		if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: model }] }));
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
		for await (const _chunk of req) { /* synthetic request only */ }
		const reply = responses.shift();
		assert.ok(reply, "unexpected provider call"); calls++;
		const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: `chatcmpl-feedback-${calls}`, object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		res.write(event({ role: "assistant" }));
		if (reply.text) res.write(event({ content: reply.text }));
		await reply.hold;
		if (reply.tool) {
			res.write(event({ tool_calls: [{ index: 0, id: `call_${calls}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }));
		}
		res.end(event({}, reply.tool ? "tool_calls" : "stop") + "data: [DONE]\n\n");
	});
	try {
		const providerPort = await bind(provider), reservation = createServer(), port = await bind(reservation);
		await new Promise(resolve => reservation.close(resolve));
		const base = `http://${loopback}:${port}`, id = "chat_practice_feedback";
		const history = [
			{ id: "u1", role: "user", content: "Help me practice simple resistor circuits.", timestamp: 1 },
			assistant("intro", [{ type: "text", text: "Let’s work through the relationship between current, voltage and resistance.\n\n" + Array.from({ length: 10 }, (_, n) => `${n + 1}. Review the givens, use consistent units, and check the result against the circuit.`).join("\n\n") }]),
			call("p1", "problem", { statement, mode: "recall", modelSolution: "R = 600 Ω, I = 20 mA, U1 = 4 V and U2 = 8 V." }), ack("p1", "problem"),
		];
		await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, kind: "practice", title: "Practice: Resistor circuits", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: history }));
		server = spawn("npm", ["run", "dev", "--", "--hostname", loopback, "--port", String(port)], { cwd: path.resolve(import.meta.dirname, ".."), env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { output += chunk; });
		const deadline = Date.now() + 75_000;
		while (!output.includes("Ready in")) { assert.ok(server.exitCode === null && Date.now() < deadline, output); await delay(50); }
		const [settings] = await request(base, "/api/custom-provider");
		await request(base, "/api/custom-provider", "POST", { baseUrl: `http://${loopback}:${providerPort}/v1`, authMode: "keyless" }, { "if-match": settings.headers.get("etag") });
		const slot = { model: { provider: "custom", id: model } };
		await request(base, "/api/settings/models", "PUT", { strong: slot, cheap: slot, vision: slot });
		await request(base, "/api/settings/graph", "PUT", { enabled: false, rendering: false });
		browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", env, userDataDir: path.join(home, "browser"), headless: true, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps", ...(process.env.LH_CHROME_NO_SANDBOX ? ["--no-sandbox"] : [])] });
		const page = await browser.newPage(); page.setDefaultTimeout(60_000);
		page.on("pageerror", error => t.diagnostic(String(error)));
		await page.setViewport({ width: 1180, height: 820 });
		await page.setRequestInterception(true);
		page.on("request", req => req.url().startsWith(base + "/") || /^(data|blob):/.test(req.url()) ? req.continue() : req.abort());
		await Promise.all([page.goto(`${base}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 100_000 }), page.waitForResponse(`${base}/api/chats/${id}?view=stats`, { timeout: 100_000 })]);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await page.waitForSelector(form, { visible: true });
		const snapshot = () => page.$eval(column, el => { const s = el.parentElement.parentElement; return { distance: s.scrollHeight - s.clientHeight - s.scrollTop, top: s.scrollTop, expanded: !!document.querySelector('[data-testid="practice-thinking-field"]') }; });
		const type = async text => { await page.focus(`${form} [contenteditable=true]`); await page.keyboard.type(text); await page.click(send); };
		const fold = async () => {
			await page.mouse.move(1100, 100); await page.mouse.wheel({ deltaY: -120 }); await delay(150); await page.mouse.wheel({ deltaY: -120 });
			await page.waitForSelector(bar, { visible: true }); await delay(450);
		};
		const returnToLatestWhileHeld = async () => {
			// Simulate a window resize returning the already-folded input to the
			// latest position. Unlike a deliberate wheel down, this layout change
			// is muted by the existing scroll machine and must not itself reopen.
			await page.setViewport({ width: 1440, height: 1050 });
			await page.$eval(column, el => { const s = el.parentElement.parentElement; s.scrollTop = s.scrollHeight; });
			await delay(550);
			const before = await snapshot();
			assert.ok(before.distance < 16 && !before.expanded, `held feedback remains folded at the latest position: ${JSON.stringify(before)}`);
		};
		const idleAfter = async text => page.waitForFunction(async (id, text) => {
			const record = await (await fetch(`/api/chats/${id}`)).json();
			return !record.turnInFlight && record.messages.some(m => m.role === "assistant" && m.stopReason === "stop" && m.content?.some(c => c.type === "text" && c.text.includes(text)));
		}, { timeout: 60_000, polling: 250 }, id, text);
		for (const [i, text] of ["Not quite. First add the two resistances. What is the total?", "The total is right. Which equation connects the current and source voltage?", "The current is right. Find each voltage from its own resistance."].entries()) {
			const gate = Promise.withResolvers(); responses.push({ text, hold: gate.promise });
			await page.setViewport({ width: 1180, height: 820 }); await delay(500);
			await type(`Attempt ${i + 1}: my working.`);
			await page.waitForFunction(text => document.querySelector('[data-session-find-root]')?.textContent.includes(text), {}, text);
			await delay(600); // the initial streamed growth is not a learner scroll
			await fold();
			await returnToLatestWhileHeld();
			gate.resolve(); await idleAfter(text);
			await page.waitForSelector(form, { visible: true });
			assert.equal(await page.$eval('[data-testid="practice-dock"]', el => el.getAttribute("data-problem")), "p1");
			const dockText = await page.$eval('[data-testid="practice-dock"]', el => el.textContent);
			assert.match(dockText, /Show full problem/); assert.doesNotMatch(dockText, /Calculate the circuit current/);
			if (i === 0 && process.env.LH_PRACTICE_FEEDBACK_SCREENSHOT) { await delay(750); await page.mouse.move(10, 10); await page.screenshot({ path: process.env.LH_PRACTICE_FEEDBACK_SCREENSHOT }); }
			// A subsequent intentional fold remains folded: no repeating latch.
			await delay(500); await fold(); await delay(400); assert.equal(await page.$(form), null);
			await page.click(bar); await page.waitForSelector(form, { visible: true });
			t.diagnostic(`Attempt ${i + 1}: stayed folded while streaming, reopened at settled feedback, then respected user folding`);
		}
		// A successful conclusion removes the same owner. Next remains main's
		// ordinary new-problem arrival, not a special retry-triggered opening.
		responses.push({ tool: "conclude", args: { outcome: "solvedWithHints", verdict: "Correct.", rung: "R1", missClass: null, retest: false } }, { text: "Correct, you completed the exercise." });
		await type("R = 600 Ω, I = 20 mA, U1 = 4 V and U2 = 8 V.");
		await page.waitForSelector(next, { visible: true }); assert.equal(await page.$(form), null);
		responses.push({ tool: "problem", args: { statement: "Next exercise: find the conductance of a 100 Ω resistor.", mode: "recall", modelSolution: "0.01 S." } });
		await page.click(next);
		await page.waitForFunction(() => document.querySelector('[data-testid="practice-dock"]')?.textContent.includes("Next exercise"));
		assert.match(await page.$eval('[data-testid="practice-dock"]', el => el.textContent), /find the conductance/);
		// A perfect first answer on P2 must not cause a stale retry reveal,
		// even when the previous input was folded at the latest position.
		const perfect = Promise.withResolvers();
		responses.push({ text: "Correct on the first attempt.", tool: "conclude", args: { outcome: "solved", verdict: "Correct.", rung: null, missClass: null, retest: false }, hold: perfect.promise }, { text: "Well done." });
		await page.setViewport({ width: 1180, height: 820 }); await delay(500);
		await type("0.01 S.");
		await page.waitForFunction(() => document.querySelector('[data-session-find-root]')?.textContent.includes("Correct on the first attempt."));
		await delay(600); await fold(); await returnToLatestWhileHeld();
		await page.evaluate(selector => {
			window.perfectReopened = false;
			const observer = new MutationObserver(() => { if (document.querySelector(selector)?.getBoundingClientRect().height > 0) window.perfectReopened = true; });
			observer.observe(document.body, { childList: true, subtree: true, attributes: true });
		}, form);
		perfect.resolve(); await page.waitForSelector(next, { visible: true }); await idleAfter("Well done.");
		assert.equal(await page.evaluate(() => window.perfectReopened), false, "a successfully concluded first attempt must not reopen transiently");
		assert.equal(await page.$(form), null);
		assert.equal(calls, 8);
	} catch (error) { t.diagnostic(output.slice(-8000)); throw error; }
	finally { await browser?.close(); if (server) await stopOwnedSmokeServer(server); provider.closeAllConnections(); provider.close(); await rm(home, { recursive: true, force: true }); }
});

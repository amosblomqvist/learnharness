import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const testid = name => `[data-testid="${name}"]`;
const setup = testid("dictation-setup-dialog");
const enginePicker = testid("dictation-engine");
const close = testid("dictation-setup-dialog-close");
const done = testid("dictation-setup-done");
const mic = testid("dictation-toggle");
const field = `${testid("composer")} [data-file-path-input]`;
const waitFocus = (page, selector) => page.waitForFunction(value => document.activeElement?.matches(value), {}, selector);

async function dictate(page) {
	await page.keyboard.down("Control");
	try { await page.keyboard.press("d"); }
	finally { await page.keyboard.up("Control"); }
}

/** Functional only. The caller supplies the booked CFT browser and scratch Next instance. */
export async function checkDictationSetup({ browser, base, data, diagnostic = () => {} }) {
	const id = "chat_dictation_setup_smoke";
	const model = { provider: "custom", id: "dictation-setup-fixture" };
	const slot = { model, thinkingLevel: "minimal" };
	const slots = { strong: slot, cheap: slot, vision: slot };
	const models = [{ ...model, name: "Fixture", reasoning: true, input: ["text"], supportedLevels: ["off", "minimal"],
		contextWindow: 200_000, cost: null, maxTokens: null }];
	const at = new Date().toISOString();
	await writeFile(path.join(data, "chats", `${id}.json`), JSON.stringify({
		id, title: "Dictation setup fixture", createdAt: at, updatedAt: at, settings: slot,
		messages: [
			{ id: "u1", role: "user", content: "Explain a triangle", timestamp: 1 },
			{ id: "a1", role: "assistant", content: [{ type: "text", text: "A triangle has three sides." }], api: "openai-completions", provider: model.provider,
				model: model.id, stopReason: "stop", timestamp: 2, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
		],
	}));
	const context = await browser.createBrowserContext();
	try {
		const page = await context.newPage();
		page.setDefaultTimeout(10_000);
		page.on("pageerror", error => diagnostic(String(error.stack ?? error)));
		let dictation = {};
		await page.setRequestInterception(true);
		page.on("request", req => {
			const url = req.url();
			const send = (body, status = 200) => req.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
			const settings = () => ({ settings: { version: 1, models: slots, dictation }, dictationEngine: dictation.engine ?? null, deepgramKeyPresent: false });
			if (url === base + "/api/settings" && req.method() === "GET") return send(settings());
			if (url === base + "/api/settings/dictation" && req.method() === "PUT") {
				dictation = JSON.parse(req.postData());
				return send(settings());
			}
			if (url === base + "/api/models") return send({ providers: [{ id: "custom", keyPresent: true }], slots, models });
			if (url === base + "/api/keys") return send({ keys: [], providers: [] });
			if (url === base + "/api/stt/local") return send({ model: { state: "missing", totalBytes: 10 } });
			if (url === base + "/api/stt/custom-key") return send({ keyPresent: false });
			if (url.startsWith(base + "/api/stt/")) return send({}, 503);
			return url.startsWith(base + "/") || /^(data|blob):/.test(url) ? req.continue() : req.abort();
		});
		await page.evaluateOnNewDocument(() => {
			window.fixtureMicRequests = 0;
			navigator.mediaDevices.getUserMedia = () => {
				window.fixtureMicRequests++;
				return new Promise((_, reject) => {
					window.denyFixtureMic = () => reject(new DOMException("fixture", "NotAllowedError"));
				});
			};
		});
		const micRequests = () => page.evaluate(() => window.fixtureMicRequests);
		const visit = async route => {
			const response = await page.goto(base + route, { waitUntil: "domcontentloaded", timeout: 45_000 });
			assert.equal(response?.status(), 200, route);
			await page.waitForSelector(`${mic}:not([disabled])`, { visible: true });
			await page.addStyleTag({ content: "nextjs-portal { display: none; }" });
		};
		const chat = `/chat/${id}`;
		for (const [engine, route, detail] of [
			[null, "/chat/new", null],
			["deepgram", "/", testid("key-deepgram_api_key-row")],
			["openai", chat, testid("dictation-key-openai-row")],
			["groq", chat, testid("dictation-groq-model")],
			["parakeet", chat, null],
			["custom", chat, testid("dictation-custom-editor-toggle")],
		]) {
			dictation = engine ? { engine } : {};
			await page.setViewport(engine ? { width: 1100, height: 680 } : { width: 480, height: 310 });
			await visit(route);
			if (engine) await page.click(mic);
			else { await page.type(field, "Keep the draft"); await dictate(page); }
			await page.waitForSelector(setup, { visible: true });
			assert.equal(await micRequests(), 0, `${engine}: missing setup must not request the mic`);
			assert.ok(await page.$eval(done, node => node.disabled));
			if (engine) {
				if (detail) await page.waitForSelector(`${setup} ${detail}`, { visible: true });
				else await page.waitForFunction(value => document.querySelector(value).textContent.includes("Download"), {}, setup);
				await page.keyboard.press("Escape");
			} else {
				assert.equal(await page.$(`${setup} ${testid("row-dictation-language")}`), null);
				assert.ok(await page.$eval(setup, node => {
					const r = node.getBoundingClientRect();
					return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
				}), "engine-only setup fits a short, narrow window");
				await waitFocus(page, enginePicker);
				await page.keyboard.press("Tab"); await waitFocus(page, close);
				await page.keyboard.press("Tab"); await waitFocus(page, enginePicker);
				await page.keyboard.press("Enter");
				await page.click(testid("dictation-engine-custom"));
				await page.click(testid("dictation-custom-editor-toggle"));
				await page.type('[aria-label="Transcription server base URL"]', `${base}/v1`);
				await page.type('[aria-label="Transcription server model"]', "fixture-stt");
				await page.keyboard.press("Enter");
				await page.waitForSelector(`${done}:not([disabled])`, { visible: true });
				await page.click(done);
			}
			await page.waitForSelector(setup, { hidden: true });
			await waitFocus(page, field);
			assert.equal(await micRequests(), 0);
			if (!engine) {
				assert.equal(await page.$eval(field, node => node.textContent), "Keep the draft");
				const toolbar = testid("stats-model");
				await page.focus(toolbar);
				await dictate(page);
				await page.waitForFunction(() => !!window.denyFixtureMic);
				await page.evaluate(() => window.denyFixtureMic());
				const notice = testid("dictation-error-notice");
				await page.waitForSelector(notice, { visible: true });
				await waitFocus(page, toolbar);
				assert.equal(await micRequests(), 1, "Done needs a separate Dictate command");
				assert.match(await page.$eval(notice, node => node.textContent), /Microphone permission denied/);
				assert.equal(await page.$eval(mic, node => node.getAttribute("aria-label")), "Dictate");
				const dismiss = testid("dictation-notice-dismiss");
				await page.focus(field);
				await page.keyboard.press("Tab");
				assert.equal(await page.$eval(dismiss, node => document.activeElement === node), false);
				await page.click(dismiss);
				await page.waitForSelector(notice, { hidden: true });
			}
			diagnostic(`dictation setup: ${engine ?? "no chosen engine"}`);
		}
		dictation = { engine: "groq" };
		await page.setViewport({ width: 1280, height: 800 });
		await page.evaluate(() => localStorage.setItem("lh:side-thread-mode", "panel"));
		await visit(chat);
		await page.click(testid("side-conversation-button"));
		for (const mode of ["panel", "popover"]) {
			const side = testid(`side-thread-${mode}`);
			const sideMic = `${side} ${testid("side-dictation-toggle")}`;
			const input = `${side} ${testid("side-thread-input")}`;
			await page.waitForSelector(sideMic, { visible: true });
			await page.click(sideMic);
			await page.waitForSelector(`${setup} ${testid("dictation-key-groq-row")}`, { visible: true });
			if (mode === "panel") await page.click(close);
			else await page.mouse.click(5, 5);
			await page.waitForSelector(setup, { hidden: true });
			await waitFocus(page, input);
			if (mode === "panel") await page.click("[data-right-panel-native-pin]");
			diagnostic(`dictation setup returned focus to Side Question (${mode})`);
		}
		assert.equal(await micRequests(), 0);
	} finally { await context.close(); }
}

/** Focused synthetic live-UI check. No model/provider calls: /api/chat is
 * intercepted, catalog is a fixture, app HOME/data/auth are throwaway, and
 * the browser uses a fresh profile. Creates only synthetic session records.
 * Run: node scripts/smoke-opening-prompt.mjs (optional LH_TEST_PORT override)
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh154-ui-"));
fs.mkdirSync(path.join(home, "data"));
fs.writeFileSync(path.join(home, "auth.json"), "{}\n");
// Next's supported font fixture avoids external font downloads in this check.
const require = createRequire(import.meta.url);
const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [
	getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"),
	`@font-face { font-family: '${family}'; src: local('Arial'); font-weight: 100 900; }`,
]));
fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports = ${JSON.stringify(fonts)};\n`);
const listener = net.createServer();
listener.listen(Number(process.env.LH_TEST_PORT ?? 0), "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const env = {
	PATH: process.env.PATH, HOME: home, TMPDIR: home, NODE_ENV: "development",
	LH_DATA_DIR: path.join(home, "data"), LH_AUTH_FILE: path.join(home, "auth.json"),
	LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1",
	NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs"),
};
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
	cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
const capture = data => { logs = (logs + data).slice(-24000); };
server.stdout.on("data", capture); server.stderr.on("data", capture);
let browser;
let page;
const errors = [];
const checks = [];
try {
	await new Promise((resolve, reject) => {
		const deadline = setTimeout(() => reject(new Error("app startup timed out")), 60000);
		const ready = () => { if (logs.includes("Ready in")) { clearTimeout(deadline); server.stdout.off("data", ready); resolve(); } };
		server.stdout.on("data", ready);
		server.once("exit", code => { clearTimeout(deadline); reject(new Error(`app exited ${code}`)); });
		ready();
	});
	browser = await puppeteer.launch({
		executablePath: process.env.LH_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		headless: true, pipe: true, userDataDir: path.join(home, "browser"), env,
		args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"],
	});
	page = await browser.newPage();
	page.setDefaultTimeout(45000);
	page.on("pageerror", err => errors.push(err.message));
	const model = { id: "synthetic", name: "Synthetic (no calls)", provider: "fixture", input: ["text"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	const slot = { model: { provider: model.provider, id: model.id }, thinkingLevel: "off" };
	const catalog = { models: [model], providers: [{ id: "fixture", label: "Fixture", keyPresent: true }], defaults: null,
		slots: { strong: slot, cheap: slot, vision: slot }, rolePins: {} };
	const posts = [];
	const creates = [];
	const accepted = new Map();
	let mode = "accepted";
	let held = [];
	let rejectOpeningRsc = false;
	const rejectedRsc = [];
	await page.setRequestInterception(true);
	page.on("request", async request => {
		try {
			const url = new URL(request.url());
			if (url.origin !== origin) { await request.abort(); return; }
			const pathname = url.pathname;
			// Simulate failure of just the client transition. Next falls back
			// to a document GET, which is deliberately allowed to succeed.
			if (rejectOpeningRsc && /^\/chat\/chat_/.test(pathname) && request.headers().rsc === "1") {
				rejectedRsc.push(pathname);
				return await request.abort();
			}
			const respond = body => request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
			if (pathname === "/api/models") return await respond(catalog);
			// Notifications are outside this handover check. 204 tells native
			// EventSource not to reconnect or hold a test connection open.
			if (pathname === "/api/events") return await request.respond({ status: 204 });
			if (pathname === "/api/chat") {
				const body = JSON.parse(request.postData()); posts.push(body);
				if (mode === "held-post") { held.push(request); return; }
				if (mode === "lost-ack") return await request.abort("failed");
				if (mode === "refused") return await request.respond({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "models_not_configured", missing: ["strong"] }) });
				if (mode === "image-refused") return await request.respond({ status: 400, body: "Fixture image model refusal" });
				accepted.set(body.chatId, [{ id: "saved_user", role: "user", content: body.input.text, timestamp: Date.now() }]);
				return await respond({ ok: true });
			}
			if (/^\/api\/chats\/[^/]+\/stream$/.test(pathname)) {
				// Keep teacher delivery unfinished: cleanup must NOT wait for it.
				held.push(request); return;
			}
			const match = pathname.match(/^\/api\/chats\/([^/]+)$/);
			if (match && request.method() === "GET" && accepted.has(match[1])) {
				return await respond({ messages: accepted.get(match[1]), turns: [], turnInFlight: false });
			}
			if (pathname === "/api/chats" && request.method() === "POST") creates.push(JSON.parse(request.postData()));
			await request.continue();
		} catch (err) { if (!/Target closed|Session closed|Invalid InterceptionId/.test(String(err))) errors.push(String(err)); }
	});
	async function open(route) {
		// CDP-intercepted requests do not settle themselves on navigation.
		// Release synthetic streams from prior cases rather than pin slots.
		await Promise.all(held.splice(0).map(request => request.abort("aborted").catch(() => {})));
		await page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForSelector(route === "/" ? "[data-file-path-input]" : '[data-testid="composer"] [data-file-path-input]');
		await page.waitForFunction(() => !document.querySelector('[data-testid="setup-cta"]') && !document.querySelector('[data-testid="setup-cta-keys"]'));
	}
	async function fill(text) {
		await page.evaluate(value => {
			const input = document.querySelector('[data-testid="composer"] [data-file-path-input]') || document.querySelector("[data-file-path-input]");
			input.textContent = value;
			input.dispatchEvent(new Event("input", { bubbles: true }));
		}, text);
	}
	async function submit() {
		await page.waitForFunction(() => {
			const button = document.querySelector('button[aria-label="Start session"], [data-testid="composer"] button[aria-label="Send"]');
			return button && !button.disabled;
		});
		await page.locator('button[aria-label="Start session"], [data-testid="composer"] button[aria-label="Send"]').click();
	}
	async function stash(id) { return page.evaluate(chat => sessionStorage.getItem(`lh.openingPrompt.${chat}`), id); }
	async function assertDraft(text) { await page.waitForFunction(value => {
		const input = document.querySelector('[data-testid="composer"] [data-file-path-input]');
		return input && [...input.childNodes].map(node => node.nodeType === 1 ? node.getAttribute("data-file-path-source") ?? node.textContent : node.textContent).join("") === value;
	}, {}, text); }
	const long = "A full synthetic syllabus — 世界 & ? #. ".repeat(1200).trim();
	for (const route of ["/", "/chat/new"]) {
		for (const text of ["a short synthetic topic", long]) {
			await open(route);
			const count = posts.length;
			await fill(text); await submit();
			await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname) && !location.search);
			await page.waitForFunction(() => document.querySelector('[data-testid="composer"]'));
			await page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("lh.openingPrompt.")));
			assert.equal(posts.length, count + 1);
			assert.equal(posts.at(-1).input.text, text);
			assert.equal(new URL(page.url()).search, "");
			assert.equal(await stash(posts.at(-1).chatId), null);
			checks.push(`${route}: ${text.length > 1000 ? "long" : "short"} input delivered intact through short URL; stash removed while stream held`);
		}
	}
	// The old long-query mechanism really is rejected by this isolated Node server.
	const oldResponse = await fetch(`${origin}${new URL(page.url()).pathname}?prompt=${encodeURIComponent(long)}`);
	assert.equal(oldResponse.status, 431); await oldResponse.text();
	checks.push("old long-query request returned431 (browser-shell blank appearance not asserted)");

	for (const route of ["/", "/chat/new"]) {
		await open(route);
		await page.evaluate(() => {
			const setItem = Storage.prototype.setItem;
			Storage.prototype.setItem = function(key, value) {
				if (window.failOpeningStorage && key.startsWith("lh.openingPrompt.")) throw new DOMException("synthetic quota", "QuotaExceededError");
				return setItem.call(this, key, value);
			};
			window.failOpeningStorage = true;
		});
		const createCount = creates.length; const sendCount = posts.length;
		await fill(long); await submit();
		await page.waitForSelector('[role="alert"]');
		assert.equal(new URL(page.url()).pathname, route);
		assert.equal(await page.$eval("[data-file-path-input]", element => [...element.childNodes].map(node => node.nodeType === 1 ? node.getAttribute("data-file-path-source") ?? node.textContent : node.textContent).join("")), long);
		assert.equal(posts.length, sendCount);
		assert.equal(creates.length, createCount + 1);
		await page.evaluate(() => { window.failOpeningStorage = false; });
		await submit();
		await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname));
		await page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("lh.openingPrompt.")));
		assert.equal(creates.length, createCount + 1, "unchanged retry reuses creation");
		assert.equal(posts.at(-1).input.text, long);
		checks.push(`${route}: quota failure preserved visible draft/no navigation; retry reused creation`);
	}

	async function pasteImage(text = "", name = "opening.png") {
		await page.$eval('[data-testid="composer"] [data-file-path-input]', async (editor, { text, name }) => {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 2;
			const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
			const clipboardData = new DataTransfer();
			clipboardData.items.add(new File([blob], name, { type: "image/png" }));
			if (text) clipboardData.setData("text/plain", text);
			editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
		}, { text, name });
		await page.waitForSelector(`[data-testid="pending-images"] img[alt="${name}"]`);
	}
	const fallbackWarnings = [];
	for (const [route, text] of [["/", "Mixed draft after failed transition"], ["/chat/new?mode=practice", ""]]) {
		await open(route);
		const n = creates.length, sent = posts.length;
		await page.evaluate(() => { window.openingSourceDocument = true; });
		await pasteImage(text);
		rejectOpeningRsc = true;
		await submit();
		await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname) && !window.openingSourceDocument);
		const destination = new URL(page.url()).pathname;
		assert.ok(rejectedRsc.includes(destination), "this is a document fallback from a failed RSC request");
		rejectOpeningRsc = false;
		await assertDraft(text);
		const warning = await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some(el => /pasted images? (didn’t|didn't) carry over.*paste (it|them) again/i.test(el.textContent)), { timeout: 3000 }).then(() => true, () => false);
		fallbackWarnings.push({ route, warning });
		assert.equal(creates.length, n + 1);
		assert.deepEqual(creates.at(-1), text ? { title: text } : { title: "", kind: "practice" });
		assert.equal(posts.length, sent, "the incomplete draft must not be sent");
		assert.equal(await page.$('[data-testid="pending-images"] img'), null);
		if (warning) {
			const id = destination.split("/").at(-1);
			assert.deepEqual(JSON.parse(await stash(id)), { text, attempted: true, imageCount: 1 });
			await pasteImage(); await submit();
			await page.waitForFunction(id => !sessionStorage.getItem(`lh.openingPrompt.${id}`), {}, id);
			assert.equal(creates.length, n + 1);
			assert.equal(posts.length, sent + 1);
			assert.equal(posts.at(-1).chatId, id);
			assert.equal(posts.at(-1).input.text, text);
			assert.equal(posts.at(-1).input.images.length, 1);
			checks.push(`${route}: failed RSC → new document, draft not sent, loss explained, repaste sends on existing session`);
		}
	}
	assert.deepEqual(fallbackWarnings, [{ route: "/", warning: true }, { route: "/chat/new?mode=practice", warning: true }]);

	const removals = [];
	for (const text of ["", "Keep this opening text"]) {
		mode = "image-refused";
		await open("/chat/new?mode=practice");
		await pasteImage(text);
		if (text) await pasteImage("", "extra.png");
		await submit();
		await page.waitForFunction(() => document.body.textContent.includes("Fixture image model refusal"));
		const id = new URL(page.url()).pathname.split("/").at(-1);
		const count = posts.length;
		let remaining;
		if (text) {
			await page.locator('button[aria-label="Remove extra.png"]').click();
			remaining = JSON.parse(await stash(id)).imageCount;
		}
		await page.locator('button[aria-label="Remove opening.png"]').click();
		const stored = JSON.parse(await stash(id));
		await page.reload({ waitUntil: "domcontentloaded" });
		await assertDraft(text);
		const warning = await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes("didn’t carry over")), { timeout: 1500 }).then(() => true, () => false);
		assert.equal(posts.length, count);
		removals.push({ remaining, stored, warning });
	}
	mode = "accepted";

	await open("/chat/new?mode=practice");
	const beforeDelete = posts.length;
	await page.evaluate(() => { window.openingSourceDocument = true; });
	await pasteImage();
	rejectOpeningRsc = true;
	await submit();
	await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname) && !window.openingSourceDocument);
	rejectOpeningRsc = false;
	const deletePath = new URL(page.url()).pathname;
	assert.ok(rejectedRsc.includes(deletePath));
	const deleteId = deletePath.split("/").at(-1);
	assert.deepEqual(JSON.parse(await stash(deleteId)), { text: "", attempted: true, imageCount: 1 });
	await page.locator('[data-lh-sidebar-top] a[href="/"]').click();
	await page.waitForFunction(() => location.pathname === "/");
	assert.ok(await stash(deleteId), "ordinary navigation must keep the handoff");
	const row = `[data-session-id="${deleteId}"]`;
	await page.waitForSelector(row, { visible: true });
	await page.click(row);
	await page.waitForFunction(path => location.pathname === path, {}, deletePath);
	await page.click(row, { button: "right" });
	await page.locator('[data-testid="ctx-delete"]').click();
	const deleted = page.waitForResponse(response => response.request().method() === "DELETE" && new URL(response.url()).pathname === `/api/chats/${deleteId}`);
	await page.locator('[data-testid="delete-confirm"]').click();
	assert.equal((await deleted).status(), 200);
	await page.waitForFunction(() => location.pathname === "/");
	assert.equal(posts.length, beforeDelete);
	assert.deepEqual({ removals, afterDelete: await stash(deleteId) }, {
		removals: [
			{ remaining: undefined, stored: null, warning: false },
			{ remaining: 1, stored: { text: "Keep this opening text", attempted: true }, warning: false },
		],
		afterDelete: null,
	});
	checks.push("removing some or all opening images updates the stash; reload preserves remaining text without a false warning or send");
	checks.push("ordinary navigation preserves an incomplete opening; successful session delete clears it");

	mode = "image-refused";
	await open("/chat/new");
	const quotaText = "Keep this opening text";
	await pasteImage(quotaText); await submit();
	await page.waitForFunction(() => document.body.textContent.includes("Fixture image model refusal"));
	const quotaId = new URL(page.url()).pathname.split("/").at(-1);
	assert.deepEqual(JSON.parse(await stash(quotaId)), { text: quotaText, attempted: true, imageCount: 1 });
	const quotaFill = "fixture-opening-removal-quota";
	await page.evaluate(key => {
		function fits(length) {
			try { sessionStorage.setItem(key, "x".repeat(length)); return true; }
			catch (error) { if (error.name === "QuotaExceededError") return false; throw error; }
		}
		// Use Chrome's actual quota; leave less than a character of headroom.
		let low = 0, high = 8 * 1024 * 1024;
		if (fits(high)) throw new Error("fixture failed to reach the storage quota");
		while (high - low > 1) {
			const size = (low + high) >>> 1;
			if (fits(size)) low = size;
			else high = size;
		}
	}, quotaFill);
	const longerText = `${quotaText} ${"with unsaved edits ".repeat(10).trim()}`;
	const quotaPosts = posts.length;
	await fill(longerText);
	await page.locator('button[aria-label="Remove opening.png"]').click();
	await assertDraft(longerText);
	const quotaStored = JSON.parse(await stash(quotaId));
	await page.evaluate(key => sessionStorage.removeItem(key), quotaFill);
	await page.reload({ waitUntil: "domcontentloaded" });
	await assertDraft(quotaText);
	const quotaWarning = await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes("didn’t carry over")), { timeout: 1500 }).then(() => true, () => false);
	assert.deepEqual({ stored: quotaStored, warning: quotaWarning, posts: posts.length }, {
		stored: { text: quotaText, attempted: true }, warning: false, posts: quotaPosts,
	});
	checks.push("real sessionStorage quota: removal keeps the visible edit, preserves older recoverable text, and clears the image warning without replay");
	mode = "accepted";

	for (const [source, route, link] of [["/", "/chat/new", '[data-testid="new-session"]'], ["/chat/new", "/", '[data-lh-sidebar-top] a[href="/"]']]) {
		await open(source);
		const posted = posts.length;
		await page.evaluate(() => {
			const fetch = window.fetch;
			window.fetch = async (input, init) => {
				const response = await fetch(input, init);
				if (input === "/api/chats" && init?.method === "POST") {
					const { id } = await response.clone().json();
					// Simulate a success already received from the server, but
					// not delivered to the composer until after it goes away.
					await new Promise(release => { window.heldOpeningCreate = { id, release, signal: init.signal }; });
				}
				return response;
			};
		});
		await pasteImage(); await submit();
		await page.waitForFunction(() => window.heldOpeningCreate);
		await page.locator(link).click();
		await page.waitForFunction(route => location.pathname === route, {}, route);
		const { id, aborted } = await page.evaluate(() => {
			const { id, release, signal } = window.heldOpeningCreate;
			release();
			return { id, aborted: signal?.aborted };
		});
		assert.equal(aborted, true);
		assert.equal(await stash(id), null);
		assert.equal(new URL(page.url()).pathname, route);
		assert.equal(posts.length, posted);
		checks.push(`${source}: leaving during create retires the handoff even if a success arrives later`);
	}

	for (const failure of ["lost-ack", "refused", "held-post"]) {
		mode = failure;
		await open("/chat/new");
		const text = `recover interrupted ${failure}`;
		await fill(text); await submit();
		await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname));
		await page.waitForFunction(() => Object.values(sessionStorage).some(v => v.includes('"attempted":true')));
		if (failure === "held-post") {
			await page.waitForFunction(value => document.querySelector('[data-testid="user-message"]')?.textContent.includes(value), {}, text);
			await assertDraft("");
		} else await assertDraft(text);
		const count = posts.length;
		await page.reload({ waitUntil: "domcontentloaded" });
		await assertDraft(text);
		assert.equal(posts.length, count, "interrupted start must not automatically repost");
		checks.push(`${failure}: reload restored full draft, no automatic repost`);
		if (failure === "lost-ack") {
			mode = "accepted";
			await submit();
			const id = new URL(page.url()).pathname.split("/").at(-1);
			await page.waitForFunction(chat => !sessionStorage.getItem(`lh.openingPrompt.${chat}`), {}, id);
			assert.equal(posts.length, count + 1);
			assert.equal(posts.at(-1).input.text, text);
			checks.push("restored draft sent only after explicit click and cleaned up on acceptance");
		}
	}
	mode = "accepted";
	// Use a real isolated graph. Both screens exercise the same session API.
	const graph = path.join(home, "data", "graph");
	fs.mkdirSync(graph, { recursive: true });
	const createdAt = new Date().toISOString();
	const sources = ["src_network", "src_extra"];
	const nodes = Array.from({ length: 65 }, (_, i) => ({
		id: i ? "n_" + i : "synthetic_node", name: i ? "Node " + i : "Fixture", statement: i ? "Claim " + i : "Synthetic",
		createdAt, aliases: [], provenance: [{ chatId: sources[Number(i === 64)], messageId: "" }],
	}));
	fs.writeFileSync(path.join(graph, "nodes.jsonl"), nodes.map(node => JSON.stringify(node)).join("\n") + "\n");
	fs.writeFileSync(path.join(graph, "sources.json"), JSON.stringify(Object.fromEntries(sources.map(id => [id, { id, filePath: id + ".md", importedAt: createdAt }]))));
	const clickTest = id => page.locator(`[data-testid="${id}"]`).click();
	for (const route of ["/chat/new?mode=practice", "/"]) {
		await open(route);
		if (route === "/") await clickTest("home-mode-practice");
		const draft = "Graph selection retry " + route;
		await fill(draft);
		const before = creates.length;
		if (route === "/") {
			await clickTest("practice-props-chip");
		} else {
			const reads = await page.$eval('[data-testid="practice-props-chip"]', chip => {
				const fetch = window.fetch;
				let count = 0;
				window.fetch = (input, init) => {
					if (input === "/api/graph") count++;
					return fetch(input, init);
				};
				try { chip.click(); chip.click(); } finally { window.fetch = fetch; }
				return count;
			});
			assert.equal(reads, 1, "double-clicking the practice chip must share the pending graph read");
			checks.push("double-clicking the standalone picker opens a single graph snapshot");
		}
		for (const id of sources) await clickTest("cluster-checkbox-" + id);
		await page.waitForFunction(() => document.querySelector('[data-testid="chain-practice-done"]')?.disabled);
		await clickTest("chain-table-close");
		await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some(e => e.textContent.includes("Remove 1 node")));
		assert.ok(await page.$eval('[data-testid="composer"] button[type="submit"]', button => button.disabled));
		await page.focus('[data-testid="composer"] [data-file-path-input]');
		await page.keyboard.press("Enter");
		await assertDraft(draft);
		await clickTest("practice-props-chip");
		await clickTest("cluster-checkbox-src_extra");
		await clickTest("chain-practice-done");
		assert.equal(creates.length, before, "oversized selection created no session");
		if (route !== "/") {
			// A background import changes only the relationships, not the selected node text.
			fs.writeFileSync(path.join(graph, "chains.jsonl"), JSON.stringify({
				id: "arg_new", premises: ["n_1"], conclusion: "n_2", createdAt, provenance: nodes[1].provenance,
			}) + "\n");
			// Hold the stale response to exercise the pending-creation controls.
			await page.evaluate(() => {
				const fetch = window.fetch;
				window.fetch = async (input, init) => {
					const response = await fetch(input, init);
					if (input === "/api/chats" && init?.method === "POST" && response.status === 409) {
						await new Promise(release => { window.releaseSelectionConflict = release; });
					}
					return response;
				};
			});
			const refusal = page.waitForResponse(res => new URL(res.url()).pathname === "/api/chats" && res.status() === 409);
			await submit();
			await refusal;
			await page.waitForFunction(() => window.releaseSelectionConflict);
			for (const control of ["practice-props-chip", "practice-props-clear"]) {
				assert.ok(await page.$eval(`[data-testid="${control}"]`, button => button.disabled));
			}
			await page.evaluate(() => window.releaseSelectionConflict());
			await page.waitForFunction(() => document.body.innerText.includes("Reopen the picker"));
			await assertDraft(draft);
			await clickTest("practice-props-chip");
			await page.waitForSelector('[data-testid="graph-pick-review"]');
			assert.match(await page.$eval('[data-testid="graph-pick-review"]', node => node.textContent), /Node 2/);
			assert.doesNotMatch(await page.$eval('[data-testid="graph-pick-review"]', node => node.textContent), /Removed from the graph/);
			await clickTest("graph-pick-update");
			await clickTest("chain-practice-done");
			checks.push("a changed argument requires explicit review and leaves the draft intact");
		}
		const count = posts.length;
		await submit();
		await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname));
		const id = new URL(page.url()).pathname.split("/").at(-1);
		await page.waitForFunction(chat => !sessionStorage.getItem(`lh.openingPrompt.${chat}`), {}, id);
		assert.equal(posts.length, count + 1);
		assert.equal(posts.at(-1).input.text, draft);
		const { details } = JSON.parse(fs.readFileSync(path.join(home, "data", "chats", id + ".json"), "utf8")).messages[0];
		assert.equal(details.propositions.length, 64);
		assert.ok(details.chains.includes("Node 1 → Node 2"));
		checks.push(route + " retained the draft at 65 nodes and sent the adjusted 64 once");
	}
	// Marker-only session must still automatically deliver a fresh opening.
	await open("/chat/new");
	const markerId = await page.evaluate(async () => {
		const res = await fetch("/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "marker fixture", graphContext: { propositions: [{ id: "synthetic_node", name: "Fixture", statement: "Synthetic" }] } }) });
		if (!res.ok) throw new Error("Graph fixture failed: " + res.status);
		return (await res.json()).id;
	});
	assert.match(markerId, /^chat_/);
	await page.evaluate(id => sessionStorage.setItem(`lh.openingPrompt.${id}`, JSON.stringify({ text: "marker opening", attempted: false })), markerId);
	const markerCount = posts.length;
	await page.goto(`${origin}/chat/${markerId}`, { waitUntil: "domcontentloaded" });
	await page.waitForFunction(id => !sessionStorage.getItem(`lh.openingPrompt.${id}`), {}, markerId);
	assert.equal(posts.length, markerCount + 1);
	assert.equal(posts.at(-1).input.text, "marker opening");
	checks.push("graph-marker-only record still receives opening text");
	// A real persisted user prevents delivery and cleans a stale copy on mount.
	const chatFile = path.join(home, "data", "chats", `${markerId}.json`);
	const record = JSON.parse(fs.readFileSync(chatFile, "utf8"));
	record.messages.push({ id: "confirmed_fixture", role: "user", content: "already received", timestamp: Date.now() });
	fs.writeFileSync(chatFile, JSON.stringify(record));
	await page.evaluate(id => sessionStorage.setItem(`lh.openingPrompt.${id}`, JSON.stringify({ text: "stale opening", attempted: true })), markerId);
	const completedCount = posts.length;
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForFunction(id => !sessionStorage.getItem(`lh.openingPrompt.${id}`), {}, markerId);
	assert.equal(posts.length, completedCount);
	checks.push("persisted real conversation removed stale stash without reposting");
	await open("/chat/new");
	const legacyId = await page.evaluate(async () => {
		const response = await fetch("/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "legacy fixture" }) });
		return (await response.json()).id;
	});
	const legacyCount = posts.length;
	await page.goto(`${origin}/chat/${legacyId}?prompt=${encodeURIComponent("legacy opening")}`, { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.body.innerText.includes("legacy opening"));
	await page.waitForFunction(id => !sessionStorage.getItem(`lh.openingPrompt.${id}`), {}, legacyId);
	assert.equal(posts.length, legacyCount + 1);
	assert.equal(posts.at(-1).input.text, "legacy opening");
	checks.push("legacy short ?prompt link still sends its complete opening message");

	const ime = await page.createCDPSession();
	const composer = '[data-testid="composer"] [contenteditable=true]';
	const imeText = "日本語";
	async function startComposition() {
		await page.focus(composer);
		await page.$eval(composer, el => getSelection().collapse(el, el.childNodes.length));
		await ime.send("Input.imeSetComposition", { text: imeText, selectionStart: imeText.length, selectionEnd: imeText.length });
	}
	for (const status of [400, 503]) {
		await open(`/chat/${markerId}`);
		mode = "held-post";
		const beforeImePosts = posts.length;
		const outgoing = "Original outgoing draft.";
		const newer = "Newer draft prefix ";
		await fill(outgoing);
		await submit();
		await page.waitForFunction(value => [...document.querySelectorAll('[data-testid="user-message"]')].some(row => row.textContent.includes(value)), {}, outgoing);
		await assertDraft("");
		await fill(newer);
		await startComposition();
		await assertDraft(newer + imeText);
		const heldTurn = held.findIndex(request => new URL(request.url()).pathname === "/api/chat");
		assert.notEqual(heldTurn, -1, "the learner POST is held separately from any stream");
		const body = status === 503 ? JSON.stringify({ code: "models_not_configured", missing: ["strong"] }) : "Fixture refusal during composition.";
		const reconciled = status === 503 ? page.waitForResponse(`${origin}/api/chats/${markerId}`) : null;
		await held.splice(heldTurn, 1)[0].respond({ status, body });
		if (reconciled) {
			await reconciled;
			await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			assert.equal(await page.$('[data-testid="setup-dialog"]'), null, "setup must not steal focus while Chrome is composing");
		} else await page.waitForFunction(() => document.body.textContent.includes("Fixture refusal during composition."));
		await assertDraft(newer + imeText);
		await ime.send("Input.insertText", { text: imeText });
		await assertDraft(`${outgoing}\n\n${newer}${imeText}`);
		if (status === 503) await page.waitForSelector('[data-testid="setup-dialog"]');
		assert.equal(posts.length, beforeImePosts + 1);
		checks.push(`${status} refusal waits for Chrome's active composition before restoring text above the entire newer draft`);
	}

	await open(`/chat/${markerId}`);
	await page.evaluate(() => {
		const read = FileReader.prototype.readAsDataURL;
		FileReader.prototype.readAsDataURL = function(file) {
			window.releaseComposerFile = () => read.call(this, file);
		};
	});
	const slow = "A draft with a slow attachment.";
	await fill(slow);
	await pasteImage();
	await submit();
	await page.waitForFunction(() => window.releaseComposerFile);
	await startComposition();
	await assertDraft(slow + imeText);
	await page.evaluate(() => window.releaseComposerFile());
	await page.waitForFunction(value => [...document.querySelectorAll('[data-testid="user-message"]')].some(row => row.textContent.includes(value)), {}, slow);
	await page.waitForFunction(() => !document.querySelector('[data-testid="pending-images"] img'));
	await ime.send("Input.insertText", { text: imeText });
	await assertDraft(slow + imeText);
	assert.equal(posts.at(-1).input.text, slow);
	await ime.detach();
	checks.push("a preview after slow preparation clears its attachment without resetting a newer composition");
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({ checks, pageErrors: errors, isolation: "synthetic catalog/POST+streams; empty auth; no providers", origin }, null, 2));
} catch (err) {
	console.error(err);
	console.error(JSON.stringify({ checks, errors, url: page?.url(), dom: await page?.evaluate(() => ({ inputs: [...document.querySelectorAll('[data-file-path-input]')].map(e => ({ length: [...e.childNodes].map(n => n.nodeType === 1 ? n.getAttribute('data-file-path-source') ?? n.textContent : n.textContent).join('').length, placeholder: e.getAttribute('data-placeholder') })), buttons: [...document.querySelectorAll('button[aria-label="Send"], button[aria-label="Start session"]')].map(e => ({ disabled: e.disabled, label: e.getAttribute('aria-label') })), alerts: [...document.querySelectorAll('[role="alert"]')].map(e => e.textContent), failStorage: window.failOpeningStorage, text: document.body.innerText.slice(-1200) })).catch(() => null) }, null, 2));
	console.error(logs); process.exitCode = 1;
} finally {
	await browser?.close();
	const exited = once(server, "exit");
	server.kill("SIGTERM");
	const killTimer = setTimeout(() => server.kill("SIGKILL"), 5000); killTimer.unref();
	await exited; clearTimeout(killTimer);
	fs.rmSync(home, { recursive: true, force: true });
}

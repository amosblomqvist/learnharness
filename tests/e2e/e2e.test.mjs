/** Feature safety net: boots the built standalone server (dist-server) with a
 * throwaway HOME / data dir / empty auth file, then
 *   1. drives a real headless Chromium through every page and settings section,
 *   2. sweeps every API route (GET non-5xx; mutating verbs with bad bodies 4xx).
 * Build first (`npm run test:e2e` does); needs Chromium/Chrome (LH_TEST_CHROME).
 * No model calls: nothing here sends a chat turn. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import puppeteer from "puppeteer-core";
import { apiRoutes, corePluginIds, ROOT, settingsSections } from "./manifest.mjs";

const STANDALONE = path.join(ROOT, "dist-server", "standalone");
const GOLDEN = path.join(ROOT, "tests", "fixtures", "golden-data");
const CHATS = { teach: "chat_mv27rrra_feff23b6", practice: "chat_mv293wv5_10656952" };

const BROWSERS = [
	process.env.LH_TEST_CHROME,
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/google-chrome",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const browserPath = BROWSERS.find((file) => fs.existsSync(file));

let home,
	origin,
	server,
	serverLog = "",
	browser,
	page;
const problems = [];
// Expected noise on a fresh, keyless profile: no favicon is served, and dictation has no STT key.
const BENIGN = /\/favicon\.ico$|\/api\/stt\/token$/;

const freePort = () =>
	new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
	});

async function api(route, init = {}) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15_000);
	try {
		const response = await fetch(origin + route, { ...init, signal: controller.signal });
		await response.body?.cancel(); // streaming routes (SSE) never end on their own
		return response.status;
	} finally {
		clearTimeout(timer);
	}
}

before(async () => {
	assert.ok(
		fs.existsSync(path.join(STANDALONE, "server.mjs")),
		"dist-server missing: run `npm run build && node scripts/build-server.mjs` (or `npm run test:e2e`)",
	);
	assert.ok(browserPath, "no Chrome/Chromium found: set LH_TEST_CHROME");
	home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e2e-"));
	const data = path.join(home, "data");
	fs.cpSync(GOLDEN, data, { recursive: true });
	fs.rmSync(path.join(data, "README.md"), { force: true });
	fs.writeFileSync(path.join(home, "auth.json"), "{}\n");
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) =>
				!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) &&
				!/^(AWS_|GOOGLE_|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_)/.test(key) &&
				!["NODE_OPTIONS", "NODE_PATH", "LH_DEV_URL", "ELECTRON_RUN_AS_NODE"].includes(key),
		),
	);
	server = spawn(process.execPath, ["server.mjs"], {
		cwd: STANDALONE,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...env,
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			XDG_CACHE_HOME: path.join(home, "cache"),
			NODE_ENV: "production",
			PORT: String(port),
			LH_HOST: "127.0.0.1",
			LH_DATA_DIR: data,
			LH_AUTH_FILE: path.join(home, "auth.json"),
			LH_IGNORE_ENV_KEYS: "1",
		},
	});
	const keep = (chunk) => {
		serverLog = (serverLog + chunk).slice(-8000);
	};
	server.stdout.on("data", keep);
	server.stderr.on("data", keep);
	const exited = new Promise((_, reject) =>
		server.once("exit", (code) => reject(new Error(`server exited early (${code})\n${serverLog}`))),
	);
	const ready = (async () => {
		for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
			try {
				if ((await fetch(origin)).status === 200) return;
			} catch {
				/* not listening yet */
			}
			await new Promise((r) => setTimeout(r, 100));
		}
		throw new Error(`server not ready within 60 s\n${serverLog}`);
	})();
	await Promise.race([ready, exited]);
	// Core plugins ship disabled; enable them so their views and settings exist.
	for (const id of corePluginIds()) {
		const response = await fetch(`${origin}/api/plugins/${id}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ enabled: true }),
		});
		assert.equal(response.status, 200, `enable core plugin ${id}`);
	}
	browser = await puppeteer.launch({
		executablePath: browserPath,
		headless: true,
		userDataDir: path.join(home, "browser"),
		args: [
			"--no-sandbox",
			"--disable-gpu",
			"--disable-background-networking",
			"--disable-sync",
			"--no-first-run",
			"--disable-default-apps",
			"--window-size=1280,900",
		],
		defaultViewport: { width: 1280, height: 900 },
	});
});

/** A fresh tab per visit: pages hold streaming connections (SSE) open, and
 * leaving them would starve the browser's per-host connection pool. */
async function freshPage() {
	await page?.close().catch(() => {});
	page = await browser.newPage();
	page.setDefaultTimeout(30_000); // waits return as soon as the marker appears; the cap only matters on a loaded host
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (message) => {
		if (message.type() === "error" && !BENIGN.test(message.location().url ?? ""))
			problems.push(`console.error: ${message.text()} ${message.location().url ?? ""}`);
	});
	page.on("response", (response) => {
		if (response.status() >= 500 && !BENIGN.test(response.url())) problems.push(`HTTP ${response.status()}: ${response.url()}`);
	});
	page.on("requestfailed", (request) => {
		if (request.failure()?.errorText !== "net::ERR_ABORTED")
			problems.push(`request failed: ${request.url()} ${request.failure()?.errorText}`);
	});
}

after(async () => {
	await browser?.close().catch(() => {});
	if (server && server.exitCode === null) {
		const gone = new Promise((resolve) => server.once("exit", resolve));
		server.kill("SIGTERM");
		const timer = setTimeout(() => server.kill("SIGKILL"), 3000);
		await gone;
		clearTimeout(timer);
	}
	if (home) fs.rmSync(home, { recursive: true, force: true });
});

/** Visit a path, wait for its stable marker, and fail on any logged problem. */
async function visit(route, marker) {
	await freshPage();
	problems.length = 0;
	try {
		await page.goto(origin + route, { waitUntil: "domcontentloaded" });
		if (marker.startsWith("text:")) {
			await page.waitForFunction((text) => document.body.innerText.toLowerCase().includes(text.toLowerCase()), {}, marker.slice(5));
		} else await page.waitForSelector(marker);
	} catch (error) {
		const seen = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(-400)).catch(() => "(page unreadable)");
		throw new Error(`${route}: ${error.message}\npage text: ${seen}\nlogged problems: ${JSON.stringify(problems)}`);
	}
	assert.deepEqual(problems, [], `${route}: errors while rendering`);
}

test("browser: pages render without errors", async (t) => {
	const pages = [
		["home (graph)", "/", "canvas"],
		["new session", "/chat/new", '[data-placeholder="What do you want to learn?"]'],
		["new practice session", "/chat/new?mode=practice", '[data-placeholder="What do you want to practice?"]'],
		["seeded teach chat", `/chat/${CHATS.teach}`, '[data-testid="user-message"]'],
		["seeded practice chat", `/chat/${CHATS.practice}`, '[data-testid="user-message"]'],
		["plugin view (flashcards/library)", "/plugins/flashcards/library", "[data-plugin-view-scroll] > *:not([role])"],
		["404", "/definitely/not/a/page", "text:This page could not be found."],
	];
	for (const [name, route, marker] of pages) await t.test(name, () => visit(route, marker));
	await t.test("plugin view title", async () => {
		await visit("/plugins/flashcards/library", "[data-plugin-chrome-title]");
		assert.equal(await page.$eval("[data-plugin-chrome-title]", (el) => el.textContent), "Flashcards");
	});
});

test("browser: Home and both drafts share one aligned prompt input", async () => {
	const editor = '[data-slot="input-group"] [data-slot="input-group-control"]';
	for (const route of ["/", "/chat/new", "/chat/new?mode=practice"]) {
		await visit(route, editor);
		await page.evaluate(() => document.fonts.ready);
		assert.deepEqual(
			await page.$eval(editor, (el) => {
				const send = el.closest("form").querySelector("button[type=submit]");
				const center = (element) => element.getBoundingClientRect().top + element.offsetHeight / 2;
				return [getComputedStyle(el).fontSize, center(el) - center(send), send.disabled];
			}),
			["14px", 0, true],
		);
		await page.click(editor);
		await page.keyboard.type("First");
		await page.keyboard.down("Shift");
		await page.keyboard.press("Enter");
		await page.keyboard.up("Shift");
		await page.keyboard.type("Second");
		assert.match(await page.$eval(editor, (el) => el.innerText), /First\n+Second/);
		assert.equal(await page.$eval(editor, (el) => el.closest("form").querySelector("button[type=submit]").disabled), false);
		assert.deepEqual(problems, []);
	}
});

test("browser: grouped graph actions open the file menu and chain table", async () => {
	const group = '[data-slot="button-group"][aria-label="Knowledge graph actions"]';
	await visit("/", group);
	assert.deepEqual(await page.$$eval(group + " button", (buttons) => buttons.map((el) => el.dataset.testid)), [
		"open-chain-table",
		"import-notes",
	]);
	await page.click('[data-testid="import-notes"]');
	await page.waitForSelector('[role="menuitem"]');
	await page.keyboard.press("Escape");
	await page.click('[data-testid="open-chain-table"]');
	await page.waitForSelector('[data-testid="chain-table-close"]');
	await page.click('[data-testid="chain-table-close"]');
	assert.deepEqual(problems, []);
});

test("browser: unfiled threads have a single inset and the session header stays compact", async () => {
	const row = `[data-session-id="${CHATS.teach}"]`;
	await visit(`/chat/${CHATS.teach}`, '[data-testid="user-message"]');
	await page.waitForSelector(row);
	assert.deepEqual(
		await page.$eval(".lh-session-header", (el) => {
			const body = el.parentElement.querySelector(".lh-session-body");
			return [
				el.offsetHeight,
				getComputedStyle(el).borderBottomWidth,
				body.getBoundingClientRect().top,
				getComputedStyle(el, "::before").backgroundImage.includes("linear-gradient"),
			];
		}),
		[44, "0px", 0, true],
	);
	assert.deepEqual(
		await page.$eval(row, (el) => {
			const title = el.querySelector("span");
			return [
				title.getBoundingClientRect().left - el.closest("section").getBoundingClientRect().left,
				getComputedStyle(title).fontSize,
				Boolean(el.title),
				el.getAttribute("aria-label") === el.title,
			];
		}),
		[12, "14px", true, true],
	);
	assert.deepEqual(
		await page.$eval("[data-plugin-chrome-title]", (el) => {
			const style = getComputedStyle(el);
			return [style.fontSize, style.fontWeight];
		}),
		["14px", "600"],
	);
	for (const name of ["plan-chip", "coverage-ring", "phase-chip", "dictation-toggle"]) {
		assert.equal(await page.$(`[data-testid="${name}"]`), null, name);
	}
});

test("browser: sidebar actions keep setup separate from the composer and preserve drafts", async () => {
	const provider = 'aside [data-testid="setup-cta-keys"]';
	const field = '[data-slot="input-group-control"]';
	await visit("/chat/new", provider);
	assert.equal(await page.$$eval('[data-testid="setup-cta-keys"]', (buttons) => buttons.length), 1);
	assert.ok(
		await page.$eval(
			provider,
			(el) => el.getBoundingClientRect().bottom <= document.querySelector('[data-testid="settings-entry"]').getBoundingClientRect().top,
		),
	);
	assert.ok(
		await page.$eval(
			'[aria-label="Search sessions"]',
			(el) => el.getBoundingClientRect().top >= document.querySelector('[aria-label="Close sidebar"]').getBoundingClientRect().bottom,
		),
	);
	for (const section of ["teach", "practice"]) {
		const selector = '[aria-controls="threads-' + section + '"]';
		assert.ok(await page.$eval(selector, (el) => el.firstChild.nodeType === Node.TEXT_NODE && el.lastElementChild.matches("svg")));
		await page.hover(selector);
		assert.equal(await page.$eval(selector, (el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
	}
	await page.click(field);
	await page.keyboard.type("Keep my draft");
	await page.click(provider);
	await page.waitForSelector('[data-testid="setup-dialog"]', { visible: true });
	await page.keyboard.press("Escape");
	await page.waitForSelector('[data-testid="setup-dialog"]', { hidden: true });
	assert.equal(await page.$eval(field, (el) => el.innerText), "Keep my draft");
	assert.deepEqual(problems, []);
});

test("browser: sidebar groups sessions, remembers folds and searches across modes", async () => {
	const teach = '[aria-controls="threads-teach"]';
	const practice = '[aria-controls="threads-practice"]';
	const row = (mode) => `#threads-${mode} [data-session-id="${CHATS[mode]}"]`;
	const search = '[data-testid="session-search"]';
	await visit("/", row("teach"));
	await page.waitForSelector(row("practice"), { visible: true });
	assert.equal(await page.$(search), null);
	assert.equal(await page.$('[data-testid="session-kind-filter"]'), null);
	assert.equal(await page.$(`#threads-teach [data-session-id="${CHATS.practice}"]`), null);
	await page.click(teach);
	await page.waitForSelector(row("teach"), { hidden: true });
	await visit("/", row("practice"));
	assert.equal(await page.$eval(teach, (el) => el.getAttribute("aria-expanded")), "false");
	assert.equal(await page.$eval(practice, (el) => el.getAttribute("aria-expanded")), "true");
	await page.click('button[aria-label="Search sessions"]');
	await page.waitForSelector(search + ":focus");
	await page.keyboard.type("test session");
	await page.waitForSelector(row("teach"), { visible: true });
	await page.waitForSelector(row("practice"), { visible: true });
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await page.waitForSelector('#threads-practice [data-testid="session-row-kbd"]');
	await page.keyboard.press("Escape");
	await page.waitForSelector(search, { hidden: true });
	assert.equal(await page.$eval(teach, (el) => el.getAttribute("aria-expanded")), "false");
	await page.click(teach);
	await page.keyboard.down("Control");
	await page.keyboard.down("Shift");
	await page.keyboard.press("f");
	await page.keyboard.up("Shift");
	await page.keyboard.up("Control");
	await page.waitForSelector(search + ":focus");
	assert.equal(await page.$eval(search, (el) => el.value), "");
	await page.keyboard.type("ask a few questions");
	await page.keyboard.press("Enter");
	await page.waitForFunction((id) => location.pathname === "/chat/" + id, {}, CHATS.practice);
	await page.click('button[aria-label="Search sessions"]');
	await page.click('[data-testid="new-session"]');
	await page.waitForSelector('[data-placeholder="What do you want to learn?"]');
	await page.click('[data-testid="new-session-practice"]');
	await page.waitForSelector('[data-placeholder="What do you want to practice?"]');
	assert.deepEqual(problems, []);
});

test("browser: a shared folder keeps each mode’s sessions separate on drag and rename", async () => {
	await visit("/", '[data-testid="sidebar-add-folder"]');
	await page.click('[data-testid="sidebar-add-folder"]');
	await page.waitForSelector('[data-testid="sidebar-new-folder-row"] input:focus');
	await page.keyboard.type("Shared topics");
	await page.keyboard.press("Enter");
	const folder = '[aria-label="Expand folder Shared topics"]';
	await page.waitForSelector("#threads-teach " + folder);
	await page.waitForSelector("#threads-practice " + folder);
	const dragToFolder = async (mode) => {
		const source = await page.waitForSelector(`[data-source-drag-row="${CHATS[mode]}"]`);
		const target = await page.waitForSelector("#threads-teach " + folder);
		const start = await source.clickablePoint();
		const end = await target.clickablePoint();
		await page.mouse.move(start.x, start.y);
		await page.mouse.down();
		await page.mouse.move(end.x, end.y, { steps: 12 });
		await page.mouse.up();
		await page.waitForSelector(`[data-session-id="${CHATS[mode]}"]`, { hidden: true });
	};
	await dragToFolder("teach");
	await dragToFolder("practice");
	await page.click("#threads-practice " + folder);
	for (const mode of ["teach", "practice"]) {
		const rows = `#threads-${mode} [data-testid^="sidebar-folder-branch-"] [data-session-id]`;
		await page.waitForSelector(rows);
		assert.deepEqual(await page.$$eval(rows, (els) => els.map((el) => el.dataset.sessionId)), [CHATS[mode]]);
	}
	await page.click('#threads-practice [aria-label="Collapse folder Shared topics"]', { button: "right" });
	await page.waitForSelector('[data-testid="folder-ctx-rename"]');
	await page.click('[data-testid="folder-ctx-rename"]');
	await page.waitForSelector("#threads-practice input:focus");
	assert.equal(await page.$("#threads-teach input"), null);
	await page.keyboard.type("Shared folder");
	await page.keyboard.press("Enter");
	for (const mode of ["teach", "practice"]) await page.waitForSelector(`#threads-${mode} [aria-label="Collapse folder Shared folder"]`);
	assert.deepEqual(problems, []);
});

test("browser: settings dialog opens with mod+, and every section renders", async () => {
	await visit("/chat/new", '[data-placeholder="What do you want to learn?"]');
	problems.length = 0;
	await page.keyboard.down("Control");
	await page.keyboard.press(",");
	await page.keyboard.up("Control");
	await page.waitForSelector('[data-testid="settings-dialog"]');
	const navIds = await page.$$eval('[data-testid^="settings-nav-"]', (els) =>
		els.map((el) => el.getAttribute("data-testid").slice("settings-nav-".length)),
	);
	for (const id of settingsSections()) assert.ok(navIds.includes(id), `settings section "${id}" missing from the nav (have ${navIds})`);
	for (const id of corePluginIds()) {
		// A plugin only gets its own section when it contributes settings; require the core ones the app lists today.
		if (["flashcards", "drawing-pad"].includes(id)) assert.ok(navIds.includes(`plugin:${id}`), `plugin settings section for ${id} missing`);
	}
	for (const id of navIds) {
		await page.click(`[data-testid="settings-nav-${id}"]`);
		if (settingsSections().includes(id)) await page.waitForSelector(`[data-testid="section-${id}"]`);
		else await page.waitForFunction(() => document.querySelector('[data-testid="settings-content"]')?.textContent?.trim());
		assert.equal(await page.$('[data-testid="settings-error"]'), null, `settings section ${id} shows an error`);
	}
	assert.deepEqual(problems, [], "errors while browsing settings");
	await page.keyboard.press("Escape");
	await page.waitForSelector('[data-testid="settings-dialog"]', { hidden: true });
});

test("browser: question text follows reading size, options have no dividers and answers grow", async () => {
	// Replay the teaching fixture up to its first multiple-choice prompt.
	const chat = JSON.parse(fs.readFileSync(path.join(GOLDEN, "chats", CHATS.teach + ".json"), "utf8"));
	const end = chat.messages.findIndex((m) => m.toolName === "ask_user_question");
	assert.ok(end > 0);
	chat.id = "chat_question_01234567";
	chat.messages = chat.messages.slice(0, end);
	fs.writeFileSync(path.join(home, "data", "chats", chat.id + ".json"), JSON.stringify(chat));
	await visit("/chat/" + chat.id, "[data-question-options]");
	const metrics = await page.evaluate(() => {
		const question = document.querySelector("[data-question-part] .lh-prose");
		const option = document.querySelector('[data-kbdrow="0"]');
		const sizes = () =>
			[question, option.querySelector(".lh-prose"), document.querySelector("[data-testid=thinking-field] [data-file-path-input]")].map(
				(el) => getComputedStyle(el).fontSize,
			);
		const defaults = sizes();
		document.documentElement.style.setProperty("--lh-prose-size", "20px");
		return {
			defaults,
			enlarged: sizes(),
			weight: getComputedStyle(question).fontWeight,
			dividers: [option, option.parentElement, document.querySelector("[data-testid=question-dock] form")].flatMap((el) => [
				getComputedStyle(el).borderTopWidth,
				getComputedStyle(el).borderBottomWidth,
			]),
		};
	});
	assert.deepEqual(metrics.defaults, ["14px", "14px", "14px"]);
	assert.deepEqual(metrics.enlarged, ["18px", "18px", "18px"]);
	assert.equal(metrics.weight, "400");
	assert.deepEqual(metrics.dividers, Array(6).fill("0px"));
	const editor = '[data-testid="thinking-field"] [data-file-path-input]';
	const height = () => page.$eval(editor, (el) => el.offsetHeight);
	await page.click(editor);
	const single = await height();
	await page.keyboard.type("First");
	await page.keyboard.down("Shift");
	await page.keyboard.press("Enter");
	await page.keyboard.up("Shift");
	await page.keyboard.type("Second");
	assert.ok((await height()) > single);
	await page.keyboard.down("Control");
	await page.keyboard.press("a");
	await page.keyboard.up("Control");
	await page.keyboard.press("Backspace");
	assert.equal(await height(), single);
	assert.deepEqual(problems, []);
});

test("browser: chat separates sections with whitespace and keeps paragraph and message gaps distinct", async () => {
	const chat = JSON.parse(fs.readFileSync(path.join(GOLDEN, "chats", CHATS.teach + ".json"), "utf8"));
	chat.id = "chat_spacing_01234567";
	chat.messages = [chat.messages[0], chat.messages.at(-1)];
	chat.messages[1].content = [
		{
			type: "text",
			text: "First paragraph.\n\nSecond paragraph.\n\n## Next section\n\nBody.\n\n---\n\n## Another section\n\nMore text.\n\n---\n\nLast paragraph.",
		},
	];
	chat.messages.push({ ...chat.messages[1], id: "next-step", content: [{ type: "text", text: "Next step." }] });
	fs.writeFileSync(path.join(home, "data", "chats", chat.id + ".json"), JSON.stringify(chat));
	await visit("/chat/" + chat.id, ".lh-source-passage h2 + p");
	const metrics = await page.evaluate(() => {
		const user = document.querySelector('[data-testid="user-message"]');
		const [prose, nextStep] = document.querySelectorAll(".lh-source-passage .lh-prose");
		const [first, second, heading, body, rule, next, more, anotherRule, last] = prose.children;
		const gap = (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
		const lines = [user.querySelector(".lh-prose"), first].map((el) => getComputedStyle(el).lineHeight);
		const gaps = [
			gap(first, second),
			gap(second, heading),
			gap(heading, body),
			gap(user, user.nextElementSibling),
			gap(body, next),
			gap(more, last),
			gap(last, nextStep),
		];
		const rules = [rule, anotherRule].map((el) => getComputedStyle(el).display);
		const separators = document.querySelectorAll("[data-session-messages] [data-slot=separator]").length;
		document.documentElement.style.setProperty("--lh-prose-size", "20px");
		return { lines, gaps, rules, separators, enlarged: getComputedStyle(first).lineHeight };
	});
	assert.deepEqual(metrics, {
		lines: ["27px", "27px"],
		gaps: [24, 64, 16, 48, 64, 64, 64],
		rules: ["none", "none"],
		separators: 0,
		enlarged: "33.75px",
	});
});

test("browser: lesson text aligns with the composer by default and wider choices survive reload", async () => {
	const route = `/chat/${CHATS.teach}`;
	const column = "[data-session-messages]";
	await visit(route, column);
	const width = () => page.$eval(column, (el) => el.getBoundingClientRect().width);
	const initial = await width();
	assert.equal(initial, 752); // 704px of text plus the transcript's two 24px gutters
	assert.equal(
		await page.$eval(column, (el) => {
			const rect = el.getBoundingClientRect();
			const body = el.closest(".lh-session-body").getBoundingClientRect();
			return rect.left - body.left === body.right - rect.right;
		}),
		true,
	);
	const choose = async (key) => {
		await page.click('[data-testid="settings-entry"]');
		await page.waitForSelector('[data-testid="settings-nav-appearance"]');
		await page.click('[data-testid="settings-nav-appearance"]');
		const slider = '[data-testid="input-transcript-width"]';
		await page.waitForSelector(slider);
		await page.focus(slider);
		const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings/appearance") && r.request().method() === "PUT");
		await page.keyboard.press(key);
		assert.ok((await saved).ok());
		await visit(route, column);
	};
	await choose("ArrowRight");
	assert.equal(await width(), initial + 32);
	await choose("End");
	assert.equal(await page.$eval(column, (el) => getComputedStyle(el).maxWidth), "none");
	assert.ok((await width()) > initial + 32);
	await choose("Home");
	assert.equal(await width(), initial);
});

test("browser: composer model and effort save to the draft default or the open session", async () => {
	// Expose bundled models in this keyless tab. All record reads, validation,
	// clamping and writes still use the real isolated server.
	const models = ["anthropic", "openai"].flatMap((provider) =>
		getBuiltinModels(provider)
			.filter((m) => ["claude-sonnet-4-6", "gpt-5.4", "gpt-5.4-mini", "gpt-6.3-astra"].includes(m.id))
			.map((m) => ({ ...m, supportedLevels: getSupportedThinkingLevels(m) })),
	);
	// Two providers may advertise the same model ID. Favoriting one must
	// never pin or select the other.
	models.push({ ...models.find((m) => m.id === "gpt-5.4-mini"), provider: "chatgpt" });
	await freshPage();
	problems.length = 0;
	await page.evaluateOnNewDocument((entries) => {
		const request = window.fetch;
		window.fetch = async (...args) => {
			const res = await request(...args);
			if (args[0] !== "/api/models") return res;
			return Response.json({ ...(await res.json()), models: entries });
		};
	}, models);
	const trigger = '[data-testid="stats-model"]';
	const field = '[data-testid="model-search"]';
	const selected = (value) => page.waitForSelector(`[data-effort-level="${value}"][aria-checked="true"]`);
	const press = (key) => page.keyboard.press(key);
	const read = async (route) => (await (await fetch(origin + route)).json()).settings;
	const before = (await read("/api/settings")).models;
	await page.goto(origin + "/");
	await page.waitForSelector(trigger);
	await page.keyboard.down("Control");
	await press("k");
	await page.keyboard.up("Control");
	await page.waitForSelector(field + ":focus");
	await page.type(field, "gpt");
	await press("ArrowDown");
	await press("Enter");
	await page.waitForSelector('[data-effort-level="low"]:focus');
	await press("ArrowDown");
	await press("Enter");
	await selected("medium");
	await press("ArrowLeft");
	assert.ok(await page.$(field + ":focus"));
	const saved = (await read("/api/settings")).models;
	assert.deepEqual(saved.strong.model, { provider: "openai", id: "gpt-5.4-mini" });
	assert.equal(saved.strong.thinkingLevel, "medium");
	assert.deepEqual(saved.cheap, before.cheap);
	assert.deepEqual(saved.vision, before.vision);
	await press("Tab");
	await press("Enter");
	await page.waitForSelector('[data-provider="openai"][aria-selected="true"] + button[aria-pressed="true"]');
	assert.ok(await page.$('[data-provider="chatgpt"][aria-selected="false"] + button[aria-pressed="false"]'));
	await press("Escape");
	await page.waitForSelector(field, { hidden: true });
	for (const id of Object.values(CHATS)) {
		await page.goto(origin + "/chat/" + id);
		await page.waitForSelector(trigger);
		await page.click(trigger);
		await page.waitForSelector(field + ":focus");
		await page.click('button[aria-label="Favorites"]');
		await page.waitForSelector('[data-testid="model-option-gpt-5_4-mini"][data-provider="openai"]');
		assert.equal(await page.$$eval('[data-testid="model-list"] [role="option"]', (els) => els.length), 1);
		await page.click('[data-testid="model-option-gpt-5_4-mini"]');
		await selected("low");
		await page.keyboard.down("Shift");
		await press("Tab");
		await page.keyboard.up("Shift");
		await selected("medium");
		await page.click('[data-effort-level="xhigh"]');
		await selected("xhigh");
		await page.click('button[aria-label="Anthropic"]');
		await page.click('[data-testid="model-option-claude-sonnet-4-6"]');
		await page.waitForSelector('[data-effort-level="high"][aria-checked="true"], [data-effort-level="max"][aria-checked="true"]');
		assert.equal(await page.$('[data-effort-level="xhigh"]'), null);
		const session = await read("/api/chats/" + id);
		assert.deepEqual(session.model, { provider: "anthropic", id: "claude-sonnet-4-6" });
		assert.equal(await page.$eval('[role="radio"][aria-checked="true"]', (el) => el.dataset.effortLevel), session.thinkingLevel);
		assert.deepEqual((await read("/api/settings")).models, saved);
		await page.type(field, "astra");
		await page.waitForSelector('[data-testid="model-option-gpt-6_3-astra"]');
		await press("Enter");
		await page.waitForSelector('[data-testid="model-option-gpt-6_3-astra"][aria-selected="true"]');
		assert.deepEqual((await read("/api/chats/" + id)).model, { provider: "openai", id: "gpt-6.3-astra" });
		await page.mouse.click(10, 10);
		await page.waitForSelector(field, { hidden: true });
	}
	assert.deepEqual(problems, []);
});

// ---- API sweep (after the browser tests: it mutates the throwaway data dir) ----
const fill = (pattern) => pattern.replace(/\[\.\.\.[^\]]+\]/g, "e2e/x").replace(/\[[^\]]+\]/g, "e2e-missing");
const routes = apiRoutes();

// 503 = "no speech-to-text key configured", the correct answer on a keyless profile.
const EXPECTED_STATUS = { "/api/stt/token": 503 };

test("api: every GET route answers non-5xx", async (t) => {
	for (const route of routes.filter((r) => r.methods.includes("GET"))) {
		await t.test(`GET ${route.pattern}`, async () => {
			const status = await api(fill(route.pattern));
			assert.ok(status > 0 && (status < 500 || status === EXPECTED_STATUS[route.pattern]), `GET ${route.pattern} -> ${status}`);
		});
	}
});

// Routes that deliberately accept an empty body (create with defaults, refresh, no-op write): they must still not 5xx.
const TOLERANT = new Set(["POST /api/chats", "POST /api/models", "PUT /api/graph/positions", "PUT /api/graph/render-settings"]);

test("api: mutating routes reject an empty or invalid body with 4xx, never 5xx", async (t) => {
	for (const route of routes) {
		for (const method of route.methods.filter((m) => m !== "GET")) {
			for (const [label, body] of [
				["empty object", "{}"],
				["malformed json", "{"],
			]) {
				await t.test(`${method} ${route.pattern} (${label})`, async () => {
					const status = await api(fill(route.pattern), { method, headers: { "Content-Type": "application/json" }, body });
					const tolerant = TOLERANT.has(`${method} ${route.pattern}`);
					assert.ok(status < 500 && (tolerant || status >= 400), `${method} ${route.pattern} (${label}) -> ${status}`);
				});
			}
		}
	}
});

test("api: server survived the sweep", async () => {
	assert.equal(await api("/api/graph"), 200);
	assert.equal(server.exitCode, null, serverLog);
});

test("browser: shared board retains the draft and split without replacing the lesson", async () => {
	await visit(`/chat/${CHATS.teach}`, '[data-testid="user-message"]');
	const panel = '[aria-label="Exercise board"]';
	const click = async (label) => page.click(`[aria-label="${label}"]`);
	await click("Toggle exercise board");
	await page.waitForSelector(panel);
	await page.click(`${panel} .grid button`);
	await page.waitForSelector(".board-node");
	await page.select('[aria-label="Object type"]', "Database");
	await click("Add object");
	await page.waitForFunction(() => document.querySelectorAll(".board-node").length === 3);
	const width = () => page.$eval('[aria-label="Exercise board"]', (el) => el.clientWidth);
	const split = await width();
	await click("Expand board");
	assert.ok((await width()) > split);
	await click("Restore split");
	assert.equal(await width(), split);
	await page.reload();
	await page.waitForSelector(".board-node");
	assert.equal((await page.$$(".board-node")).length, 3);
	await click("Choose exercise");
	await page.click(`${panel} .grid button:last-child`);
	await page.waitForFunction(() => document.querySelector(".board-node")?.textContent.includes("Claim"));
	await click("Close board");
	assert.ok(await page.$('[data-testid="user-message"]'));
	assert.deepEqual(problems, []);
});

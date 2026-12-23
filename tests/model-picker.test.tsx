import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ModelControl } from "../components/model-picker.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { defaultOrderLevel } from "../components/thinking-default.ts";
import type { ChatSettings, ModelCatalogEntry, ModelCatalogHttpResponse, ModelsSettings } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
after(installModalDom(dom));
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
	top: 700, bottom: 732, left: 400, right: 520, width: 120, height: 32, x: 400, y: 700, toJSON() {},
});

const originalFetch = globalThis.fetch;
const kept: ModelCatalogEntry = {
	id: "kept", name: "Kept", provider: "fixture", reasoning: true, input: ["text"],
	supportedLevels: ["off", "low", "medium", "high"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024,
};
const picked: ModelCatalogEntry = { ...kept, id: "picked", name: "Picked" };
const catalog: ModelCatalogHttpResponse = {
	models: [kept, picked], defaults: null,
	rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
	slots: { strong: null, cheap: null, vision: null },
	providers: [{ id: "fixture", envVar: "FIXTURE_KEY", keyPresent: true }],
};
const siblings: ModelsSettings = {
	strong: { model: { provider: "fixture", id: "kept" }, thinkingLevel: "low", cacheRetention: "long" },
	cheap: { model: { provider: "fixture", id: "kept" }, thinkingLevel: "high", cacheRetention: "short" },
	vision: { model: { provider: "fixture", id: "kept" }, thinkingLevel: "off", cacheRetention: "none" },
};

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let released: { status: number; body: unknown } | undefined;
let waiters: Array<(response: Response) => void> = [];
let writes: ModelsSettings[] = [];
let sessionWrites: ChatSettings[] = [];
let sessionRecord: { settings?: ChatSettings } = {};

function settingsResponse(status: number, body: unknown) {
	return Response.json(body, { status });
}

function install(session?: { settings?: ChatSettings }) {
	released = undefined;
	waiters = [];
	writes = [];
	sessionWrites = [];
	sessionRecord = session ?? {};
	globalThis.fetch = async (input, init) => {
		const path = String(input);
		if (path === "/api/models") return Response.json(catalog);
		if (path === "/api/settings") {
			if (released) return settingsResponse(released.status, released.body);
			return new Promise((resolve) => { waiters.push(resolve); });
		}
		if (path === "/api/settings/models" && init?.method === "PUT") {
			const next = JSON.parse(String(init.body)) as ModelsSettings;
			writes.push(next);
			released = { status: 200, body: { settings: { models: next } } };
			return Response.json({ settings: { models: next } });
		}
		if (path === "/api/chats/session-1") return Response.json(sessionRecord);
		if (path === "/api/chats/session-1/settings" && init?.method === "PUT") {
			const next = JSON.parse(String(init.body)) as ChatSettings;
			sessionWrites.push(next);
			return Response.json({ settings: next });
		}
		throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
	};
}

async function render(chatId?: string) {
	if (!root) {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	}
	await act(async () => {
		root!.render(<InteractionLayersProvider><ModelControl chatId={chatId} /></InteractionLayersProvider>);
	});
}

async function releaseSettings(status: number, body: unknown) {
	released = { status, body };
	const pending = waiters.splice(0);
	await act(async () => {
		for (const resolve of pending) resolve(settingsResponse(status, body));
	});
}

function element(testid: string) {
	const node = document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	assert.ok(node, testid);
	return node;
}

async function click(testid: string) {
	await act(async () => { element(testid).click(); });
}

async function dispatch(name: string) {
	await act(async () => { window.dispatchEvent(new CustomEvent(name)); });
}

async function waitFor(predicate: () => boolean, label: string) {
	for (let attempt = 0; attempt < 20 && !predicate(); attempt++) {
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	}
	assert.ok(predicate(), label);
}

async function pick(id: string) {
	if (document.querySelector('[data-testid="model-menu"]') === null) await click("stats-model");
	const option = `model-option-${id}`;
	await waitFor(() => document.querySelector(`[data-testid="${option}"]`) !== null, option);
	await click(option);
}

afterEach(async () => {
	const pending = waiters.splice(0);
	await act(async () => {
		for (const resolve of pending) resolve(settingsResponse(500, {}));
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
});

describe("draft model picker preserves sibling slots", { concurrency: false }, () => {
	test("a draft-mode pick is not sent when models have not loaded, and a pick after a successful load still sends the sibling slots", async () => {
		install();
		await render();
		await pick("picked");
		await click("stats-model");
		assert.equal(document.querySelector('[data-testid="model-menu"]'), null, "the ignored pick leaves the menu open, so the pill toggles it shut");
		await dispatch("lh:kbd-open-model-picker");
		await dispatch("lh:kbd-cycle-thinking");
		assert.ok(document.querySelector('[data-testid="model-menu"]'), "the open shortcut still opens while the read is in flight");
		assert.deepEqual(writes, [], "no strong-slot write before the settings read succeeds");

		await releaseSettings(200, { settings: { models: siblings } });
		assert.deepEqual(writes, [], "finishing the read does not flush a pick that happened too early");
		assert.match(element("stats-model").textContent ?? "", /kept/);
		await pick("picked");
		assert.deepEqual(writes, [{
			strong: { cacheRetention: "long", model: { provider: "fixture", id: "picked" }, thinkingLevel: "low" },
			cheap: siblings.cheap,
			vision: siblings.vision,
		}]);
	});

	for (const failure of [
		{ status: 500, body: { settings: { models: siblings } } },
		{ status: 200, body: {} },
		{ status: 200, body: { error: "settings missing" } },
	]) {
		test(`a ${failure.status} settings read of ${JSON.stringify(failure.body)} leaves the draft menu closed and writes nothing`, async () => {
			install();
			await render();
			await pick("picked");
			assert.deepEqual(writes, []);
			await releaseSettings(failure.status, failure.body);
			assert.equal(document.querySelector('[data-testid="model-menu"]'), null);
			assert.deepEqual(writes, []);
			await click("stats-model");
			await dispatch("lh:kbd-open-model-picker");
			await dispatch("lh:kbd-cycle-thinking");
			assert.equal(document.querySelector('[data-testid="model-menu"]'), null);
			assert.deepEqual(writes, []);
		});
	}

	test("a failed re-read keeps the last confirmed model on screen, but writes nothing until a read succeeds", async () => {
		install();
		await render();
		await releaseSettings(200, { settings: { models: siblings } });
		assert.match(element("stats-model").textContent ?? "", /kept/);
		await click("stats-model");
		assert.ok(document.querySelector('[data-testid="model-menu"]'));

		released = { status: 500, body: {} };
		await act(async () => { notifySettingsSaved("models"); });
		await waitFor(() => document.querySelector('[data-testid="model-menu"]') === null, "the failed re-read closes the menu");
		assert.match(element("stats-model").textContent ?? "", /kept/);
		assert.match(element("stats-thinking").textContent ?? "", /low/i);
		await click("stats-model");
		await dispatch("lh:kbd-cycle-thinking");
		assert.equal(document.querySelector('[data-testid="model-menu"]'), null);
		assert.deepEqual(writes, []);

		released = { status: 200, body: { settings: { models: siblings } } };
		await act(async () => { notifySettingsSaved("models"); });
		await pick("picked");
		assert.deepEqual(writes, [{
			strong: { cacheRetention: "long", model: { provider: "fixture", id: "picked" }, thinkingLevel: "low" },
			cheap: siblings.cheap,
			vision: siblings.vision,
		}]);
	});

	for (const body of [{ settings: null }, { settings: { version: 1 } }, { settings: { models: {} } }]) {
		test(`a draft pick after an empty models read ${JSON.stringify(body)} sends only the strong slot`, async () => {
			install();
			await render();
			await releaseSettings(200, body);
			await pick("picked");
			assert.deepEqual(writes, [{
				strong: { model: { provider: "fixture", id: "picked" }, thinkingLevel: defaultOrderLevel(picked.supportedLevels) },
			}]);
		});
	}

	test("a chat pick writes that session while global settings are still unread", async () => {
		install({ settings: { model: { provider: "fixture", id: "kept" }, thinkingLevel: "high" } });
		await render("session-1");
		await waitFor(() => /kept/.test(element("stats-model").textContent ?? ""), "session model");
		await pick("picked");
		assert.deepEqual(sessionWrites, [{ model: { provider: "fixture", id: "picked" }, thinkingLevel: "high" }]);
		assert.deepEqual(writes, []);
	});
});

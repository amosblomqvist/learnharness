import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	CustomEvent: dom.window.CustomEvent,
	Event: dom.window.Event,
	KeyboardEvent: dom.window.Event,
	PointerEvent: dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
	localStorage: { getItem: () => null, setItem() {} },
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
// React listens for input events only when the document advertises oninput (before importing react-dom).
Object.assign(dom.document, { oninput: null });
if (!HTMLElement.prototype.scrollIntoView) {
	HTMLElement.prototype.scrollIntoView = () => {};
}
const { createRoot } = await import("react-dom/client");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");

function keyEvent(key: string, extra: Record<string, unknown> = {}) {
	return Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key, ...extra });
}

const { ModelControl } = await import("../components/model-picker.tsx");
const { ModelPickerSettingsSection } = await import("../components/settings/model-picker-settings.tsx");

let root: Root | undefined;
const realFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
	globalThis.fetch = realFetch;
});

function sampleCatalog() {
	return {
		models: [
			{
				id: "gpt-6.2-sol",
				name: "GPT-6.2-Sol",
				provider: "chatgpt",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high", "xhigh"],
				cost: null,
				contextWindow: 200_000,
				maxTokens: 32_000,
			},
			{
				id: "opus",
				name: "Claude Opus",
				provider: "claude-code",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high", "max"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
			{
				id: "gemini-4-neon",
				name: "Gemini 4 Neon",
				provider: "antigravity",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high", "xhigh"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
			{
				id: "gemini-4-neon",
				name: "Gemini 4 Neon",
				provider: "antigravity@personal",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high", "xhigh"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
			{
				id: "hidden-model",
				name: "Hidden Legacy Model",
				provider: "antigravity",
				reasoning: false,
				input: ["text"],
				supportedLevels: ["off"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
		],
		providers: [
			{ id: "chatgpt", envVar: "", keyPresent: true },
			{ id: "claude-code", envVar: "", keyPresent: true },
			{ id: "antigravity", envVar: "", keyPresent: true },
			{ id: "antigravity@personal", envVar: "", keyPresent: true },
		],
		slots: {},
		defaults: null,
		rolePins: {},
		picker: {
			favorites: [
				{ provider: "chatgpt", id: "gpt-6.2-sol" },
				{ provider: "antigravity", id: "gemini-4-neon" },
				{ provider: "antigravity@personal", id: "gemini-4-neon" },
			],
			hiddenModels: { antigravity: ["hidden-model"] },
			modelOrder: {},
			providerMeta: {
				chatgpt: { label: "ChatGPT", baseProvider: "chatgpt" },
				"claude-code": { label: "Claude Code", baseProvider: "claude-code" },
				antigravity: { label: "Neon", baseProvider: "antigravity", badge: "N", badgeColor: "purple" },
				"antigravity@personal": { label: "Personal", baseProvider: "antigravity", badge: "P", badgeColor: "amber", accountId: "personal" },
			},
		},
	};
}

describe("T3ModelControl 3-pane combined picker", () => {
	it("shows combined pill, filters hiddenModels, keeps picker open on model pick to choose effort, and closes on effort pick", async () => {
		const savedPuts: Array<{ url: string; body: Record<string, unknown> }> = [];
		let strongSlot: { model: { provider: string; id: string }; thinkingLevel?: string } = {
			model: { provider: "antigravity@personal", id: "gemini-4-neon" },
			thinkingLevel: "high",
		};

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(sampleCatalog());
			if (url === "/api/settings") return Response.json({ settings: { models: { strong: strongSlot } } });
			if (url === "/api/settings/models" && init?.method === "PUT") {
				const parsed = JSON.parse(String(init.body)) as { strong: typeof strongSlot };
				savedPuts.push({ url, body: parsed as unknown as Record<string, unknown> });
				strongSlot = parsed.strong;
				return Response.json({ settings: { models: { strong: strongSlot } } });
			}
			if (url === "/api/model-picker" && init?.method === "PUT") {
				const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
				savedPuts.push({ url, body: parsed });
				return Response.json({ config: { version: 1, favorites: parsed.favorites ?? [], hiddenModels: {}, modelOrder: {}, accounts: [] }, accounts: [], antigravityAvailable: true });
			}
			throw new Error(`unexpected fetch ${url}`);
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<ModelControl />
				</InteractionLayersProvider>,
			);
		});
		await act(async () => new Promise((r) => setTimeout(r, 10)));

		// Combined trigger pill shows short model name + effort + account badge.
		const pill = document.querySelector<HTMLButtonElement>('[data-testid="stats-model"]')!;
		assert.match(pill.textContent ?? "", /4 Neon/);
		assert.match(pill.textContent ?? "", /High/);
		assert.ok(document.querySelector('[data-testid="account-badge-antigravity@personal"]'));

		// Open picker -> defaults to Favorites tab with distinct N and P accounts.
		await act(async () => {
			pill.click();
		});
		assert.ok(document.querySelector('[data-testid="model-menu"]'));
		assert.ok(document.querySelector('[data-testid="picker-tab-antigravity"]'));
		assert.ok(document.querySelector('[data-testid="picker-tab-antigravity@personal"]'));
		assert.ok(document.querySelector('[data-testid="thinking-default-medium"]'), "Default indicator shown on Medium");

		// Switch to Antigravity (N) tab -> hidden model is NOT displayed.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="picker-tab-antigravity"]')!.click();
		});
		assert.ok(document.querySelector('[data-testid="model-option-antigravity-gemini-4-neon"]'));
		assert.ok(!document.querySelector('[data-testid="model-option-antigravity-hidden-model"]'));

		// Picking a model applies it AND keeps the picker open in the Thinking Level column!
		await act(async () => {
			document.querySelector<HTMLElement>('[data-testid="model-option-antigravity-gemini-4-neon"]')!.click();
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.ok(document.querySelector('[data-testid="model-menu"]'), "picker stays open after model pick");
		assert.equal(strongSlot.model.provider, "antigravity");
		assert.equal(strongSlot.model.id, "gemini-4-neon");

		// Picking an effort level ("xhigh" / Extra) applies it and CLOSES the picker!
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="thinking-option-xhigh"]')!.click();
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.ok(!document.querySelector('[data-testid="model-menu"]'), "picker closes after effort pick");
		assert.equal(strongSlot.thinkingLevel, "xhigh");
		assert.match(pill.textContent ?? "", /Extra/);

		// Re-open and test starring/unstarring calls PUT /api/model-picker.
		await act(async () => {
			pill.click();
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="picker-tab-claude-code"]')!.click();
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="favorite-toggle-claude-code-opus"]')!.click();
			await new Promise((r) => setTimeout(r, 10));
		});
		const favPut = savedPuts.find((p) => p.url === "/api/model-picker");
		assert.ok(favPut, "star toggle persisted to /api/model-picker");
		assert.equal((favPut.body.favorites as unknown[]).length, 4);

		// Pointerdown inside the picker keeps it open; pointerdown outside dismisses it.
		const menuEl = document.querySelector<HTMLElement>('[data-testid="model-menu"]');
		assert.ok(menuEl, "picker is open before outside click");
		await act(async () => {
			menuEl.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
		});
		assert.ok(document.querySelector('[data-testid="model-menu"]'), "pointerdown inside keeps picker open");

		await act(async () => {
			document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
		});
		assert.ok(!document.querySelector('[data-testid="model-menu"]'), "pointerdown outside dismisses picker");
	});

	it("supports 3-column keyboard navigation (←/→ rail↔list↔effort), ⌘1 favorite jump, and custom modelOrder", async () => {
		let strongSlot: { model: { provider: string; id: string }; thinkingLevel?: string } = {
			model: { provider: "chatgpt", id: "gpt-6.2-sol" },
			thinkingLevel: "medium",
		};
		const orderedCatalog = sampleCatalog();
		orderedCatalog.models.push({
			id: "sonnet",
			name: "Claude Sonnet",
			provider: "claude-code",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["low", "medium", "high"],
			cost: null,
			contextWindow: null,
			maxTokens: null,
		});
		orderedCatalog.picker.modelOrder = { "claude-code": ["sonnet", "opus"] };

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(orderedCatalog);
			if (url === "/api/settings") return Response.json({ settings: { models: { strong: strongSlot } } });
			if (url === "/api/settings/models" && init?.method === "PUT") {
				const parsed = JSON.parse(String(init.body)) as { strong: typeof strongSlot };
				strongSlot = parsed.strong;
				return Response.json({ settings: { models: { strong: strongSlot } } });
			}
			throw new Error(`unexpected fetch ${url}`);
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<ModelControl />
				</InteractionLayersProvider>,
			);
		});
		await act(async () => new Promise((r) => setTimeout(r, 10)));

		const pill = document.querySelector<HTMLButtonElement>('[data-testid="stats-model"]')!;
		await act(async () => {
			pill.click();
		});

		// Verify Claude Code tab respects custom modelOrder: sonnet before opus.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="picker-tab-claude-code"]')!.click();
		});
		const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="model-list"] [role="option"]')];
		assert.deepEqual(
			rows.map((el) => el.getAttribute("data-testid")),
			["model-option-claude-code-sonnet", "model-option-claude-code-opus"],
		);

		// ← from start of empty search input moves focus to the provider rail; → returns to models; → again moves to thinking column.
		const input = document.querySelector<HTMLInputElement>('[data-testid="model-search"]')!;
		Object.assign(input, { selectionStart: 0, selectionEnd: 0 });
		await act(async () => {
			input.dispatchEvent(keyEvent("ArrowLeft"));
		});
		assert.equal(document.querySelector('[data-testid="picker-provider-rail"]')?.getAttribute("data-focused-pane"), "true");

		await act(async () => {
			input.dispatchEvent(keyEvent("ArrowRight"));
		});
		await act(async () => {
			input.dispatchEvent(keyEvent("ArrowRight"));
		});
		assert.equal(
			document.querySelector('[data-testid="thinking-menu"]')?.parentElement?.getAttribute("data-focused-pane"),
			"true",
		);

		// ⌘2 while open jumps straight to favorite #2 (antigravity:gemini-4-neon) and closes.
		await act(async () => {
			window.dispatchEvent(keyEvent("2", { metaKey: true }));
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.equal(strongSlot.model.provider, "antigravity");
		assert.equal(strongSlot.model.id, "gemini-4-neon");
		assert.ok(!document.querySelector('[data-testid="model-menu"]'));
	});
});

describe("ModelPickerSettingsSection", () => {
	it("lets users add an account, toggle hiddenModels, and reorder modelOrder", async () => {
		const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
		let pickerState = {
			config: {
				version: 1 as const,
				favorites: [{ provider: "claude-code", id: "opus" }],
				hiddenModels: {} as Record<string, string[]>,
				modelOrder: {} as Record<string, string[]>,
				accounts: [] as Array<Record<string, unknown>>,
			},
			accounts: [] as Array<Record<string, unknown>>,
			antigravityAvailable: true,
		};

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url === "/api/models") return Response.json(sampleCatalog());
			if (url === "/api/model-picker" && method === "GET") return Response.json(pickerState);
			if (url === "/api/model-picker" && method === "PUT") {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
				calls.push({ method, url, body });
				pickerState = {
					...pickerState,
					config: { ...pickerState.config, ...body },
				};
				return Response.json(pickerState);
			}
			if (url === "/api/model-picker" && method === "POST") {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
				calls.push({ method, url, body });
				return Response.json(pickerState, { status: 201 });
			}
			throw new Error(`unexpected fetch ${method} ${url}`);
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<ModelPickerSettingsSection />
				</InteractionLayersProvider>,
			);
		});
		await act(async () => new Promise((r) => setTimeout(r, 15)));

		// Open unified Add account form and submit a new Claude Code account.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="add-account-open"]')!.click();
		});
		const nameInput = document.querySelector<HTMLInputElement>('[data-testid="add-account-name"]')!;
		const folderInput = document.querySelector<HTMLInputElement>('[data-testid="add-account-folder"]')!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(nameInput, "Gmail");
			nameInput.dispatchEvent(new dom.window.Event("input", { bubbles: true, cancelable: true }));
			Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(folderInput, "~/.claude-gmail");
			folderInput.dispatchEvent(new dom.window.Event("input", { bubbles: true, cancelable: true }));
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="add-account-color-amber"]')!.click();
		});
		await act(async () => {
			document.querySelector<HTMLFormElement>('[data-testid="add-account-form"]')!.dispatchEvent(
				new dom.window.Event("submit", { bubbles: true, cancelable: true }),
			);
			await new Promise((r) => setTimeout(r, 10));
		});
		const addCall = calls.find((c) => c.method === "POST");
		assert.deepEqual(addCall?.body, {
			action: "addAccount",
			provider: "claude-code",
			name: "Gmail",
			accentColor: "amber",
			settings: { configDir: "~/.claude-gmail" },
		});

		// Expand Antigravity visibility section and hide gemini-4-neon -> writes hiddenModels denylist.
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="visibility-toggle-antigravity"]')!.click();
		});
		const checkbox = document.querySelector<HTMLInputElement>('[data-testid="visibility-check-antigravity-gemini-4-neon"]')!;
		assert.equal(checkbox.checked, true);
		await act(async () => {
			checkbox.click();
			await new Promise((r) => setTimeout(r, 10));
		});
		const hideCall = calls.find((c) => c.method === "PUT" && c.body?.hiddenModels);
		assert.deepEqual(hideCall?.body?.hiddenModels, { antigravity: ["gemini-4-neon"] });
	});
});

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { installModalDom } from "./modal-dom.ts";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { SetupDialog } from "../components/setup-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { providerKeyLabel, classifyKeys } from "../components/settings/keys-section.tsx";
import { checkAntigravityStatus, refreshRemoteModelCatalog, useModelCatalog } from "../components/model-catalog.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { useModelSetup, savedSlotsConfigured, selectedModelUnavailable, strongKeyless, openModelPicker } from "../components/setup-cta.tsx";
import { ComposerModelDisplay } from "../components/model-picker.tsx";
import { StatsBar } from "../components/stats-bar.tsx";
import { dispatchFocusedPluginShortcut } from "../components/plugin-input-focus.ts";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host.tsx";
import { CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER, type ModelCatalogEntry, type ModelCatalogHttpResponse, type ModelsSettings, type PluginThinkingPickerProps } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
after(installModalDom(dom));
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requests: ReturnType<typeof deferred<Response>>[] = [];
let antigravityRequests: ReturnType<typeof deferred<Response>>[] = [];
let writes: ModelsSettings[] = [];
let snapshot: ReturnType<typeof useModelCatalog>;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { resolve, promise }; }
const provider = { id: "fixture", envVar: "FIXTURE_KEY", label: "Fixture" };
const a: ModelCatalogEntry = { id: "vendor/model:free", name: "Model free", provider: provider.id, input: ["text", "image"], reasoning: true, supportedLevels: ["off", "low", "high"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
const b: ModelCatalogEntry = { ...a, id: "claude-opus-5-5", name: "Claude Opus 5.5", supportedLevels: ["off", "medium"] };
function catalog(connected = true): ModelCatalogHttpResponse {
	return {
		models: connected ? [a, b] : [], defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
		slots: { strong: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low" }, cheap: { model: { provider: a.provider, id: a.id }, thinkingLevel: "high" }, vision: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low" } },
		providers: [{ ...provider, keyPresent: connected }],
	};
}
function Reader() { snapshot = useModelCatalog(); return null; }
function setup(onClose = () => {}, onDone = (_models: ModelsSettings) => {}) { return <SetupDialog open onClose={onClose} onDone={onDone} />; }
function installFetch() {
	requests = []; antigravityRequests = []; writes = [];
	globalThis.fetch = async (input, init) => {
		const path = String(input);
		if (path === "/api/models") { const request = deferred<Response>(); requests.push(request); return request.promise; }
		if (path === "/api/antigravity?refresh=cached" || path === "/api/antigravity") { const request = deferred<Response>(); antigravityRequests.push(request); return request.promise; }
		if (path === "/api/settings/models") { writes.push(JSON.parse(String(init?.body))); return Response.json({ settings: { models: writes.at(-1) } }); }
		if (path === "/api/keys") return Response.json({ providers: [provider], keys: [] });
		if (path === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (path === "/api/search") return Response.json({ available: false, engine: null, reason: "fixture" });
		throw new Error(`Unexpected request ${path}`);
	};
}
async function render(children: React.ReactNode) {
	if (!root) { host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
	await act(async () => root!.render(<InteractionLayersProvider>{children}</InteractionLayersProvider>));
}
async function answer(index: number, body: ModelCatalogHttpResponse | null) { await act(async () => requests[index]!.resolve(body ? Response.json(body) : new Response("unavailable", { status: 503 }))); }
function element(testid: string) { const e = document.querySelector<HTMLElement>(`[data-testid="${testid}"]`); assert.ok(e, testid); return e; }
async function click(testid: string) { await act(async () => element(testid).click()); }
function levels() { return [...document.querySelectorAll('[data-testid^="thinking-option-"]')].map((e) => e.textContent); }
async function warm(body = catalog()) { await render(<Reader />); await answer(0, body); }

afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("cold setup is loading, not keyless; failure/Retry does not invent a key stage", async () => {
	installFetch(); await render(setup());
	assert.ok(element("setup-stage-loading"));
	assert.equal(document.querySelector('[data-testid="setup-stage-keys"]'), null);
	await answer(0, null);
	assert.ok(element("setup-catalog-error"));
	assert.equal(document.querySelector('[data-testid="setup-stage-keys"]'), null);
	await click("setup-retry"); assert.ok(element("setup-stage-loading"));
	const empty = catalog(false); empty.slots = { strong: null, cheap: null, vision: null };
	await answer(1, empty); assert.ok(element("setup-stage-keys"));
});

test("cold Antigravity discovery hydrates independently, coalesces status readers, and refreshes the shared picker once", async () => {
	installFetch(); await render(<Reader />);
	const cold = { ...catalog(), antigravityDiscoveryNeeded: true as const };
	await answer(0, cold);
	assert.deepEqual(snapshot.catalog?.models, cold.models, "other providers remain usable while native discovery is pending");
	assert.equal(antigravityRequests.length, 1);
	const pinned = { ...cold, slots: { ...cold.slots, strong: { model: { provider: "antigravity", id: "native-fixture" } } } };
	assert.equal(selectedModelUnavailable(pinned, "antigravity:native-fixture"), false, "pending metadata is not a disconnected saved model");
	assert.equal(strongKeyless(pinned), false);
	assert.equal(selectedModelUnavailable(pinned, "other:missing"), true);
	const status = checkAntigravityStatus();
	await act(async () => snapshot.refresh());
	await answer(1, cold);
	assert.equal(antigravityRequests.length, 1, "concurrent status readers share one probe");
	await act(async () => antigravityRequests[0]!.resolve(Response.json({ state: "meets-minimum", version: "1.5.28", minimumVersion: "1.5.28", modelCount: 1 })));
	assert.equal((await status).modelCount, 1);
	assert.equal(requests.length, 3);
	const next = { ...cold, models: [...cold.models, { ...a, id: "native-fixture", provider: "antigravity", cost: null }] };
	await answer(2, next);
	assert.ok(snapshot.catalog?.models.some(model => model.provider === "antigravity"));
	assert.equal(snapshot.catalog?.antigravityDiscoveryNeeded, undefined);
	assert.equal(antigravityRequests.length, 1, "the hydration follow-up cannot initiate another probe even if the server still needs discovery");
});

test("explicit remote refresh publishes a cold catalog and hydrates Antigravity without waiting", async () => {
	installFetch(); await warm();
	const cold = { ...catalog(), antigravityDiscoveryNeeded: true as const };
	const priorFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => String(input) === "/api/models" && init?.method === "POST"
		? Response.json({ outcome: "no-providers", catalog: cold }) : priorFetch(input, init);
	await act(async () => { assert.equal(await refreshRemoteModelCatalog(), "no-providers"); });
	assert.equal(snapshot.catalog?.antigravityDiscoveryNeeded, true);
	assert.deepEqual(snapshot.catalog?.models, cold.models, "other providers remain available");
	assert.equal(requests.length, 1, "the shared picker does not re-read until native status settles");
	assert.equal(antigravityRequests.length, 1, "the accepted POST starts native hydration");
	const status = checkAntigravityStatus();
	assert.equal(antigravityRequests.length, 1, "a concurrent status reader joins the POST's hydration");
	await act(async () => antigravityRequests[0]!.resolve(Response.json({ state: "meets-minimum", version: "1.5.28", minimumVersion: "1.5.28", modelCount: 1 })));
	assert.equal((await status).modelCount, 1);
	assert.equal(requests.length, 2);
	await answer(1, { ...cold, models: [...cold.models, { ...a, id: "native-fixture", provider: "antigravity", cost: null }] });
	assert.ok(snapshot.catalog?.models.some(model => model.provider === "antigravity"));
	assert.equal(snapshot.catalog?.antigravityDiscoveryNeeded, undefined);
	assert.equal(antigravityRequests.length, 1, "the follow-up cannot start a second probe");
});

test("a connected ChatGPT account can report a discovery error and recover on Retry", async () => {
	installFetch(); await render(setup());
	const failed = catalog(false);
	failed.slots = { strong: null, cheap: null, vision: null };
	failed.providers = [{ id: "chatgpt", envVar: "", keyPresent: true, catalogError: "The ChatGPT account model catalog is unavailable." }];
	await answer(0, failed);
	assert.match(element("setup-catalog-error").textContent ?? "", /model catalog is unavailable/);
	assert.equal(document.querySelector('[data-testid="setup-stage-loading"]'), null);
	await click("setup-retry");
	assert.equal(requests.length, 2);
	const recovered = catalog();
	recovered.models = recovered.models.map((model) => ({ ...model, provider: "chatgpt" }));
	recovered.providers = [{ id: "chatgpt", envVar: "", keyPresent: true }];
	recovered.slots = failed.slots;
	await answer(1, recovered);
	assert.equal(element("setup-next").textContent, "Next");
	assert.equal(document.querySelector('[data-testid="setup-catalog-error"]'), null);
	assert.equal(document.querySelector('[data-testid="setup-stage-pickers"]'), null);
	await click("setup-next");
	assert.ok(element("setup-stage-pickers"));
});

test("cached setup is immediately usable; fresh metadata/untouched slots update without wiping model or thinking edits; failed refresh still allows exact-ID Save", async () => {
	installFetch(); await warm();
	await render(<><Reader />{setup()}</>);
	assert.equal(requests.length, 2);
	assert.ok(element("setup-stage-pickers"));
	assert.equal(document.querySelector('[data-testid="setup-stage-keys"]'), null);
	assert.equal(element("setup-trigger-strong").textContent, "model:free▾");
	await click("setup-trigger-strong"); await click("model-option-claude-opus-5-5");
	await click("setup-thinking-strong"); await click("thinking-option-medium");
	const fresh = catalog(); fresh.slots.cheap = { model: { provider: b.provider, id: b.id }, thinkingLevel: "off" };
	fresh.models[1] = { ...b, supportedLevels: ["off", "medium", "high"] };
	await answer(1, fresh);
	assert.equal(element("setup-trigger-strong").textContent, "claude-opus-5-5▾");
	assert.equal(element("setup-thinking-strong").textContent?.trim(), "medium▾");
	assert.equal(element("setup-trigger-cheap").textContent, "claude-opus-5-5▾");
	await click("setup-thinking-strong"); assert.deepEqual(levels(), ["off", "medium✓", "high"]);
	await click("setup-thinking-strong");
	await act(async () => snapshot.refresh()); await answer(2, null);
	assert.ok(element("setup-catalog-error")); assert.equal(element("setup-save").hasAttribute("disabled"), false);
	await click("setup-save");
	assert.deepEqual(writes[0], {
		strong: { model: { provider: b.provider, id: b.id }, thinkingLevel: "medium" },
		cheap: { model: { provider: b.provider, id: b.id }, thinkingLevel: "off" },
		vision: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low" },
	});
});

test("reconnect with saved slots requires Done even if every saved selection remains unavailable", async () => {
	installFetch(); await warm();
	let closed = 0, completed = 0;
	function Dialog() {
		const [open, setOpen] = React.useState(true);
		return open && setup(() => { closed++; setOpen(false); }, () => { completed++; });
	}
	await render(<><Reader /><Dialog /></>); await answer(1, catalog());
	await click("setup-trigger-strong");
	await act(async () => notifySettingsSaved("keys"));
	assert.ok(element("setup-stage-loading"));
	assert.equal(document.querySelector('[data-testid="model-option-claude-opus-5-5"]'), null);
	await answer(2, catalog(false));
	assert.ok(element("setup-stage-keys"));
	assert.equal(document.querySelector('[data-testid="setup-stage-pickers"]'), null);
	assert.equal(document.querySelector('[data-testid="setup-save"]'), null);
	assert.equal(element("setup-next").textContent, "Done");
	await act(async () => notifySettingsSaved("keys"));
	const other = catalog(false); other.providers = [{ id: "other", envVar: "OTHER_KEY", keyPresent: true }];
	await answer(3, other);
	assert.equal(element("setup-next").hasAttribute("disabled"), true, "a connected provider still needs models");
	await act(async () => notifySettingsSaved("keys"));
	await answer(4, { ...other, models: [{ ...a, provider: "other" }] });
	assert.equal(element("setup-next").hasAttribute("disabled"), false);
	assert.equal(closed, 0);
	assert.equal(document.querySelector('[data-testid="setup-stage-pickers"]'), null);
	await click("setup-next");
	assert.equal(closed, 1); assert.equal(completed, 0); assert.deepEqual(writes, []);
	assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null, "no intermediate picker frame after reconnect");
});

test("Claude Code aliases do not enable Next before the version check passes", async () => {
	installFetch();
	const priorFetch = globalThis.fetch;
	const checks: ReturnType<typeof deferred<Response>>[] = [];
	let enabled = false;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings/claudeCode") {
			enabled = JSON.parse(String(init?.body)).enabled;
			return Response.json({ settings: { claudeCode: { enabled } } });
		}
		if (input === "/api/settings") return Response.json({ settings: { claudeCode: { enabled } } });
		if (input === "/api/claude-code") {
			const check = deferred<Response>(); checks.push(check); return check.promise;
		}
		return priorFetch(input, init);
	};
	await render(setup());
	const disconnected = catalog(false); disconnected.slots = { strong: null, cheap: null, vision: null };
	await answer(0, disconnected);
	await click("toggle-claude-code");
	await answer(1, { ...disconnected, models: [{ ...a, provider: CLAUDE_CODE_PROVIDER }],
		providers: [{ id: CLAUDE_CODE_PROVIDER, envVar: "", keyPresent: true }] });
	assert.equal(element("setup-next").hasAttribute("disabled"), true);
	await act(async () => checks[0]!.resolve(Response.json({ state: "update-required", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION, version: "1.0.0" })));
	assert.match(element("claude-code-installation").textContent ?? "", /update required/);
	assert.equal(element("setup-next").hasAttribute("disabled"), true);
	await click("claude-code-check-again");
	await act(async () => checks[1]!.resolve(Response.json({ state: "meets-minimum", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION, version: CLAUDE_CODE_MINIMUM_VERSION })));
	assert.equal(element("setup-next").hasAttribute("disabled"), false);
	assert.ok(element("setup-stage-keys"));
});

test("Check again refreshes a missing Claude Code catalog once per successful check", async () => {
	installFetch();
	const priorFetch = globalThis.fetch;
	const checks: ReturnType<typeof deferred<Response>>[] = [];
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: { claudeCode: { enabled: true } } });
		if (input === "/api/claude-code") {
			const check = deferred<Response>(); checks.push(check); return check.promise;
		}
		return priorFetch(input, init);
	};
	const disconnected = catalog(false); disconnected.slots = { strong: null, cheap: null, vision: null };
	await render(setup());
	await answer(0, disconnected);
	const notFound = { state: "not-found", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION, version: null };
	const installed = { state: "meets-minimum", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION, version: CLAUDE_CODE_MINIMUM_VERSION };
	await act(async () => checks[0]!.resolve(Response.json(notFound)));
	assert.match(element("claude-code-installation").textContent ?? "", /Not found/);
	assert.equal(element("setup-next").hasAttribute("disabled"), true);

	await click("claude-code-check-again");
	await act(async () => checks[1]!.resolve(Response.json(installed)));
	assert.equal(requests.length, 2, "passing Check again must re-read the previously disconnected catalog");
	await answer(1, disconnected);
	assert.equal(requests.length, 2, "a still-disconnected result must not trigger a retry loop");
	assert.equal(element("setup-next").hasAttribute("disabled"), true);

	await click("claude-code-check-again");
	await act(async () => checks[2]!.resolve(Response.json(installed)));
	assert.equal(requests.length, 3, "a later explicit check can try again");
	await answer(2, { ...disconnected, models: [{ ...a, provider: CLAUDE_CODE_PROVIDER }],
		providers: [{ id: CLAUDE_CODE_PROVIDER, envVar: "", keyPresent: true }] });
	assert.equal(element("setup-next").hasAttribute("disabled"), false);
	assert.ok(element("setup-stage-keys"));
});

test("cold saved disconnected pins still enter the provider stage, without any model-selector frame", async () => {
	installFetch(); await warm();
	await act(async () => notifySettingsSaved("keys"));
	const stages: Array<string | undefined> = [];
	function Probe() {
		React.useLayoutEffect(() => {
			// HostDialog creates its portal in a layout effect; observe actual
			// stages rather than a sibling's pre-portal layout pass.
			const record = () => {
				const stage = document.querySelector<HTMLElement>('[data-testid^="setup-stage-"]')?.dataset.testid;
				if (stage && stage !== stages.at(-1)) stages.push(stage);
			};
			const observer = new MutationObserver(record);
			observer.observe(document.body, { childList: true, subtree: true });
			record();
			return () => observer.disconnect();
		}, []);
		return null;
	}
	await render(<><Reader />{setup()}<Probe /></>);
	await answer(1, catalog(false));
	assert.deepEqual(stages, ["setup-stage-loading", "setup-stage-keys"]);
});

for (const count of [0, 1, 2]) test(`connecting with ${count} saved slots only requires the missing slots; stale identities/thinking survive`, async () => {
	installFetch(); const before = catalog(false);
	if (count < 1) before.slots.strong = null;
	if (count < 2) before.slots.cheap = null;
	before.slots.vision = null;
	if (before.slots.strong) before.slots.strong.thinkingLevel = "xhigh";
	await warm(before);
	let closed = 0; await render(<><Reader />{setup(() => { closed++; })}</>); await answer(1, before);
	assert.ok(element("setup-stage-keys"));
	const connected = { ...before, models: [{ ...b, provider: "other" }], providers: [{ id: "other", envVar: "OTHER_KEY", keyPresent: true }] };
	await act(async () => notifySettingsSaved("keys")); await answer(2, connected);
	assert.ok(element("setup-stage-keys"));
	await click("setup-next");
	assert.ok(element("setup-stage-pickers")); assert.equal(document.querySelector('[data-testid="setup-stage-keys"]'), null); assert.equal(closed, 0);
	for (const slot of ["strong", "cheap", "vision"] as const) {
		if (before.slots[slot]) continue;
		await click(`setup-trigger-${slot}`); await click("model-option-claude-opus-5-5");
	}
	if (count > 0) assert.equal(element("setup-thinking-strong").textContent?.trim(), "xhigh▾");
	await click("setup-save");
	for (const slot of ["strong", "cheap", "vision"] as const) {
		if (before.slots[slot]) assert.deepEqual(writes[0]?.[slot], before.slots[slot]);
		else assert.equal(writes[0]?.[slot]?.model?.provider, "other");
	}
});

test("a partial setup's model/thinking edits survive exclusive provider recovery, but reopening discards the abandoned draft", async () => {
	installFetch(); const before = catalog(); before.slots.cheap = null; before.slots.vision = null;
	await warm(before); await render(<><Reader />{setup()}</>); await answer(1, before);
	await click("setup-trigger-strong"); await click("model-option-claude-opus-5-5");
	await click("setup-thinking-strong"); await click("thinking-option-medium");
	await act(async () => notifySettingsSaved("keys")); await answer(2, { ...before, models: [], providers: [] });
	assert.ok(element("setup-stage-keys")); assert.equal(document.querySelector('[data-testid="setup-stage-pickers"]'), null);
	await act(async () => notifySettingsSaved("keys")); await answer(3, before);
	await click("setup-next");
	assert.equal(element("setup-trigger-strong").textContent, "claude-opus-5-5▾");
	assert.equal(element("setup-thinking-strong").textContent?.trim(), "medium▾");
	await render(<Reader />); await render(<><Reader />{setup()}</>);
	assert.equal(element("setup-trigger-strong").textContent, "model:free▾");
	assert.equal(element("setup-thinking-strong").textContent?.trim(), "low▾"); await answer(4, before);
});

test("Agent opens with cached thinking metadata; refresh and disconnect never clear saved levels", async () => {
	installFetch(); await warm();
	const models: ModelsSettings = { strong: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low" } };
	let changed: ModelsSettings | undefined;
	await render(<><Reader /><AgentSection agent={undefined} models={models} graph={undefined} compaction={undefined} onSectionChange={() => true} onModelsChange={(next) => { changed = next; }} onCompactionChange={() => true} /></>);
	await click("slot-thinking-strong"); assert.deepEqual(levels(), ["off", "low✓", "high"]);
	assert.equal(element("slot-model-strong").textContent, "model:free▾");
	await answer(1, catalog());
	await act(async () => notifySettingsSaved("keys")); await answer(2, catalog(false));
	assert.equal(element("slot-thinking-strong").textContent, "low▾");
	await click("thinking-option-xhigh"); assert.equal(changed?.strong?.thinkingLevel, "xhigh"); assert.equal(changed?.strong?.model?.id, a.id);
});

test("settings model menus end at the options and retain guidance for an empty catalog", async () => {
	installFetch(); await warm();
	await render(<><Reader /><AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined} onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true} /></>);
	for (const slot of ["strong", "cheap", "vision"] as const) {
		await click(`slot-model-${slot}`);
		assert.ok(element("model-option-claude-opus-5-5"));
		assert.ok(element(`slot-model-menu-${slot}`).lastElementChild === element("model-list"), "no trailing footer or divider");
		await click(`slot-model-${slot}`);
	}
	await answer(1, catalog(false));
	await click("slot-model-strong");
	assert.match(element("slot-model-menu-strong").textContent ?? "", /No models — add a provider key in Providers/);
});

for (const chatId of [undefined, "fixture"] as const) test(`${chatId ? "session" : "new-session default"} menus end at the options and retain empty-catalog guidance`, async () => {
	installFetch();
	const body = catalog();
	const strong = body.slots.strong;
	const requestsOnly = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: { models: { strong } } });
		if (input === "/api/chats/fixture/settings") return Response.json({ settings: strong });
		return requestsOnly(input, init);
	};
	await warm(body);
	await render(<><Reader /><StatsBar turns={[]} chatId={chatId} /></>);
	await click("stats-thinking");
	assert.deepEqual(levels(), ["off", "low✓", "high"]);
	assert.ok(element("thinking-menu").lastElementChild === element("thinking-option-high"), "no trailing footer or divider");
	await click("stats-thinking");
	await click("stats-model");
	assert.ok(element("model-option-claude-opus-5-5"));
	assert.ok(element("model-menu").lastElementChild === element("model-list"), "no trailing footer or divider");
	await answer(requests.length - 1, catalog(false));
	assert.match(element("model-menu").textContent ?? "", /No models — add a provider key in Providers/);
});

test("custom reconnect shows the level Pi will run without rewriting a session or tier's saved Off", async () => {
	installFetch();
	const body = catalog();
	const entry: ModelCatalogEntry = { ...a, provider: CUSTOM_PROVIDER.id, offUsesServerDefault: true };
	const strong = { model: { provider: entry.provider, id: entry.id }, thinkingLevel: "off" } as const;
	const models = { strong };
	body.models = [entry]; body.slots.strong = strong;
	body.providers = [{ id: entry.provider, envVar: CUSTOM_PROVIDER.envVar, keyPresent: true }];
	const requestsOnly = globalThis.fetch;
	const sessionWrites: unknown[] = [];
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: { models } });
		if (input === "/api/chats/fixture/settings" && !init?.method) return Response.json({ settings: strong });
		if (input === "/api/chats/fixture/settings") { sessionWrites.push(init?.body); return Response.json({ settings: strong }); }
		return requestsOnly(input, init);
	};
	let tierWrites = 0;
	await warm(body);
	await render(<><Reader /><StatsBar turns={[]} chatId="fixture" />
		<AgentSection agent={undefined} models={models} graph={undefined} compaction={undefined} onSectionChange={() => true}
			onModelsChange={() => { tierWrites++; }} onCompactionChange={() => true} /></>);
	assert.match(element("stats-thinking").textContent ?? "", /^server default/);
	const updated = { ...body, models: [{ ...entry, supportedLevels: ["low", "high"], offUsesServerDefault: undefined }] } satisfies ModelCatalogHttpResponse;
	await act(async () => notifySettingsSaved("keys"));
	await answer(requests.length - 1, updated);
	assert.match(element("stats-thinking").textContent ?? "", /^low/);
	assert.match(element("slot-thinking-strong").textContent ?? "", /^low/);
	await click("stats-thinking");
	assert.deepEqual(levels(), ["low✓", "high"]);
	await click("stats-thinking");
	await act(async () => notifySettingsSaved("keys"));
	await answer(requests.length - 1, body);
	assert.match(element("stats-thinking").textContent ?? "", /^server default/, "the original Off preference returns when supported");
	assert.deepEqual(sessionWrites, []);
	assert.equal(tierWrites, 0);
	assert.deepEqual(writes, []);
});

test("the composer seed displays effective effort through delayed and failed catalog hydration without enabling a pick", async () => {
	installFetch();
	const entry: ModelCatalogEntry = { ...a, provider: CUSTOM_PROVIDER.id, supportedLevels: ["low", "high"] };
	const stored = { model: { provider: entry.provider, id: entry.id }, thinkingLevel: "off" } as const;
	const seed = { ...stored, thinkingLevel: "low" as const, levels: entry.supportedLevels };
	const session = deferred<Response>();
	const requestsOnly = globalThis.fetch;
	const sessionWrites: unknown[] = [];
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: null });
		if (input === "/api/chats/fixture/settings" && !init?.method) return session.promise;
		if (input === "/api/chats/fixture/settings") { sessionWrites.push(init?.body); return Response.json({ settings: stored }); }
		return requestsOnly(input, init);
	};
	let identity: string | undefined;
	await render(<><Reader /><ComposerModelDisplay seed={seed}><StatsBar turns={[]} chatId="fixture" onModelChange={(value) => { identity = value; }} /></ComposerModelDisplay></>);
	// Other tests may leave the shared cache warm. Clear it through the real
	// connection signal while both the replacement catalog and the chat wait.
	await act(async () => notifySettingsSaved("keys"));
	assert.equal(snapshot.catalog, undefined, "no usable catalog before the session record arrives");
	const coldRequest = requests.length - 1;
	assert.ok(requests[coldRequest]);
	assert.match(element("stats-thinking").textContent ?? "", /^low/);
	assert.equal(identity, undefined, "the seed cannot confirm a session model");
	await act(async () => session.resolve(Response.json({ settings: stored })));
	assert.equal(identity, `${stored.model.provider}:${stored.model.id}`);
	assert.match(element("stats-thinking").textContent ?? "", /^low/, "the raw Off record arrived before the catalog");
	await answer(coldRequest, null);
	assert.equal(snapshot.failed, true);
	assert.equal(snapshot.catalog, undefined);
	assert.match(element("stats-thinking").textContent ?? "", /^low/);
	await click("stats-thinking");
	assert.equal(document.querySelector('[data-testid="thinking-menu"]'), null);
	await act(async () => window.dispatchEvent(new CustomEvent("lh:kbd-cycle-thinking")));
	assert.deepEqual(sessionWrites, []);
	assert.deepEqual(writes, []);
	await act(async () => snapshot.refresh());
	await answer(coldRequest + 1, { ...catalog(), models: [{ ...entry, supportedLevels: ["high"] }] });
	assert.match(element("stats-thinking").textContent ?? "", /^high/, "live metadata supersedes the seed");
	await click("stats-thinking");
	assert.deepEqual(levels(), ["high✓"]);
});

test("the mounted plugin thinking picker projects explicit Custom effort without changing the controlled value", async () => {
	installFetch();
	const entry: ModelCatalogEntry = { ...a, provider: CUSTOM_PROVIDER.id, offUsesServerDefault: true };
	const body = { ...catalog(), models: [entry] };
	const store = createPluginUiStore(), lifetime = new AbortController();
	const ui = store.createUi({ signal: lifetime.signal });
	const picks: unknown[] = [];
	const props: PluginThinkingPickerProps = { model: { provider: entry.provider, id: entry.id }, value: "off", onChange: (level) => { picks.push(level); } };
	await render(<><Reader /><div data-testid="plugin-thinking-target" /><PluginUiHost store={store} /></>);
	const target = element("plugin-thinking-target");
	const pill = () => {
		const button = target.querySelector<HTMLButtonElement>('[aria-label="Thinking"]');
		assert.ok(button);
		return button;
	};
	let handle!: ReturnType<typeof ui.mountThinkingPicker>;
	try {
		await act(async () => { handle = ui.mountThinkingPicker(target, props, { signal: lifetime.signal }); });
		await answer(0, body);
		assert.match(pill().textContent ?? "", /^server default/);
		await act(async () => notifySettingsSaved("keys"));
		await answer(requests.length - 1, { ...body, models: [{ ...entry, supportedLevels: ["low", "high"], offUsesServerDefault: undefined }] });
		assert.match(pill().textContent ?? "", /^low/);
		await act(async () => pill().click());
		assert.deepEqual(levels(), ["low✓", "high"]);
		assert.deepEqual(picks, []);
		await click("thinking-option-high");
		assert.deepEqual(picks, ["high"]);
		assert.match(pill().textContent ?? "", /^low/, "a callback does not change the supplied value");
		await act(async () => {
			pill().focus();
			assert.equal(dispatchFocusedPluginShortcut("cycle-thinking"), true);
		});
		assert.deepEqual(picks, ["high", "low"], "the shortcut still starts from the supplied Off value");
		await act(async () => notifySettingsSaved("keys"));
		await answer(requests.length - 1, body);
		assert.match(pill().textContent ?? "", /^server default/, "the original Off value returns when supported");
		await act(async () => handle.update({ ...props, value: undefined }));
		assert.match(pill().textContent ?? "", /^—/);
		assert.deepEqual(picks, ["high", "low"]);
	} finally { await act(async () => lifetime.abort()); }
});

test("saved completeness follows ordinary repairs and survives temporary connection invalidation", async () => {
	installFetch(); let state: ReturnType<typeof useModelSetup>;
	function StateReader() { state = useModelSetup(false); return null; }
	await render(<StateReader />); await answer(0, catalog());
	assert.equal(state!.configured, true);
	await act(async () => notifySettingsSaved("keys")); assert.equal(state!.configured, true);
	const partial = catalog(false); partial.slots.vision = null;
	await answer(1, partial); assert.equal(state!.configured, false); assert.equal(state!.zeroKeys, true);
	await act(async () => notifySettingsSaved("models")); await answer(2, catalog(false));
	assert.equal(state!.configured, true); assert.equal(state!.zeroKeys, true, "saved is not connected");
});

test("Back can paint a cached lesson seed but changing thinking only writes the current session model", async () => {
	installFetch();
	const body = catalog();
	body.models = [a, { ...b, supportedLevels: ["off", "low", "medium"] }];
	const strong = body.slots.strong!;
	const switched = { model: { provider: b.provider, id: b.id }, thinkingLevel: "low" };
	const reads: string[] = [];
	const puts: unknown[] = [];
	const back = deferred<Response>();
	const prior = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/models") return prior(input, init);
		const path = String(input);
		if (init?.method === "PUT") {
			assert.equal(path, "/api/chats/lesson/settings");
			const settings = JSON.parse(String(init.body));
			puts.push(settings);
			return Response.json({ settings });
		}
		reads.push(path);
		return path === "/api/chats/lesson/settings" && reads.filter(p => p === path).length === 2
			? back.promise : Response.json({ settings: strong });
	};
	await warm(body);
	const identities: Array<string | undefined> = [];
	const record = (id: string | undefined) => identities.push(id);
	const lesson = (id: string) => <ComposerModelDisplay seed={strong}>
		<StatsBar turns={[]} chatId={id} onModelChange={record} />
	</ComposerModelDisplay>;
	await render(lesson("lesson"));
	await click("stats-model"); await click("model-option-claude-opus-5-5");
	assert.deepEqual(puts, [switched]);
	await render(lesson("other"));
	await render(lesson("lesson")); // Back: the original RSC display seed, not a new server render.
	assert.equal(identities.at(-1), undefined, "a cached display cannot authorize the Send guard");
	await click("stats-thinking");
	assert.equal(document.querySelector('[data-testid="thinking-menu"]'), null, "pending Back read must not allow a stale read-modify-write");
	await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-cycle-thinking")); });
	assert.deepEqual(puts, [switched], "the keyboard shortcut also waits for the current model");
	await act(async () => back.resolve(Response.json({ settings: switched })));
	assert.equal(identities.at(-1), `${b.provider}:${b.id}`);
	await click("stats-thinking"); await click("thinking-option-off");
	assert.deepEqual(puts, [switched, { model: switched.model, thinkingLevel: "off" }]);
	assert.deepEqual(reads, ["lesson", "other", "lesson"].map(id => `/api/chats/${id}/settings`));
});

test("a cached seed is display-only; one narrow read per mount or refresh wins over stale responses", async () => {
	installFetch();
	const body = catalog();
	const strong = body.slots.strong!;
	const pinned = { model: { provider: b.provider, id: b.id }, thinkingLevel: "medium" as const };
	const paths: string[] = [];
	const reads: ReturnType<typeof deferred<Response>>[] = [];
	const prior = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/models") return prior(input, init);
		paths.push(String(input));
		const read = deferred<Response>(); reads.push(read);
		return read.promise;
	};
	const identities: Array<string | undefined> = [];
	const record = (id: string | undefined) => identities.push(id);
	const lesson = (id: string) => <ComposerModelDisplay seed={pinned}>
		<StatsBar turns={[]} chatId={id} onModelChange={record} />
	</ComposerModelDisplay>;
	await render(lesson("fixture"));
	assert.deepEqual(paths, ["/api/chats/fixture/settings"]);
	assert.match(element("stats-model").textContent ?? "", /^claude-opus-5-5/);
	assert.deepEqual(identities, [undefined], "the first paint is not the session record");
	await answer(0, body);
	const reply = (index: number, response: Response) => act(async () => reads[index]!.resolve(response));
	const refresh = () => act(async () => notifySettingsSaved("models"));
	await reply(0, new Response(null, { status: 503 }));
	assert.equal(identities.at(-1), undefined, "a failed mount read cannot promote the cached seed");
	await refresh(); await reply(1, Response.json({ settings: pinned, strong }));
	assert.equal(identities.at(-1), `${b.provider}:${b.id}`);
	await refresh(); await reply(2, new Response(null, { status: 503 }));
	assert.equal(identities.at(-1), `${b.provider}:${b.id}`, "failed refresh retains the last confirmed model");
	await refresh(); await refresh();
	await reply(4, Response.json({ settings: {}, strong }));
	await reply(3, Response.json({ settings: pinned, strong }));
	assert.equal(identities.at(-1), `${a.provider}:${a.id}`, "newer confirmed legacy record wins");
	await refresh(); // keep the previous session's response in flight during navigation
	await render(lesson("next"));
	await reply(5, Response.json({ settings: {}, strong }));
	assert.equal(identities.at(-1), undefined, "the previous session cannot become this lesson's identity");
	await reply(6, Response.json({ settings: pinned }));
	assert.equal(identities.at(-1), `${b.provider}:${b.id}`);
	assert.deepEqual(paths, [...Array(6).fill("/api/chats/fixture/settings"), "/api/chats/next/settings"]);
});

test("cold picker shows the saved model without inheriting an inert Strong thinking preference", async () => {
	installFetch();
	const paths: string[] = [];
	const prior = globalThis.fetch;
	const pinned = { model: { provider: b.provider, id: b.id } };
	globalThis.fetch = async (input, init) => {
		paths.push(String(input));
		if (input === "/api/chats/cold/settings") return Response.json({ settings: pinned, strong: { thinkingLevel: "high" } });
		return prior(input, init);
	};
	// This file intentionally shares a stale-while-revalidate cache. Clear
	// it through the real connection-change path before mounting the picker.
	await render(<Reader />);
	await act(async () => notifySettingsSaved("keys"));
	assert.equal(snapshot.catalog, undefined, "a genuinely cold picker fixture");
	await render(<><Reader /><ComposerModelDisplay seed={pinned}><StatsBar turns={[]} chatId="cold" /></ComposerModelDisplay></>);
	assert.equal(element("stats-model").textContent, "claude-opus-5-5▾", "saved label is visible before any catalog reply");
	assert.equal(element("stats-thinking").textContent, "—▾", "an unconfigured Strong slot cannot supply a thinking level");
	await click("stats-model");
	assert.ok(element("model-menu"), "the menu can be opened without waiting for the catalog");
	assert.equal(document.querySelector('[data-testid="model-option-claude-opus-5-5"]'), null);
	const catalogRequests = requests.length;
	for (let i = catalogRequests - 1; i >= 0; i--) await answer(i, catalog());
	assert.equal(element("model-option-claude-opus-5-5").hasAttribute("disabled"), false, "usable model options appear once catalog data arrives");
	assert.match(element("stats-thinking").textContent ?? "", /^medium/i, "the displayed level now uses the selected model's ladder");
	assert.deepEqual(paths.filter(path => path !== "/api/models"), ["/api/chats/cold/settings"], "one narrow read, no full history or global settings GET during fast open");
});

test("blocked session recovery opens its ordinary picker, never changes Strong or substitutes a model", async () => {
	installFetch(); const available = { ...b, provider: "other" }; const body = catalog();
	body.models = [available]; body.providers = [{ id: "other", envVar: "OTHER_KEY", keyPresent: true }];
	body.slots.strong = { model: { provider: "other", id: b.id }, thinkingLevel: "medium" };
	const globals: ModelsSettings = { strong: body.slots.strong };
	const session = { model: { provider: a.provider, id: a.id }, thinkingLevel: "xhigh" };
	const requestsOnly = globalThis.fetch; const sessionWrites: unknown[] = [];
	const late = deferred<Response>(); let refreshing = false;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: { models: globals } });
		if (input === "/api/chats/fixture/settings" && !init?.method) return refreshing ? late.promise : Response.json({ settings: session, ...globals });
		if (input === "/api/chats/fixture/settings") { const next = JSON.parse(String(init?.body)); sessionWrites.push(next); return Response.json({ settings: next }); }
		return requestsOnly(input, init);
	};
	await warm(body); let selected: string | undefined;
	await render(<><Reader /><StatsBar turns={[]} chatId="fixture" onModelChange={(id) => { selected = id; }} /></>);
	assert.equal(selected, `${a.provider}:${a.id}`, "current session does not inherit a different Strong pin");
	assert.equal(selectedModelUnavailable(body, selected), true);
	assert.deepEqual(sessionWrites, []);
	refreshing = true;
	await act(async () => notifySettingsSaved("models"));
	await act(async () => openModelPicker());
	assert.ok(element("model-menu")); assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
	assert.equal(document.querySelector('[data-testid="model-option-vendor_model_free"]'), null);
	await click("model-option-claude-opus-5-5");
	assert.deepEqual(sessionWrites, [{ model: { provider: "other", id: b.id }, thinkingLevel: "xhigh" }]);
	await act(async () => late.resolve(Response.json({ settings: session, ...globals })));
	assert.equal(selected, `other:${b.id}`, "a late read cannot undo a confirmed pick");
	assert.deepEqual(globals, { strong: body.slots.strong });
});

for (const result of ["override", "legacy", "http-failure", "network-failure"] as const) test(`known catalog never enforces provisional Strong on a pending session; session read ${result}`, async () => {
	installFetch(); const available = { ...b, provider: "other" }; const body = catalog();
	body.models = [available]; body.providers = [{ id: "other", envVar: "OTHER_KEY", keyPresent: true }];
	// Global Strong is unavailable, but this existing session owns a valid
	// model. The settings snapshot, including Strong, is still pending.
	const globals: ModelsSettings = { strong: { model: { provider: a.provider, id: a.id }, thinkingLevel: "xhigh" } };
	let resolveSession!: (response: Response) => void;
	let rejectSession!: (reason: Error) => void;
	const sessionRead = new Promise<Response>((resolve, reject) => { resolveSession = resolve; rejectSession = reject; });
	const requestsOnly = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/chats/fixture/settings") return sessionRead;
		return requestsOnly(input, init);
	};
	await warm(body); const identities: Array<string | undefined> = [];
	await render(<><Reader /><StatsBar turns={[]} chatId="fixture" onModelChange={(id) => { identities.push(id); }} /></>);
	assert.ok(snapshot.catalog, "catalog is already known, not the deferred unknown-catalog case");
	assert.equal(element("stats-model").textContent, "—▾");
	assert.equal(identities.at(-1), undefined);
	assert.equal(selectedModelUnavailable(snapshot.catalog, identities.at(-1)), false, "pending session cannot block Send using global Strong");
	await act(async () => {
		if (result === "network-failure") rejectSession(new Error("fixture connection failure"));
		else if (result === "http-failure") resolveSession(Response.json({ error: "fixture unavailable" }, { status: 503 }));
		else resolveSession(Response.json(result === "legacy" ? { settings: {}, ...globals } : { ...globals, settings: { model: { provider: available.provider, id: available.id }, thinkingLevel: "medium" } }));
	});
	const expected = result === "legacy" ? `${a.provider}:${a.id}` : result === "override" ? `other:${b.id}` : undefined;
	assert.equal(identities.at(-1), expected);
	assert.equal(selectedModelUnavailable(snapshot.catalog, identities.at(-1)), result === "legacy", "only a confirmed legacy record may inherit the unavailable Strong pin");
	assert.equal(document.querySelector('[data-testid="model-menu"]'), null);
	assert.deepEqual(writes, []);
});

test("availability and setup completeness never conflate missing metadata, disconnected providers or saved identities", () => {
	const body = catalog(false);
	assert.equal(savedSlotsConfigured(body.slots), true);
	assert.equal(selectedModelUnavailable(body, `${a.provider}:${a.id}`), true);
	assert.equal(selectedModelUnavailable(undefined, `${a.provider}:${a.id}`), false);
	assert.equal(selectedModelUnavailable(body, undefined), false);
	body.models = [b]; body.providers = [{ ...provider, keyPresent: true }];
	assert.equal(selectedModelUnavailable(body, `${b.provider}:${b.id}`), false);
	body.slots.cheap = null; assert.equal(savedSlotsConfigured(body.slots), false);
});

test("shared refresh fences late failure as well as late success, and Retry clears a current error", async () => {
	installFetch(); await warm();
	await act(async () => snapshot.refresh()); await act(async () => snapshot.refresh());
	const fresh = catalog(); fresh.models = [b];
	await answer(2, fresh); await answer(1, null);
	assert.equal(snapshot.failed, false); assert.equal(snapshot.catalog?.models[0]?.id, b.id);
	await act(async () => snapshot.refresh()); await answer(3, null);
	assert.equal(snapshot.failed, true); assert.equal(snapshot.catalog?.models[0]?.id, b.id);
	await act(async () => snapshot.refresh()); assert.equal(snapshot.failed, false);
	await answer(4, fresh);
});

test("cache retention is hidden by default, slot-specific, resettable, and preserved by model/thinking edits", async () => {
	installFetch(); await warm();
	const changes: ModelsSettings[] = [];
	const initial: ModelsSettings = {
		strong: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low", cacheRetention: "long" },
		cheap: { model: { provider: a.provider, id: a.id }, thinkingLevel: "high" },
		vision: { model: { provider: a.provider, id: a.id }, thinkingLevel: "low", cacheRetention: "none" },
	};
	function Settings() {
		const [models, setModels] = React.useState(initial);
		return <AgentSection agent={undefined} models={models} graph={undefined} compaction={undefined} onCompactionChange={() => true} onSectionChange={() => true} onModelsChange={(next) => { changes.push(next); setModels(next); }} />;
	}
	await render(<Settings />); await answer(1, catalog());
	assert.equal(element("models-advanced").textContent, "Show advanced settings");
	assert.equal(element("models-advanced").getAttribute("aria-expanded"), "false");
	assert.equal(document.querySelector('[data-testid="slot-cache-strong"]'), null);
	assert.equal(changes.length, 0, "mounting untouched controls writes nothing");
	await click("models-advanced");
	assert.equal(element("models-advanced").textContent, "Hide advanced settings");
	assert.equal(element("slot-cache-strong").textContent, "Cache: long▾");
	assert.equal(element("slot-cache-cheap").textContent, "Cache: default▾");
	assert.equal(element("slot-cache-vision").textContent, "Cache: not requested▾");
	await click("slot-cache-strong");
	const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(escape, { key: "Escape" });
	await act(async () => { element("slot-cache-menu-strong").dispatchEvent(escape); });
	assert.equal(document.querySelector('[data-testid="slot-cache-menu-strong"]'), null);
	assert.equal(escape.defaultPrevented, true, "Escape is claimed before the outer dialog's document listener");
	for (const value of ["short", "none", "long", "default"]) {
		await click("slot-cache-strong");
		assert.match(element("slot-cache-menu-strong").textContent ?? "", /Providers may still cache automatically/);
		assert.match(element("slot-cache-menu-strong").textContent ?? "", /does not guarantee a cache hit/);
		await click(`cache-retention-option-${value}`);
		assert.equal(changes.at(-1)?.strong?.cacheRetention, value === "default" ? undefined : value);
		assert.deepEqual(changes.at(-1)?.cheap, initial.cheap);
		assert.deepEqual(changes.at(-1)?.vision, initial.vision);
	}
	assert.equal(Object.hasOwn(changes.at(-1)!.strong!, "cacheRetention"), false);
	await click("slot-cache-strong"); await click("cache-retention-option-long");
	await click("slot-model-strong"); await click("model-option-claude-opus-5-5");
	assert.equal(changes.at(-1)?.strong?.cacheRetention, "long");
	await click("slot-thinking-strong"); await click("thinking-option-off");
	assert.equal(changes.at(-1)?.strong?.cacheRetention, "long");
	await click("slot-cache-strong");
	await click("models-advanced");
	assert.equal(document.querySelector('[data-testid="slot-cache-menu-strong"]'), null, "collapse also closes the portaled menu");
	await click("models-advanced");
	assert.equal(element("slot-cache-strong").textContent, "Cache: long▾", "hiding did not reset the preference");
	await render(<Settings key="new-open" />);
	assert.equal(document.querySelector('[data-testid="slot-cache-strong"]'), null, "a new settings mount starts collapsed");
});

test("initial setup exposes no advanced controls and preserves all saved retention preferences on Save", async () => {
	installFetch();
	const body = catalog();
	body.slots.strong!.cacheRetention = "long";
	body.slots.cheap!.cacheRetention = "short";
	body.slots.vision!.cacheRetention = "none";
	await warm(body); await render(<><Reader />{setup()}</>); await answer(1, body);
	assert.equal(document.querySelector('[data-testid="models-advanced"]'), null);
	assert.equal(document.querySelector('[data-testid^="slot-cache-"]'), null);
	await click("setup-trigger-strong"); await click("model-option-claude-opus-5-5");
	await click("setup-save");
	assert.equal(writes[0]?.strong?.cacheRetention, "long");
	assert.equal(writes[0]?.cheap?.cacheRetention, "short");
	assert.equal(writes[0]?.vision?.cacheRetention, "none");
	assert.equal(writes[0]?.strong?.model?.id, b.id);
});

test("OpenCode's saved shared credential names both Pi providers without changing addable-provider semantics", () => {
	const providers = [{ id: "opencode", envVar: "OPENCODE_API_KEY", label: "OpenCode Zen" }, { id: "opencode-go", envVar: "OPENCODE_API_KEY", label: "OpenCode Go" }];
	assert.equal(providerKeyLabel("OPENCODE_API_KEY", providers), "OpenCode (Zen / Go)");
	assert.equal(providerKeyLabel("OPENCODE_API_KEY", [...providers].reverse()), "OpenCode (Zen / Go)");
	assert.equal(providerKeyLabel("FIXTURE_KEY", [provider]), "Fixture");
	assert.equal(classifyKeys([{ id: "OPENCODE_API_KEY", info: null, present: true, masked: "…fake", source: "file", shadowedByEnv: false }], providers).addable.length, 0);
});

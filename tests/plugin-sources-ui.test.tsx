import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { createPluginWindowOwner, PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { PluginsPage } from "../components/settings/plugins/plugins-page.tsx";
import {
	_resetPluginSourcesSettingsForTest,
	resetPluginSources,
	savePluginSources,
	usePluginSourcesSettings,
} from "../components/settings/plugin-sources-settings.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { DEFAULT_PLUGIN_SOURCES, type PluginSourceRepo, type UserSettings } from "../src/core/index.ts";

let root: Root | undefined;
let restoreDom: (() => void) | undefined;
const originalFetch = globalThis.fetch;

async function setupDom(initialSettings: UserSettings | null = { version: 1 }) {
	_resetPluginSourcesSettingsForTest();
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	Object.assign(dom.document, { oninput: null });
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		Node: dom.window.Node,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		CustomEvent: dom.window.CustomEvent,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	restoreDom = () => {
		for (const [k, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, k, desc);
			else Reflect.deleteProperty(globalThis, k);
		}
	};

	let currentSettings: UserSettings | null = initialSettings;
	let nextPutError: { status: number; error: string } | null = null;
	const putBodies: Array<Record<string, unknown>> = [];

	globalThis.fetch = async (input, init) => {
		const url = String(input);
		if (url === "/api/settings" && (!init?.method || init.method === "GET")) {
			return Response.json({ settings: currentSettings });
		}
		if (url === "/api/settings/pluginSources" && init?.method === "PUT") {
			const parsed = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
			putBodies.push(parsed);
			if (nextPutError) {
				const err = nextPutError;
				nextPutError = null;
				return Response.json({ error: err.error }, { status: err.status });
			}
			const nextRecord: UserSettings = { ...(currentSettings ?? { version: 1 }) };
			if ("repositories" in parsed) {
				nextRecord.pluginSources = { repositories: parsed.repositories as PluginSourceRepo[] };
			} else {
				delete nextRecord.pluginSources;
			}
			currentSettings = nextRecord;
			return Response.json({ settings: currentSettings });
		}
		return Response.json({});
	};

	const owner = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [], directory: "/fixtures/plugins", conflicts: [] }),
		importModule: async () => ({ activate() {} }),
		pathname: () => "/",
		navigate() {},
	});
	(dom.window as unknown as { __lhPluginWindow: unknown }).__lhPluginWindow = owner;

	const router = {
		bfcacheId: "fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push() {},
		replace() {},
		async prefetch() {},
	};
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });

	const { createRoot } = await import("react-dom/client");
	root = createRoot(dom.document.querySelector("#root")!);

	function render(node: React.ReactNode) {
		return act(async () => {
			root!.render(
				<AppRouterContext.Provider value={router}>
					<ServerEventsProvider connect={connect}>
						<PluginsProvider>{node}</PluginsProvider>
					</ServerEventsProvider>
				</AppRouterContext.Provider>,
			);
		});
	}

	function setInputValue(el: HTMLInputElement, value: string) {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
		setter?.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	}

	return {
		dom,
		render,
		putBodies,
		setCurrentSettings(next: UserSettings | null) {
			currentSettings = next;
		},
		setNextPutError(status: number, error: string) {
			nextPutError = { status, error };
		},
		setInputValue,
	};
}

afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	_resetPluginSourcesSettingsForTest();
	restoreDom?.();
	restoreDom = undefined;
	globalThis.fetch = originalFetch;
});

describe("usePluginSourcesSettings & the Advanced repositories block", () => {
	it("loads default repositories, preserves explicit [], and reacts to onSettingsSaved('pluginSources')", async () => {
		const f = await setupDom({ version: 1 });
		let observed: PluginSourceRepo[] = [];
		function Probe() {
			observed = usePluginSourcesSettings();
			return <span data-testid="count">{observed.length}</span>;
		}
		await f.render(<Probe />);
		assert.deepEqual(observed, DEFAULT_PLUGIN_SOURCES);

		f.setCurrentSettings({ version: 1, pluginSources: { repositories: [] } });
		await act(async () => {
			notifySettingsSaved("pluginSources");
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.deepEqual(observed, []);

		const custom: PluginSourceRepo[] = [
			{ id: "acme-plugins", url: "https://github.com/acme/plugins", label: "Acme", enabled: true },
		];
		await act(async () => {
			await savePluginSources(custom);
		});
		assert.deepEqual(observed, custom);
		assert.deepEqual(f.putBodies[0], { repositories: custom });

		await act(async () => {
			await resetPluginSources();
		});
		assert.deepEqual(observed, DEFAULT_PLUGIN_SOURCES);
		assert.deepEqual(f.putBodies[1], {});
	});

	it("supports adding, toggling, removing (including default to []), validation errors, and restoring default", async () => {
		const f = await setupDom({ version: 1 });
		await f.render(<PluginsPage target={{ view: "advanced" }} />);

		const section = f.dom.document.querySelector('[data-testid="plugin-repositories"]');
		assert.ok(section, "plugin-repositories subsection renders for community");
		assert.ok(f.dom.document.querySelector('[data-testid="plugin-repo-default-learnharness-plugins"]'));
		assert.equal(f.dom.document.querySelector('[data-testid="restore-default-plugin-repos"]'), null);

		const q = (selector: string) => f.dom.document.querySelector(selector);
		assert.equal(q('[data-testid="add-plugin-repo-input"]'), null, "the form is collapsed until asked for");
		const openForm = async () => {
			await act(async () => { (q('[data-testid="add-plugin-repo-open"]') as HTMLButtonElement).click(); });
			assert.equal(q('[data-testid="add-plugin-repo-label-input"]'), null, "no label input");
			return q('[data-testid="add-plugin-repo-input"]') as HTMLInputElement;
		};
		const submit = (input: HTMLInputElement, wait = false) => act(async () => {
			input.closest("form")!.dispatchEvent(new f.dom.window.Event("submit", { bubbles: true, cancelable: true }));
			if (wait) await new Promise((r) => setTimeout(r, 10));
		});

		// Invalid URL shows client-side role="alert" without issuing PUT
		let input = await openForm();
		await act(async () => {
			f.setInputValue(input, "http://insecure.example.com/repo");
		});
		await submit(input);
		assert.match(section!.querySelector('[role="alert"]')?.textContent ?? "<none>", /https:\/\//);
		assert.equal(f.putBodies.length, 0);

		// Add via GitHub shorthand; the label comes from the URL and the form collapses
		await act(async () => {
			f.setInputValue(input, "acme/my-plugins");
		});
		await submit(input, true);
		assert.equal(f.putBodies.length, 1);
		assert.equal((f.putBodies[0]!.repositories as PluginSourceRepo[]).at(-1)?.label, "acme/my-plugins");
		assert.ok(section!.textContent?.includes("https://github.com/acme/my-plugins"));
		assert.ok(section!.textContent?.includes("acme/my-plugins"));
		assert.equal(section!.querySelector('[role="alert"]'), null);
		assert.equal(q('[data-testid="add-plugin-repo-input"]'), null, "collapsed after a successful add");
		assert.ok(q('[data-testid="add-plugin-repo-open"]'));

		// Duplicate URL rejected client-side
		input = await openForm();
		await act(async () => {
			f.setInputValue(input, "https://github.com/acme/my-plugins/");
		});
		await submit(input);
		assert.ok(section!.querySelector('[role="alert"]')?.textContent?.includes("already configured"));
		assert.equal(f.putBodies.length, 1);

		// Server 400 error is surfaced in role="alert"
		f.setNextPutError(400, "repository url host is not allowed");
		await act(async () => {
			f.setInputValue(input, "https://example.com/registry.json");
		});
		await submit(input, true);
		assert.ok(section!.querySelector('[role="alert"]')?.textContent?.includes("repository url host is not allowed"));

		// Escape cancels the form and clears the error
		await act(async () => {
			input.dispatchEvent(Object.assign(new f.dom.window.Event("keydown", { bubbles: true }), { key: "Escape" }));
		});
		assert.equal(q('[data-testid="add-plugin-repo-input"]'), null, "Escape cancels");
		assert.equal(section!.querySelector('[role="alert"]'), null);
		input = await openForm();
		assert.equal(input.value, "", "a reopened form starts empty");
		await act(async () => { (q('[data-testid="add-plugin-repo-cancel"]') as HTMLButtonElement).click(); });
		assert.equal(q('[data-testid="add-plugin-repo-input"]'), null, "Cancel closes the form");

		// Toggle off custom repo
		const toggleBtn = f.dom.document.querySelector(
			'[data-testid="toggle-enable-acme-my-plugins"]',
		) as HTMLButtonElement;
		assert.ok(toggleBtn);
		assert.equal(toggleBtn.getAttribute("aria-checked"), "true");
		await act(async () => {
			toggleBtn.dispatchEvent(new f.dom.window.Event("click", { bubbles: true }));
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.equal(toggleBtn.getAttribute("aria-checked"), "false");

		// Remove custom repo and default repo -> reaches [] and shows Restore default repository
		const removeCustom = f.dom.document.querySelector(
			'button[aria-label="Remove repository acme/my-plugins"]',
		) as HTMLButtonElement;
		await act(async () => {
			removeCustom.dispatchEvent(new f.dom.window.Event("click", { bubbles: true }));
			await new Promise((r) => setTimeout(r, 10));
		});
		const removeDefault = f.dom.document.querySelector(
			'button[aria-label="Remove repository LearnHarness Plugins"]',
		) as HTMLButtonElement;
		await act(async () => {
			removeDefault.dispatchEvent(new f.dom.window.Event("click", { bubbles: true }));
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.deepEqual(f.putBodies[f.putBodies.length - 1], { repositories: [] });
		assert.ok(section!.textContent?.includes("No plugin repositories configured."));

		const restoreBtn = f.dom.document.querySelector('[data-testid="restore-default-plugin-repos"]') as HTMLButtonElement;
		assert.ok(restoreBtn);
		await act(async () => {
			restoreBtn.dispatchEvent(new f.dom.window.Event("click", { bubbles: true }));
			await new Promise((r) => setTimeout(r, 10));
		});
		assert.deepEqual(f.putBodies[f.putBodies.length - 1], {});
		assert.ok(f.dom.document.querySelector('[data-testid="plugin-repo-default-learnharness-plugins"]'));
		assert.equal(f.dom.document.querySelector('[data-testid="restore-default-plugin-repos"]'), null);
	});

});

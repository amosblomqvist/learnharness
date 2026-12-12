import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	AntigravityInstallationStatus,
	antigravitySourceLabel,
	antigravityStatusLabel,
} from "../components/settings/antigravity-status.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { KeysSection } from "../components/settings/keys-section.tsx";
import type { AntigravityStatus } from "../src/core/contracts/antigravity.ts";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});
installModalDom(dom);
const { createRoot } = await import("react-dom/client");

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function makeStatus(overrides: Partial<AntigravityStatus> = {}): AntigravityStatus {
	return {
		enabled: true,
		binaryPath: null,
		state: "not-installed",
		source: null,
		version: null,
		minimumCliVersion: "1.5.0",
		managedInstalled: false,
		canInstallOfficialCli: true,
		busy: false,
		install: { phase: "idle" },
		auth: { signedIn: false, phase: "idle", attemptId: null, authUrl: null, error: null },
		error: null,
		...overrides,
	};
}

const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Antigravity"]')!;
const autoUpdateToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Automatic CLI updates"]');
const disableTelemetryToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Disable CLI telemetry"]');
const ackContextPreloadingToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="ACK context preloading"]');
const autoRetryEmptyResponsesToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Auto-retry empty responses"]');
const allowBackgroundUseToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow background use"]');
const allowPluginInferenceToggle = () =>
	document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow plugin inference"]');
const termsNotice = () => document.querySelector('[data-testid="antigravity-terms-notice"]');
const updateBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-update"]');
const statusLabel = () => document.querySelector('[data-testid="antigravity-installation"] [role="status"]')?.textContent;
const source = () => document.querySelector('[data-testid="antigravity-source"]');
const advanced = () => document.querySelector('[data-testid="antigravity-installation"] details')!;

function openAdvanced() {
	advanced().setAttribute("open", "");
}
const checkAgainBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-check-again"]');
const checkUsageBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-check-usage"]');
const quotaUsageLine = () => document.querySelector('[data-testid="antigravity-usage"]')?.textContent;
const unknownQuotaUsage = "Gemini Models: 5h ?? · week ?? | Claude and GPT models: 5h ?? · week ??";
const installBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-install"]');
const removeBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-remove"]');
const pathInput = () => document.querySelector<HTMLInputElement>('[data-testid="antigravity-binary-path"]');
const pathSaveBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-binary-save"]');
const pathClearBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-binary-clear"]');
const signInBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-sign-in"]');
const signInDialog = () => document.querySelector('[data-testid="antigravity-sign-in-dialog"]');
const signInTermsNotice = () => document.querySelector('[data-testid="antigravity-sign-in-terms-notice"]');
const signInCancelBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-sign-in-cancel"]');
const signInContinueBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-sign-in-continue"]');
const signOutBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-sign-out"]');
const authStatusText = () => document.querySelector('[data-testid="antigravity-auth-status"]')?.textContent;
const modelsSummary = () => document.querySelector('[data-testid="antigravity-models-summary"]')?.textContent;
const refreshModelsBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-refresh-models"]');
const copyLinkBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-auth-copy"]');
const cancelAuthBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-auth-cancel"]');
const callbackInput = () => document.querySelector<HTMLInputElement>('[data-testid="antigravity-auth-callback-input"]');

function fixture(
	handlers: {
		getStatus?: (init?: RequestInit) => Promise<Response>;
		postInstall?: (init?: RequestInit) => Promise<Response>;
		postUpdate?: (init?: RequestInit) => Promise<Response>;
		deleteInstall?: (init?: RequestInit) => Promise<Response>;
		postAuth?: (body: Record<string, unknown>, init?: RequestInit) => Promise<Response>;
		postModels?: (init?: RequestInit) => Promise<Response>;
		putSettings?: (init?: RequestInit) => Promise<Response>;
	} = {},
	initial: {
		enabled?: boolean;
		binaryPath?: string;
		autoUpdate?: boolean;
		disableTelemetry?: boolean;
		ackContextPreloading?: boolean;
		autoRetryEmptyResponses?: boolean;
		allowBackgroundUse?: boolean;
		allowPluginInference?: boolean;
		compactionModel?: { provider: string; id: string };
	} = { enabled: true },
) {
	const calls: string[] = [];
	let on = initial.enabled ?? true;
	let binaryPath = initial.binaryPath;
	let autoUpdate = initial.autoUpdate;
	let disableTelemetry = initial.disableTelemetry;
	let ackContextPreloading = initial.ackContextPreloading;
	let autoRetryEmptyResponses = initial.autoRetryEmptyResponses;
	let allowBackgroundUse = initial.allowBackgroundUse;
	let allowPluginInference = initial.allowPluginInference;
	let compactionModel = initial.compactionModel;

	globalThis.fetch = (async (url, init) => {
		const method = init?.method ?? "GET";
		calls.push(`${method} ${url}`);
		if (url === "/api/settings") {
			return Response.json({
				settings: {
					version: 1,
					antigravity: {
						enabled: on,
						binaryPath,
						autoUpdate,
						disableTelemetry,
						ackContextPreloading,
						autoRetryEmptyResponses,
						allowBackgroundUse,
						allowPluginInference,
						compactionModel,
					},
				},
			});
		}
		if (url === "/api/settings/antigravity") {
			assert.equal(method, "PUT");
			if (handlers.putSettings) return handlers.putSettings(init);
			const body = JSON.parse(String(init?.body)) as typeof initial;
			on = body.enabled === true;
			binaryPath = body.binaryPath;
			autoUpdate = body.autoUpdate;
			disableTelemetry = body.disableTelemetry;
			ackContextPreloading = body.ackContextPreloading;
			autoRetryEmptyResponses = body.autoRetryEmptyResponses;
			allowBackgroundUse = body.allowBackgroundUse;
			allowPluginInference = body.allowPluginInference;
			compactionModel = body.compactionModel;
			return Response.json({
				settings: {
					version: 1,
					antigravity: {
						enabled: on,
						binaryPath,
						autoUpdate,
						disableTelemetry,
						ackContextPreloading,
						autoRetryEmptyResponses,
						allowBackgroundUse,
						allowPluginInference,
						compactionModel,
					},
				},
			});
		}
		if (url === "/api/antigravity") {
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			return handlers.getStatus ? handlers.getStatus(init) : Response.json(makeStatus());
		}
		if (url === "/api/antigravity/install") {
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			if (method === "POST") {
				return handlers.postInstall
					? handlers.postInstall(init)
					: Response.json(makeStatus({ busy: true, install: { phase: "downloading" } }), {
							status: 202,
						});
			}
			if (method === "DELETE") {
				return handlers.deleteInstall
					? handlers.deleteInstall(init)
					: Response.json({ ...makeStatus(), removed: true });
			}
		}
		if (url === "/api/antigravity/auth") {
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return handlers.postAuth ? handlers.postAuth(body, init) : Response.json(makeStatus());
		}
		if (url === "/api/antigravity/update") {
			assert.equal(method, "POST");
			assert.equal(init?.body, undefined);
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			return handlers.postUpdate ? handlers.postUpdate(init) : Response.json(makeStatus(), { status: 202 });
		}
		if (url === "/api/antigravity/models") {
			assert.equal(method, "POST");
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			return handlers.postModels ? handlers.postModels(init) : Response.json(makeStatus());
		}
		if (url === "/api/keys") {
			return Response.json({ keys: [], providers: [] });
		}
		if (url === "/api/custom-provider") {
			return Response.json({});
		}
		if (url === "/api/subscriptions") {
			return Response.json({ providers: [] });
		}
		if (url === "/api/claude-code") {
			return Response.json({ state: "not-found", version: null, minimumVersion: "2.1.259" });
		}
		throw new Error(`Unexpected fetch: ${method} ${String(url)}`);
	}) as typeof fetch;

	return calls;
}

async function mount(
	node: React.ReactNode = (
		<InteractionLayersProvider>
			<AntigravityInstallationStatus />
		</InteractionLayersProvider>
	),
) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
}

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
});

test("initial SSR render is collapsed and off with no status probe or install controls", () => {
	const html = renderToStaticMarkup(<AntigravityInstallationStatus />);
	assert.match(html, /Antigravity/);
	assert.match(html, /aria-checked="false"/);
	assert.equal((html.match(/<button/g) ?? []).length, 1);
	assert(!html.includes("Install CLI"));
	assert(!html.includes("Check CLI status"));
});

test("enabling persists before probing, and disabling collapses details without extra probes", async () => {
	const calls = fixture(
		{ getStatus: async () => Response.json(makeStatus()) },
		{ enabled: false },
	);
	await mount();
	assert.equal(toggle().getAttribute("aria-checked"), "false");
	assert.equal(checkAgainBtn(), null);
	assert.deepEqual(calls, ["GET /api/settings"]);

	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.equal(statusLabel(), "Not installed");
	assert(calls.indexOf("PUT /api/settings/antigravity") < calls.indexOf("GET /api/antigravity"));
	assert.equal(installBtn()?.textContent, "Install CLI");
	assert.equal(autoUpdateToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(signInBtn(), null);

	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "false");
	assert.equal(checkAgainBtn(), null);
	assert.equal(calls.filter((c) => c === "GET /api/antigravity").length, 1);
});

test("source and status labels format all runtime sources accurately", () => {
	assert.equal(antigravitySourceLabel("managed"), "Legacy runtime");
	assert.equal(antigravitySourceLabel("cli"), "System CLI");
	assert.equal(antigravitySourceLabel("custom"), "Custom path");
	assert.equal(antigravitySourceLabel("env"), "Env override");

	assert.equal(antigravityStatusLabel(makeStatus({ state: "ready", version: "1.4.5" })), "CLI installed v1.4.5");
	assert.equal(
		antigravityStatusLabel(makeStatus({ state: "update-required", version: "1.4.0" })),
		"Version 1.4.0 · update required (v1.5.0+)",
	);
	assert.equal(antigravityStatusLabel(makeStatus({ state: "error" })), "Runtime unavailable");
});

test("the system CLI offers Google sign-in without another install or a removal action", async () => {
	fixture({
		getStatus: async () =>
			Response.json(
				makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.20",
					managedInstalled: false,
				}),
			),
	});
	await mount();
	assert.equal(source()?.textContent, "System CLI");
	assert.equal(source()?.closest("details"), advanced());
	assert.equal(statusLabel(), "CLI installed v1.5.20");
	assert(signInBtn());
	assert.equal(installBtn(), null);
	assert.equal(removeBtn(), null);
});

test("unsupported automatic installation points to manual setup", async () => {
	fixture({ getStatus: async () => Response.json(makeStatus({ canInstallOfficialCli: false })) });
	await mount();
	assert.equal(installBtn(), null);
	assert.equal(autoUpdateToggle(), null);
	assert.match(document.body.textContent ?? "", /set its binary path under Advanced/);
	assert.equal(checkAgainBtn()?.closest("details"), null);
});

test("managed runtime enables Remove and sends DELETE to /api/antigravity/install", async () => {
	let removed = false;
	const calls = fixture({
		getStatus: async () =>
			Response.json(
				makeStatus({
					state: removed ? "not-installed" : "ready",
					source: removed ? null : "managed",
					version: removed ? null : "1.4.5",
					managedInstalled: !removed,
				}),
			),
		deleteInstall: async () => {
			removed = true;
			return Response.json({ ...makeStatus(), removed: true });
		},
	});
	await mount();
	assert.equal(source()?.textContent, "Legacy runtime");
	assert.equal(installBtn()?.textContent, "Install CLI");
	assert(signInBtn(), "ready legacy runtime must remain usable for Google sign-in");
	assert.equal(removeBtn()!.disabled, false);

	openAdvanced();
	await act(async () => removeBtn()!.click());
	assert(calls.includes("DELETE /api/antigravity/install"));
	assert.equal(statusLabel(), "Not installed");
	assert.equal(source(), null);
});

test("Install CLI shows install progress and polls until Google sign-in is available", async () => {
	let installed = false;
	let pollCount = 0;
	const calls = fixture({
		getStatus: async () => {
			pollCount++;
			if (installed && pollCount === 2) {
				return Response.json(makeStatus({ busy: true, install: { phase: "validating" } }));
			}
			return Response.json(installed
				? makeStatus({ state: "ready", source: "cli", version: "1.5.20" })
				: makeStatus());
		},
		postInstall: async () => {
			installed = true;
			return Response.json(
				makeStatus({
					busy: true,
					install: { phase: "downloading" },
				}),
				{ status: 202 },
			);
		},
	});
	await mount();
	await act(async () => installBtn()!.click());
	assert(calls.includes("POST /api/antigravity/install"));
	const progressText = document.querySelector('[data-testid="antigravity-install-progress"]')?.textContent ?? "";
	assert.match(progressText, /Installing CLI…/);
	assert.equal(document.querySelector('[role="progressbar"]'), null);
	assert.equal(signInBtn(), null);
	await act(async () => delay(350));
	const validatingText = document.querySelector('[data-testid="antigravity-install-progress"]')?.textContent ?? "";
	assert.match(validatingText, /Validating ACP runtime…/);
	await act(async () => delay(350));
	assert.equal(statusLabel(), "CLI installed v1.5.20");
	assert(signInBtn());
});

test("an outdated official CLI offers Update CLI even when automatic updates are turned off", async () => {
	let updated = false;
	const updatedAt = "2026-11-15T00:00:00.000Z";
	const updates = { busy: false, eligible: true, lastAttemptAt: null, lastSuccessAt: null, error: null };
	const cliStatus = () => makeStatus({
		state: updated ? "ready" : "update-required",
		source: updated ? "cli" : null,
		version: updated ? "1.5.21" : "1.4.0",
		updates: { ...updates, lastSuccessAt: updated ? updatedAt : null },
	});
	const calls = fixture({
		getStatus: async () => Response.json(cliStatus()),
		postUpdate: async () => {
			const running = { ...cliStatus(), updates: { ...updates, busy: true } };
			updated = true;
			return Response.json(running, { status: 202 });
		},
	});
	await mount();
	assert.equal(statusLabel(), "Version 1.4.0 · update required (v1.5.0+)");
	assert.equal(installBtn(), null);
	assert.equal(updateBtn()?.closest("details"), null);
	assert.equal(autoUpdateToggle()?.closest("details"), advanced());
	assert.equal(autoUpdateToggle()?.getAttribute("aria-checked"), "true");
	openAdvanced();
	await act(async () => autoUpdateToggle()!.click());
	assert.equal(autoUpdateToggle()?.getAttribute("aria-checked"), "false");
	assert(calls.includes("PUT /api/settings/antigravity"));
	assert.equal(updateBtn()?.textContent, "Update CLI");
	await act(async () => updateBtn()!.click());
	assert(calls.includes("POST /api/antigravity/update"));
	assert.equal(statusLabel(), "Checking for CLI updates…");
	assert.equal(updateBtn()?.disabled, true);
	await act(async () => delay(350));
	assert.equal(statusLabel(), "CLI installed v1.5.21");
	assert.equal(updateBtn()?.disabled, false);
	assert.equal(updateBtn()?.closest("details"), advanced());
	assert.equal(advanced().querySelector("time")?.getAttribute("datetime"), updatedAt);
});

test("an eligible official CLI update takes precedence over installation while the legacy runtime is active", async () => {
	fixture({
		getStatus: async () => Response.json(makeStatus({
			state: "ready",
			source: "managed",
			version: "1.4.5",
			managedInstalled: true,
			updates: { busy: false, eligible: true, lastAttemptAt: null, lastSuccessAt: null, error: null },
		})),
	});
	await mount();
	assert.equal(installBtn(), null);
	assert.equal(updateBtn()?.textContent, "Update CLI");
	assert.equal(updateBtn()?.closest("details"), advanced());
	assert.equal(removeBtn()?.textContent, "Remove legacy runtime");
});

test("custom binary path can be saved and cleared cleanly", async () => {
	const calls = fixture(
		{
			getStatus: async () =>
				Response.json(
					makeStatus({
						state: "ready",
						source: "custom",
						version: null,
					}),
				),
		},
		{ enabled: true, binaryPath: "/opt/agy/bin/agy" },
	);
	await mount();
	assert.equal(installBtn(), null);
	assert.equal(updateBtn(), null);
	assert.equal(autoUpdateToggle(), null);
	assert.equal(pathInput()!.closest("details")?.getAttribute("open"), null);
	assert.equal(pathInput()!.value, "/opt/agy/bin/agy");
	assert.equal(pathSaveBtn()!.disabled, true);
	assert(pathClearBtn());

	openAdvanced();
	await act(async () => pathClearBtn()!.click());
	assert(calls.includes("PUT /api/settings/antigravity"));
	assert.equal(pathInput()!.value, "");
});

test("KeysSection renders Antigravity under Settings -> External CLI group", async () => {
	fixture({}, { enabled: false });
	await mount(
		<InteractionLayersProvider>
			<KeysSection />
		</InteractionLayersProvider>,
	);
	const agyEl = document.querySelector('[data-testid="antigravity-installation"]');
	assert(agyEl);
	assert.equal(agyEl.closest('[data-testid="group-external-cli"]')?.getAttribute("data-testid"), "group-external-cli");
});

test("Google sign-in supports the remote redirect and waits for models before reporting Ready", async () => {
	const authUrl = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A45678%2F";
	const opened: string[] = [];
	const copied: string[] = [];
	const originalOpen = window.open;
	const originalClipboard = navigator.clipboard;
	(window as unknown as { open: typeof window.open }).open = ((url: string) => {
		opened.push(url);
		return null;
	}) as typeof window.open;
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				copied.push(text);
			},
		},
	});

	try {
		let authState: AntigravityStatus["auth"] = {
			signedIn: false,
			phase: "idle",
			attemptId: null,
			authUrl: null,
			error: null,
		};
		const cliStatus = () => makeStatus({
			state: "ready",
			source: "cli",
			version: "1.5.20",
			auth: authState,
		});
		const authPayloads: Array<Record<string, unknown>> = [];
		fixture({
			getStatus: async () => Response.json({
				...cliStatus(),
				models: authState.signedIn
					? { count: 2, updatedAt: "2026-11-15T00:00:00.000Z", discovering: false, error: null }
					: undefined,
			}),
			postAuth: async (body) => {
				authPayloads.push(body);
				if (body.action === "start") {
					authState = {
						signedIn: false,
						phase: "waiting",
						attemptId: "att-1",
						authUrl,
						error: null,
					};
					return Response.json(cliStatus(), { status: 202 });
				}
				if (body.action === "callback") {
					authState = {
						signedIn: true,
						phase: "succeeded",
						attemptId: "att-1",
						authUrl: null,
						error: null,
					};
					return Response.json({
						...cliStatus(),
						models: { count: 0, updatedAt: null, discovering: true, error: null },
					});
				}
				if (body.action === "logout") {
					authState = {
						signedIn: false,
						phase: "idle",
						attemptId: null,
						authUrl: null,
						error: null,
					};
					return Response.json(cliStatus());
				}
				return Response.json(makeStatus());
			},
		}, { enabled: true, binaryPath: "/custom/agy" });

		await mount();
		assert(signInBtn());
		assert.equal(authStatusText(), "Not signed in");
		assert.equal(signInDialog(), null);

		await act(async () => signInBtn()!.click());
		assert.equal(authPayloads.length, 0);
		assert(signInDialog());
		const signInNotice = signInTermsNotice()!;
		assert(signInNotice);
		assert.equal(signInNotice.closest("details"), null);
		assert(signInNotice.querySelector('a[href="https://antigravity.google/terms"]'));
		assert(signInNotice.querySelector('a[href="https://www.anthropic.com/legal/commercial-terms"]'));
		assert.match(signInNotice.textContent ?? "", /single-user/i);
		assert.match(signInNotice.textContent ?? "", /Interactions/i);

		await act(async () => signInCancelBtn()!.click());
		assert.equal(signInDialog(), null);
		assert.equal(authPayloads.length, 0);

		await act(async () => signInBtn()!.click());
		assert(signInDialog());
		await act(async () => signInContinueBtn()!.click());
		assert.equal(signInDialog(), null);
		assert.deepEqual(authPayloads[0], { action: "start" });
		assert.deepEqual(opened, [authUrl]);
		assert.equal(authStatusText(), "Waiting for Google sign-in…");
		assert(copyLinkBtn());
		assert(cancelAuthBtn());
		assert(callbackInput());
		assert.match(document.body.textContent ?? "", /sign-in redirect goes to the machine running LearnHarness/);

		await act(async () => copyLinkBtn()!.click());
		assert.deepEqual(copied, [authUrl]);
		assert.equal(copyLinkBtn()!.textContent, "Copied");

		const input = callbackInput()!;
		const pasted = "http://127.0.0.1:45678/?state=abc&code=4%2Fxyz";
		await act(async () => {
			Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, pasted);
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => {
			input.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		});
		assert.deepEqual(authPayloads[1], {
			action: "callback",
			callbackUrl: pasted,
			attemptId: "att-1",
		});
		assert.equal(authStatusText(), "Signed in with Google account");
		assert(signOutBtn());
		assert.equal(modelsSummary(), "Loading Antigravity models…");
		assert.equal(refreshModelsBtn()?.closest("details"), null);
		assert.equal(statusLabel(), "CLI installed v1.5.20");
		await act(async () => delay(350));
		assert.equal(modelsSummary(), "2 models available");
		assert.equal(statusLabel(), "Ready v1.5.20");
		authState.accountEmail = "learner@example.com";
		await act(async () => checkAgainBtn()!.click());
		assert.equal(authStatusText(), "Signed in with Google account learner@example.com");

		assert.equal(advanced().getAttribute("open"), null);
		assert.equal(signOutBtn()?.closest("details"), advanced());
		assert.equal(checkAgainBtn()?.closest("details"), advanced());
		openAdvanced();
		await act(async () => signOutBtn()!.click());
		assert.deepEqual(authPayloads[2], { action: "logout" });
		assert.equal(authStatusText(), "Not signed in");
		assert(signInBtn());

		await act(async () => signInBtn()!.click());
		assert(signInDialog());
		assert.equal(authPayloads.length, 3);
		await act(async () => signInCancelBtn()!.click());
		assert.equal(signInDialog(), null);
	} finally {
		(window as unknown as { open: typeof window.open }).open = originalOpen;
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
	}
});

test("Cancel button sends cancel action during active Google sign-in", async () => {
	const authPayloads: Array<Record<string, unknown>> = [];
	fixture({
		getStatus: async () =>
			Response.json(
				makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.0",
					auth: {
						signedIn: false,
						phase: "waiting",
						attemptId: "att-cancel",
						authUrl: "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=s&redirect_uri=http%3A%2F%2F127.0.0.1%3A23456%2F",
						error: null,
					},
				}),
			),
		postAuth: async (body) => {
			authPayloads.push(body);
			return Response.json(
				makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.0",
					auth: {
						signedIn: false,
						phase: "cancelled",
						attemptId: "att-cancel",
						authUrl: null,
						error: null,
					},
				}),
			);
		},
	});

	await mount();
	assert(cancelAuthBtn());
	await act(async () => cancelAuthBtn()!.click());
	assert.deepEqual(authPayloads, [{ action: "cancel", attemptId: "att-cancel" }]);
	assert(signInBtn());
});

test("Refresh model list button posts to /api/antigravity/models when signed in and updates model summary", async () => {
	let modelCount = 1;
	const calls = fixture({
		getStatus: async () =>
			Response.json(
				makeStatus({
					state: "ready",
					source: "managed",
					version: "1.5.2",
					managedInstalled: true,
					auth: { signedIn: true, phase: "succeeded", attemptId: "att-1", authUrl: null, error: null },
					models: { count: modelCount, updatedAt: "2026-11-15T00:00:00.000Z", discovering: false, error: null },
				}),
			),
		postModels: async () => {
			modelCount = 4;
			return Response.json(
				makeStatus({
					state: "ready",
					source: "managed",
					version: "1.5.2",
					managedInstalled: true,
					auth: { signedIn: true, phase: "succeeded", attemptId: "att-1", authUrl: null, error: null },
					models: { count: modelCount, updatedAt: "2026-11-15T00:05:00.000Z", discovering: false, error: null },
				}),
			);
		},
	});

	await mount();
	assert.equal(modelsSummary(), "1 model available");
	assert.equal(refreshModelsBtn()?.closest("details"), advanced());

	openAdvanced();
	await act(async () => refreshModelsBtn()!.click());
	assert(calls.includes("POST /api/antigravity/models"));
	assert.equal(modelsSummary(), "4 models available");

	const text = document.body.textContent ?? "";
	assert.doesNotMatch(text, /Auto-detects|Antigravity controls billing and quota externally/i);
	assert.doesNotMatch(text, /Verify AI claims independently/i);
	assert.doesNotMatch(text, /third-party apps|suspension or termination/i);
});

test("antigravityStatusLabel prioritizes busy install over updates, keeps status across transient poll failures, aborts stale polls on mutations, and preserves dirty binary draft path", async () => {
	assert.equal(
		antigravityStatusLabel(makeStatus({ busy: true, updates: { busy: true, eligible: true, lastAttemptAt: null, lastSuccessAt: null, error: null } })),
		"Installing CLI…",
	);

	let pollCalls = 0;
	let stalePollAborted = false;
	let markPoll2Started!: () => void;
	const poll2Started = new Promise<void>((resolve) => {
		markPoll2Started = resolve;
	});
	const calls = fixture({
		getStatus: async (init) => {
			pollCalls++;
			if (pollCalls === 1) {
				return Response.json(makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.20",
					auth: {
						signedIn: false,
						phase: "waiting",
						attemptId: "att-poll",
						authUrl: "https://accounts.google.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2F",
						error: null,
					},
				}));
			}
			if (pollCalls === 2) {
				markPoll2Started();
				// Simulate a slow in-flight poll when user clicks Cancel -> must be aborted, never overwrite mutation result.
				return new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						stalePollAborted = true;
						reject(new DOMException("Aborted", "AbortError"));
					});
				});
			}
			return Response.json(makeStatus({ state: "ready", source: "cli", version: "1.5.20" }));
		},
		postAuth: async () => Response.json(makeStatus({
			state: "ready",
			source: "cli",
			version: "1.5.20",
			auth: { signedIn: false, phase: "cancelled", attemptId: "att-poll", authUrl: null, error: null },
		})),
		postInstall: async () => Response.json(makeStatus({ busy: true, install: { phase: "downloading" } }), { status: 202 }),
	});
	await mount();
	openAdvanced();
	await poll2Started;
	await act(async () => cancelAuthBtn()!.click());
	assert.equal(stalePollAborted, true, "mutation must abort in-flight status poll");
	assert(signInBtn());
	void calls;

	// Dirty draftPath is preserved when background settings refresh arrives.
	const input = pathInput()!;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
		setter.call(input, "C:\\custom\\typed\\agy.exe");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await act(async () => {
		const { notifySettingsSaved } = await import("../components/settings-signal.ts");
		notifySettingsSaved("antigravity");
		await delay(20);
	});
	assert.equal(pathInput()!.value, "C:\\custom\\typed\\agy.exe");
});

test("transient poll errors preserve active status and schedule backoff retry without stopping poll", async () => {
	let pollCalls = 0;
	fixture({
		getStatus: async () => {
			pollCalls++;
			if (pollCalls === 1) return Response.json(makeStatus());
			if (pollCalls === 2) return Response.error();
			return Response.json(makeStatus({ state: "ready", source: "cli", version: "1.5.20" }));
		},
		postInstall: async () => Response.json(makeStatus({ busy: true, install: { phase: "downloading" } }), { status: 202 }),
	});
	await mount();
	await act(async () => installBtn()!.click());
	assert.equal(statusLabel(), "Installing CLI…");
	await act(async () => delay(350)); // poll 2 fails transiently -> must keep "Installing CLI…"
	assert.equal(statusLabel(), "Installing CLI…");
	await act(async () => delay(700)); // backoff retry succeeds on poll 3
	assert.equal(statusLabel(), "CLI installed v1.5.20");
});

test("Advanced keeps usage settings and terms together and saves each switch", async () => {
	const savedPayloads: Array<Record<string, unknown>> = [];
	fixture({
		getStatus: async () =>
			Response.json(
				makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.26",
					auth: { signedIn: true, phase: "succeeded", attemptId: "att-1", authUrl: null, error: null },
					models: { count: 5, updatedAt: "2026-12-08T00:00:00.000Z", discovering: false, error: null },
				}),
			),
	});
	const origFetch = globalThis.fetch;
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/settings/antigravity" && init?.method === "PUT") {
			savedPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
		}
		return origFetch(url, init);
	}) as typeof fetch;

	const riskSummary = () => document.querySelector('[data-testid="antigravity-risk-summary"]');
	const riskWhyButton = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-risk-why"]');
	const riskDialog = () => document.querySelector('[data-testid="antigravity-risk-dialog"]');
	const telemetryWarning = () => document.querySelector('[data-testid="antigravity-telemetry-warning"]');

	await mount();
	assert.match(document.querySelector('[data-testid="antigravity-installation"]')?.textContent ?? "", /Antigravity \(beta\)/);
	assert.equal(advanced().getAttribute("open"), null);
	assert.equal(signInDialog(), null);
	assert.equal(riskDialog(), null);
	assert.equal(disableTelemetryToggle()?.closest("details"), advanced());
	assert.equal(disableTelemetryToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(termsNotice()?.closest("details"), advanced());
	assert.equal(riskSummary()?.closest("details"), null);
	assert.equal(
		document.querySelectorAll('[data-testid="antigravity-risk-summary"], [data-testid="antigravity-installation"] details')[0],
		riskSummary(),
		"risk notice should sit above Advanced",
	);
	assert(riskSummary()?.className.split(/\s+/).includes("text-warning"), "risk notice should stay warning-orange at Low");
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Low \(not zero\)\./);
	assert.doesNotMatch(riskSummary()?.textContent ?? "", /Risky usage options enabled/);
	assert.equal(riskWhyButton()?.closest("details"), null);
	assert.equal(telemetryWarning(), null);

	await act(async () => riskWhyButton()!.click());
	assert.equal(advanced().getAttribute("open"), null);
	const whyDialog = riskDialog()!;
	assert(whyDialog, "Why? button should open explanation dialog");
	assert.match(whyDialog.textContent ?? "", /in beta—proceed with caution/i);
	assert.match(whyDialog.textContent ?? "", /Section 6\(b\)/);
	assert.match(whyDialog.textContent ?? "", /Low \(default\):/);
	assert.match(whyDialog.textContent ?? "", /Moderate:/);
	assert.match(whyDialog.textContent ?? "", /Auto-retry empty responses/);
	assert.match(whyDialog.textContent ?? "", /Moderate to high:/);
	assert.match(whyDialog.textContent ?? "", /appeal process/);
	assert.match(whyDialog.textContent ?? "", /single-appeal policy/i);
	assert.match(whyDialog.textContent ?? "", /permanent Antigravity suspension/i);
	assert.match(whyDialog.textContent ?? "", /Gemini API key/i);
	assert(whyDialog.querySelector('a[href="https://antigravity.google/terms/"]'));
	const detailsToggle = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-risk-details-toggle"]');
	const riskDetails = () => document.querySelector('[data-testid="antigravity-risk-details"]');
	assert.equal(riskDetails(), null);
	assert.match(detailsToggle()?.textContent ?? "", /Full technical assessment/);

	await act(async () => detailsToggle()!.click());
	assert(riskDetails(), "clicking Full technical assessment should render offline technical details");
	assert.match(detailsToggle()?.textContent ?? "", /Back to summary/);
	assert.match(riskDetails()?.textContent ?? "", /Remaining Risk Factors in Default Mode/);
	assert.match(riskDetails()?.textContent ?? "", /Default-Mode Mitigations Already Active/);
	assert.match(riskDetails()?.textContent ?? "", /Single-appeal policy:/);
	assert.match(riskDetails()?.textContent ?? "", /Gemini API key/);

	await act(async () => detailsToggle()!.click());
	assert.equal(riskDetails(), null);
	assert.match(detailsToggle()?.textContent ?? "", /Full technical assessment/);

	await act(async () => detailsToggle()!.click());
	assert(riskDetails());
	await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-risk-dialog-close"]')!.click());
	assert.equal(riskDialog(), null);

	await act(async () => riskWhyButton()!.click());
	assert.equal(riskDetails(), null, "reopening Why? should reset back to summary view");
	await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-risk-dialog-close"]')!.click());
	assert.equal(riskDialog(), null);

	openAdvanced();
	const notice = termsNotice()!;
	assert.equal(document.querySelector('[data-testid="antigravity-advanced-options"]')?.firstElementChild, notice);
	const usageNotices = advanced().querySelectorAll('[data-testid="antigravity-usage-notice"]');
	assert.equal(usageNotices.length, 1);
	assert.match(usageNotices[0]?.textContent ?? "", /off by default/);
	assert.match(usageNotices[0]?.textContent ?? "", /interpretation and enforcement may change/);
	assert.match(usageNotices[0]?.textContent ?? "", /without affecting your broader Google account/);
	assert(usageNotices[0]?.querySelector('a[href="https://antigravity.google/terms/"]'));
	assert(notice.querySelector('a[href="https://antigravity.google/terms"]'));
	assert(notice.querySelector('a[href="https://www.anthropic.com/legal/commercial-terms"]'));
	assert.match(notice.textContent ?? "", /single-user/i);

	await act(async () => disableTelemetryToggle()!.click());
	assert.equal(disableTelemetryToggle()?.getAttribute("aria-checked"), "false");
	assert.equal(savedPayloads.at(-1)?.disableTelemetry, false);
	assert.equal(savedPayloads.at(-1)?.allowBackgroundUse, false);
	assert.equal(telemetryWarning()?.closest("details"), advanced());
	assert.match(telemetryWarning()?.textContent ?? "", /telemetry may be sent to Google/i);
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Low \(not zero\)\./);
	assert.doesNotMatch(riskSummary()?.textContent ?? "", /Risky usage options enabled/);

	assert.equal(allowBackgroundUseToggle()?.closest("details"), advanced());
	assert.equal(allowBackgroundUseToggle()?.getAttribute("aria-checked"), "false");

	await act(async () => allowBackgroundUseToggle()!.click());
	assert.equal(allowBackgroundUseToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(savedPayloads.at(-1)?.allowBackgroundUse, true);
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Moderate to high\./);
	assert.equal(riskSummary()?.closest("details"), null);
	assert.equal(
		document.querySelectorAll('[data-testid="antigravity-risk-summary"], [data-testid="antigravity-installation"] details')[0],
		riskSummary(),
		"risk notice should sit above Advanced",
	);
	assert.match(riskSummary()?.textContent ?? "", /Risky usage options enabled/);

	assert.equal(ackContextPreloadingToggle()?.closest("details"), advanced());
	assert.equal(ackContextPreloadingToggle()?.getAttribute("aria-checked"), "false");
	await act(async () => ackContextPreloadingToggle()!.click());
	assert.equal(ackContextPreloadingToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(savedPayloads.at(-1)?.ackContextPreloading, true);
	assert.equal(riskSummary()?.closest("details"), null);
	assert.equal(
		document.querySelectorAll('[data-testid="antigravity-risk-summary"], [data-testid="antigravity-installation"] details')[0],
		riskSummary(),
		"risk notice should sit above Advanced",
	);
	assert(riskSummary(), "show a reminder while a usage option is enabled");

	await act(async () => allowBackgroundUseToggle()!.click());
	assert.equal(allowBackgroundUseToggle()?.getAttribute("aria-checked"), "false");
	assert.equal(savedPayloads.at(-1)?.allowBackgroundUse, false);
	assert.match(riskSummary()?.textContent ?? "", /Risky usage options enabled/);
	assert.match(riskSummary()?.textContent ?? "", /Moderate\./);

	await act(async () => ackContextPreloadingToggle()!.click());
	assert.equal(ackContextPreloadingToggle()?.getAttribute("aria-checked"), "false");
	assert.equal(savedPayloads.at(-1)?.ackContextPreloading, false);
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Low \(not zero\)\./);
	assert.doesNotMatch(riskSummary()?.textContent ?? "", /Risky usage options enabled/);

	assert.equal(autoRetryEmptyResponsesToggle()?.closest("details"), advanced());
	assert.equal(autoRetryEmptyResponsesToggle()?.getAttribute("aria-checked"), "false");
	await act(async () => autoRetryEmptyResponsesToggle()!.click());
	assert.equal(autoRetryEmptyResponsesToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(savedPayloads.at(-1)?.autoRetryEmptyResponses, true);
	assert.match(riskSummary()?.textContent ?? "", /Moderate\./);
	assert.match(riskSummary()?.textContent ?? "", /Risky usage options enabled/);
	await act(async () => autoRetryEmptyResponsesToggle()!.click());
	assert.equal(autoRetryEmptyResponsesToggle()?.getAttribute("aria-checked"), "false");
	assert.equal(savedPayloads.at(-1)?.autoRetryEmptyResponses, false);
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Low \(not zero\)\./);
	assert.doesNotMatch(riskSummary()?.textContent ?? "", /Risky usage options enabled/);

	assert.equal(allowPluginInferenceToggle()?.closest("details"), advanced());
	assert.equal(allowPluginInferenceToggle()?.getAttribute("aria-checked"), "false");
	await act(async () => allowPluginInferenceToggle()!.click());
	assert.equal(allowPluginInferenceToggle()?.getAttribute("aria-checked"), "true");
	assert.equal(savedPayloads.at(-1)?.allowPluginInference, true);
	assert.match(riskSummary()?.textContent ?? "", /Moderate\./);
	assert.equal(riskSummary()?.closest("details"), null);
	assert.equal(
		document.querySelectorAll('[data-testid="antigravity-risk-summary"], [data-testid="antigravity-installation"] details')[0],
		riskSummary(),
		"risk notice should sit above Advanced",
	);
	assert(riskSummary(), "show a reminder while a usage option is enabled");

	await act(async () => allowBackgroundUseToggle()!.click());
	assert(riskSummary(), "show a reminder while a usage option is enabled");

	await act(async () => ackContextPreloadingToggle()!.click());
	assert(riskSummary(), "show a reminder while a usage option is enabled");

	await act(async () => allowBackgroundUseToggle()!.click());
	await act(async () => ackContextPreloadingToggle()!.click());
	await act(async () => allowPluginInferenceToggle()!.click());
	assert.equal(allowPluginInferenceToggle()?.getAttribute("aria-checked"), "false");
	assert.equal(savedPayloads.at(-1)?.allowPluginInference, false);
	assert.match(riskSummary()?.textContent ?? "", /Current risk of violating the Antigravity Terms of Service: Low \(not zero\)\./);
	assert.doesNotMatch(riskSummary()?.textContent ?? "", /Risky usage options enabled/);

	await act(async () => disableTelemetryToggle()!.click());
	assert.equal(telemetryWarning(), null);
});


test("account usage shows every window in one line beside Refresh usage, and ?? without loaded usage or verified account metadata", async () => {
	let current = makeStatus({
		state: "ready", source: "cli", version: "1.5.27",
		auth: { signedIn: true, phase: "idle", attemptId: null, authUrl: null, error: null, accountEmail: "learner@example.com" },
		models: { count: 5, updatedAt: null, discovering: false, error: null },
		usage: [
			{ name: "Gemini", models: [], buckets: [
				{ id: "gemini-week", name: "Weekly", window: "weekly", remainingFraction: 0.38, resetAt: "2026-12-10T12:00:00Z" },
				{ id: "gemini-short", name: "5 hours", window: "5h", remainingFraction: 0.99, resetAt: null },
			] },
			{ name: "Claude / GPT", models: [], buckets: [
				{ id: "claude-week", name: "Weekly", window: "weekly", remainingFraction: 0, resetAt: null },
			] },
		],
	});
	fixture({ getStatus: async () => Response.json(current) });
	await mount();
	const usage = () => document.querySelector('[data-testid="antigravity-usage"]');
	assert.equal(authStatusText(), "Signed in with Google account learner@example.com");
	assert.equal(usage()!.textContent, "Gemini: 5h 99% · week 38% | Claude / GPT: week 0%");
	assert.equal(usage()!.nextElementSibling, checkUsageBtn(), "Refresh usage should follow the usage line");
	assert.equal(checkUsageBtn()!.parentElement?.querySelector('[role="status"]'), null, "Refresh usage should sit below the status line");
 assert.equal(usage()!.closest("details"), null);
 assert.equal(advanced().hasAttribute("open"), false);
	assert.equal(checkUsageBtn()!.textContent, "Refresh usage");
	assert.equal(usage()!.className.includes("text-muted-foreground"), true, "usage numbers stay grey");
	assert.equal(usage()!.querySelector(".text-foreground"), null);
	const lastAccountUsage = current.usage;
	current = { ...current, usage: [
		{ name: "Gemini", models: [], buckets: [
			{ id: "g5", name: "5h", window: "5h", remainingFraction: null, resetAt: null },
			{ id: "gw", name: "Week", window: "weekly", remainingFraction: 0, resetAt: null },
		] },
		{ name: "Shared Workspace", models: [], buckets: [] },
	] };
	await act(async () => checkAgainBtn()!.click());
	assert.equal(quotaUsageLine(), "Gemini: 5h ?? · week 0% | Shared Workspace: Usage unavailable");
	current = { ...current, usage: [] };
	await act(async () => checkAgainBtn()!.click());
	assert.equal(quotaUsageLine(), unknownQuotaUsage);
	current = { ...current, usage: null };
	await act(async () => checkAgainBtn()!.click());
	assert.equal(quotaUsageLine(), unknownQuotaUsage);
	current = { ...current, usage: lastAccountUsage, auth: { ...current.auth, accountEmail: null } };
	await act(async () => checkAgainBtn()!.click());
	assert.equal(authStatusText(), "Signed in with Google account");
	assert.equal(quotaUsageLine(), unknownQuotaUsage, "unconfirmed account usage never leaks");
});


test("UI handles missing navigator.clipboard, rolls back failed path Clear, suppresses needsInstall on error, and sends refresh header on manual check", async () => {
	const refreshHeaders: Array<string | null> = [];
	const origClipboard = navigator.clipboard;
	Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
	try {
		let failNextPut = false;
		fixture({
			getStatus: async (init) => {
				refreshHeaders.push(new Headers(init?.headers).get("x-learnharness-antigravity-refresh"));
				return Response.json(
					makeStatus({
						state: "error",
						source: null,
						error: "Configured custom binary path was not found.",
						auth: {
							signedIn: false,
							phase: "waiting",
							attemptId: "att-clip",
							authUrl: "https://accounts.google.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=http%3A%2F%2Flocalhost%3A43210%2Fauth%2Fcallback",
							error: null,
						},
					}),
				);
			},
			putSettings: async () => {
				if (failNextPut) return new Response(null, { status: 500 });
				return Response.json({
					settings: { version: 1, antigravity: { enabled: true, binaryPath: "/custom/agy" } },
				});
			},
		}, { enabled: true, binaryPath: "/custom/agy" });
		await mount();
		assert.equal(
			(document.body.textContent ?? "").includes("Install the Antigravity CLI on the machine"),
			false,
		);
		await act(async () => checkAgainBtn()!.click());
		assert.equal(refreshHeaders.at(-1), "1");
		const copyBtn = document.querySelector<HTMLButtonElement>('[data-testid="antigravity-auth-copy"]');
		assert(copyBtn);
		await act(async () => copyBtn.click());
		assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /clipboard/i);

		openAdvanced();
		failNextPut = true;
		await act(async () => pathClearBtn()!.click());
		assert.equal(pathInput()?.value, "/custom/agy", "Clear must roll back draftPath when save fails");
	} finally {
		Object.defineProperty(navigator, "clipboard", { value: origClipboard, configurable: true });
	}
});

test("Refresh usage button sits in the main row when signed in and ready, and initial mount omits refresh header", async () => {
	const refreshHeaders: Array<string | null> = [];
	let signedIn = false;
	let fetched = false;
	fixture({
		getStatus: async (init) => {
			const refreshHeader = new Headers(init?.headers).get("x-learnharness-antigravity-refresh");
			refreshHeaders.push(refreshHeader);
			if (refreshHeader === "1") fetched = true;
			return Response.json(
				makeStatus({
					state: "ready",
					source: "cli",
					version: "1.5.27",
					auth: {
						signedIn,
						phase: "idle",
						attemptId: null,
						authUrl: null,
						error: null,
						accountEmail: signedIn && fetched ? "learner@example.com" : null,
					},
					models: { count: 2, updatedAt: null, discovering: false, error: null },
					usage:
						signedIn && fetched
							? [
								{ name: "Gemini Models", models: [], buckets: [
									{ id: "g-5h", name: "5 hours", window: "5h", remainingFraction: 1, resetAt: null },
									{ id: "g-week", name: "Weekly", window: "weekly", remainingFraction: 0.05, resetAt: null },
								] },
								{ name: "Claude and GPT models", models: [], buckets: [
									{ id: "cg-5h", name: "5 hours", window: "5h", remainingFraction: 1, resetAt: null },
									{ id: "cg-week", name: "Weekly", window: "weekly", remainingFraction: 0.79, resetAt: null },
								] },
							]
							: null,
				}),
			);
		},
	});
	await mount();
	assert.equal(refreshHeaders[0], null);
	assert.equal(checkUsageBtn(), null, "Refresh usage must not appear before sign-in");
	assert.equal(quotaUsageLine(), undefined);

	await act(async () => root?.unmount());
	host?.remove();

	signedIn = true;
	await mount();
	assert.equal(refreshHeaders.at(-1), null, "mount while signed in must not force refresh");
	assert.equal(quotaUsageLine(), unknownQuotaUsage);
	assert.equal(refreshHeaders.filter((header) => header === "1").length, 0, "placeholders do not trigger account probes");
	assert(checkUsageBtn(), "Refresh usage must render when signed in and ready");
	assert.equal(checkUsageBtn()!.closest("details"), null, "Refresh usage must sit outside Advanced");
	await act(async () => checkUsageBtn()!.click());
	assert.equal(refreshHeaders.at(-1), "1");
	assert.equal(authStatusText(), "Signed in with Google account learner@example.com");
	assert.equal(quotaUsageLine(), "Gemini Models: 5h 100% · week 5% | Claude and GPT models: 5h 100% · week 79%");
	assert.equal(refreshHeaders.filter((header) => header === "1").length, 1, "only the explicit click refreshes usage");
});

test("an older chat-ready CLI shows the account requirement and no misleading Refresh usage button", async () => {
	const calls = fixture({
		getStatus: async () => Response.json(makeStatus({
			state: "ready", source: "cli", version: "1.5.27", usageUnavailableReason: "cli-version",
			auth: { signedIn: true, phase: "idle", attemptId: null, authUrl: null, error: null },
			models: { count: 2, updatedAt: null, discovering: false, error: null },
		})),
	});
	await mount();
	assert.equal(checkUsageBtn(), null);
	assert.match(quotaUsageLine() ?? "", /require Antigravity CLI 1\.5\.28 or newer\. Chat is still available\./);
	assert.equal(calls.filter((call) => call === "GET /api/antigravity").length, 1, "only the ordinary status read");
});

test("Antigravity ToS risk documentation exists and is linked from docs/antigravity.md", () => {
	const rootDir = path.resolve(import.meta.dirname, "..");
	const riskDoc = fs.readFileSync(path.join(rootDir, "docs", "antigravity-tos-risks.md"), "utf8");
	const mainDoc = fs.readFileSync(path.join(rootDir, "docs", "antigravity.md"), "utf8");
	assert.match(riskDoc, /Section 6\(b\)/);
	assert.match(riskDoc, /Single-appeal policy/i);
	assert.match(riskDoc, /\*\*Low\*\* \*\(default\)\*/);
	assert.match(riskDoc, /Gemini API key/);
	assert.match(mainDoc, /antigravity-tos-risks\.md/);
});

test("Follow cheap slot clears a chosen compaction model", async () => {
	const puts: Record<string, unknown>[] = [];
	const calls = fixture({}, { enabled: true, compactionModel: { provider: "openai", id: "gpt-5.6-luna" } });
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/settings/antigravity") puts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
		if (url === "/api/models") return Response.json({ models: [], providers: [], slots: { strong: null, cheap: null, vision: null }, defaults: null, rolePins: {} });
		return realFetch(url, init);
	}) as typeof fetch;
	await mount();
	openAdvanced();
	const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-compaction-model"]')!;
	assert.match(trigger().textContent ?? "", /gpt-5\.6-luna/i);
	await act(async () => trigger().click());
	await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-compaction-follow-cheap"]')!.click());
	assert.equal(puts.length, 1);
	assert.equal("compactionModel" in puts[0]!, false, "following the cheap slot drops the saved pick");
	assert.doesNotMatch(trigger().textContent ?? "", /luna/i);
	void calls;
});

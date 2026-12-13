import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AntigravityInstallationStatus, antigravityStatusLabel } from "../components/settings/antigravity-status.tsx";
import { AntigravityUsage } from "../components/settings/antigravity-usage.tsx";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const button = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-check-again"]');
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
const label = () => document.querySelector('[role="status"]')?.textContent;
function fixture(failSave = false) {
	const calls: string[] = [];
	let on = false;
	globalThis.fetch = (async (url, init) => {
		calls.push(`${init?.method ?? "GET"} ${url}`);
		if (url === "/api/settings") return Response.json({ settings: { version: 1, ...(on ? { antigravity: { enabled: true } } : {}) } });
		if (url === "/api/settings/antigravity") {
			assert.equal(init?.method, "PUT");
			if (failSave) return new Response(null, { status: 500 });
			on = JSON.parse(String(init?.body)).enabled;
			return Response.json({ settings: { version: 1, antigravity: { enabled: on } } });
		}
		assert(on, "disabled Antigravity must not probe");
		assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
		assert.equal(init?.cache, "no-store");
		if (url === "/api/antigravity?refresh=cached") return Response.json({ state: "update-required", version: "1.5.28-rc.1", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION });
		assert.equal(url, "/api/antigravity");
		return Response.json({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, modelCount: 2 });
	}) as typeof fetch;
	return calls;
}
async function mount() {
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<AntigravityInstallationStatus />));
}
afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("initial off toggle hides the enabled-only native permissions caveat and discovery", () => {
	const html = renderToStaticMarkup(<AntigravityInstallationStatus />);
	assert.match(html, /aria-checked="false"/);
	assert(!html.includes("LearnHarness approval"));
	assert(!html.includes("Check again"));
});

test("missing opt-in is off, persisted enable precedes version check, explicit recheck refreshes metadata, and off hides status", async () => {
	const calls = fixture(); await mount();
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button());
	assert.deepEqual(calls, ["GET /api/settings"]);
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.equal(label(), "Version 1.5.28-rc.1 · update required");
	assert(calls.indexOf("PUT /api/settings/antigravity") < calls.indexOf("GET /api/antigravity?refresh=cached"));
	assert.match(document.body.textContent ?? "", /Requires v1\.5\.28\+/);
	assert.match(document.body.textContent ?? "", /no background process required/);
	assert.match(document.body.textContent ?? "", /not a guarantee of quota or successful inference/);
	assert.match(document.body.textContent ?? "", /Antigravity controls billing/);
	assert.match(document.body.textContent ?? "", /Actions already allowed by the CLI may not request LearnHarness approval/);
	assert(document.querySelector("strong")?.textContent?.includes("Install and sign in"));
	assert.equal(document.querySelector("a")?.getAttribute("href"), "https://antigravity.google/docs/getting-started");
	await act(async () => button()!.click());
	assert.equal(label(), "Version 1.5.28 · 2 models discovered");
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button()); assert.equal(label(), undefined);
	assert(!(document.body.textContent ?? "").includes("LearnHarness approval"));
	assert.equal(calls.filter(call => call.startsWith("GET /api/antigravity")).length, 2);
});

test("failed opt-in stays off and never probes", async () => {
	const calls = fixture(true); await mount();
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button());
	assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Could not save/);
	assert(!calls.some(call => call.startsWith("GET /api/antigravity")));
});

test("installation status does not claim model access merely from the minimum version", () => {
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, catalogError: "Discovery failed" }), "Version 1.5.28 · meets minimum");
});

const usageButton = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-usage"] button');
const usageText = () => document.querySelector('[data-testid="antigravity-usage"]')?.textContent ?? "";

test("settings only refreshes usage on its own click and displays measured, missing and info-only groups", async () => {
	const calls: string[] = [];
	let completeUsage!: (response: Response) => void;
	const response = new Promise<Response>(resolve => { completeUsage = resolve; });
	globalThis.fetch = (async (url, init) => {
		calls.push(String(url));
		if (url === "/api/settings") return Response.json({ settings: { antigravity: { enabled: true } } });
		if (url === "/api/antigravity/usage") {
			assert.equal(init?.method, "POST");
			assert.equal(init?.cache, "no-store");
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			return response;
		}
		assert(String(url).startsWith("/api/antigravity"));
		return Response.json({ state: "meets-minimum", version: "1.5.30", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, modelCount: 2 });
	}) as typeof fetch;
	await mount();
	assert.deepEqual(calls, ["/api/settings", "/api/antigravity?refresh=cached"]);
	assert.equal(usageButton()?.disabled, false);
	await act(async () => button()!.click());
	assert(!calls.includes("/api/antigravity/usage"), "ordinary installation checks are not usage checks");
	await act(async () => { usageButton()!.click(); usageButton()!.click(); });
	assert.match(usageText(), /Checking…/);
	assert.equal(usageButton()?.disabled, true);
	assert.equal(calls.filter(call => call === "/api/antigravity/usage").length, 1);
	await act(async () => completeUsage(Response.json({ state: "available", checkedAt: "2026-12-13T10:17:00.000Z", groups: [
		{ name: "Reported models", buckets: [{ name: "Empty", window: "hour", remainingFraction: 0 }, { name: "Tiny", remainingFraction: 0.00001 }, { name: "Nearly full", remainingFraction: 0.99999 }, { name: "Unknown" }, { name: "Count", remainingAmount: 14 }] },
		{ name: "Organization workspace", buckets: [] },
	] })));
	assert.equal(usageButton()?.disabled, false);
	assert.match(usageText(), /Last checked:.*Reported models.*Organization workspace.*Quota details unavailable/);
	const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
	const buckets = document.querySelectorAll('[data-testid="antigravity-usage"] ul > li > ul > li');
	assert.deepEqual(Array.from(buckets, bucket => bucket.textContent), [
		`Empty (hour): ${percent.format(0)} remaining`,
		`Tiny: <${percent.format(0.001)} remaining`,
		`Nearly full: >${percent.format(0.999)} remaining`,
		"Unknown: Unavailable",
		`Count: ${(14).toLocaleString()} remaining`,
	]);
	assert.match(document.querySelector('[data-testid="antigravity-usage"] time')?.outerHTML ?? "", /datetime="2026-12-13T10:17:00\.000Z"/i);
	assert(!/Gemini|Claude|GPT/.test(usageText()), "model groups are never invented");
});

test("check and reset times age locally and keep their ISO time without asking for quota again", async t => {
	const checkedAt = "2026-12-13T10:17:00.000Z";
	const resetAt = "2026-12-13T12:17:00.000Z";
	const weeklyReset = "2026-12-16T10:17:00.000Z";
	const base = Date.parse(checkedAt);
	let now = base;
	t.mock.method(Date, "now", () => now);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const calls: string[] = [];
	globalThis.fetch = (async (url, init) => {
		calls.push(String(url));
		assert.equal(init?.method, "POST");
		return Response.json({ state: "available", checkedAt, groups: [
			{ name: "Reported pool", buckets: [
				{ name: "Current limit", remainingFraction: 0.5, resetAt },
				{ name: "Week", remainingFraction: 0, resetAt: weeklyReset },
				{ name: "No reset", remainingFraction: 0.2 },
			] },
		] });
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<AntigravityUsage ready />));
	assert.equal(calls.length, 0);
	await act(async () => usageButton()!.click());
	const time = host.querySelector("time")!;
	const [, reset, weekly] = host.querySelectorAll("time");
	assert.equal(host.querySelectorAll("time").length, 3, "missing reset gets no time or fallback date");
	assert.ok(reset && weekly);
	const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	const stamp = (element: Element) => element.getAttribute(element.getAttributeNames().find(name => name.toLowerCase() === "datetime") ?? "datetime");
	assert.equal(stamp(time), checkedAt);
	assert.equal(time.getAttribute("title"), null);
	assert.equal(time.textContent, relative.format(0, "second"));
	assert.equal(reset.getAttribute("title"), null);
	assert.equal(stamp(reset), resetAt);
	assert.equal(stamp(weekly), weeklyReset);
	assert.equal(reset.textContent, relative.format(2, "hour"));
	assert.equal(weekly.textContent, relative.format(3, "day"));
	for (const [amount, unit, milliseconds] of [
		[1, "minute", 60_000],
		[2, "hour", 7_200_000],
		[3, "day", 259_200_000],
	] as const) {
		now = base + milliseconds;
		await act(async () => t.mock.timers.tick(60_000));
		assert.equal(time.textContent, relative.format(-amount, unit));
		assert.equal(stamp(time), checkedAt);
		assert.equal(stamp(reset), resetAt);
		assert.equal(reset.textContent, unit === "minute" ? relative.format(1, "hour")
			: unit === "hour" ? relative.format(0, "second") : relative.format(-2, "day"));
		assert.match(reset.parentElement!.textContent ?? "", unit === "day" ? /Scheduled reset:/ : /Resets /);
		assert.equal(weekly.textContent, unit === "day" ? relative.format(0, "second") : relative.format(2, "day"));
	}
	assert.deepEqual(calls, ["/api/antigravity/usage"]);
	await act(async () => root!.unmount());
	root = undefined;
});

test("an upcoming reset crosses its exact local boundary without changing the saved quota", async t => {
	const checkedAt = "2026-12-13T10:17:00.000Z";
	const resetAt = "2026-12-13T10:17:31.000Z";
	const base = Date.parse(checkedAt);
	let now = base;
	t.mock.method(Date, "now", () => now);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let calls = 0;
	globalThis.fetch = (async () => {
		calls++;
		return Response.json({ state: "available", checkedAt, groups: [
			{ name: "Reported pool", buckets: [{ name: "Current limit", remainingFraction: 0, resetAt }] },
		] });
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<AntigravityUsage ready />));
	await act(async () => usageButton()!.click());
	const reset = host.querySelectorAll("time")[1]!;
	const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	const quota = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(0) + " remaining";
	assert.equal(reset.textContent, relative.format(1, "minute"));
	now = base + 30_999;
	await act(async () => t.mock.timers.tick(30_999));
	assert.equal(reset.textContent, relative.format(1, "minute"));
	now = base + 31_000;
	await act(async () => t.mock.timers.tick(1));
	assert.equal(reset.textContent, relative.format(0, "second"));
	assert.match(reset.parentElement!.textContent ?? "", /Resets /);
	now = base + 31_000 + 7_200_000;
	await act(async () => t.mock.timers.tick(60_000));
	assert.equal(reset.textContent, relative.format(-2, "hour"));
	assert.match(reset.parentElement!.textContent ?? "", /Scheduled reset:/);
	assert.ok(reset.parentElement?.textContent?.includes(quota));
	assert.equal(calls, 1);
	await act(async () => root!.unmount());
	root = undefined;
});

test("usage busy, unavailable and timeout are manual; disabling drops a late reply", async () => {
	let enabled = true, calls = 0;
	let pendingSignal: AbortSignal | undefined;
	let release!: (response: Response) => void;
	const pending = new Promise<Response>(done => { release = done; });
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/settings/antigravity") {
			enabled = JSON.parse(String(init?.body)).enabled;
			return Response.json({ settings: { antigravity: { enabled } } });
		}
		if (url === "/api/settings") return Response.json({ settings: { antigravity: { enabled } } });
		if (url === "/api/antigravity/usage") {
			calls++;
			if (calls === 1) return Response.json({ state: "busy" }, { status: 409 });
			if (calls === 2) return Response.json({ state: "unavailable", checkedAt: "2026-12-13T10:17:00.000Z" });
			if (calls === 3) return Response.json({ state: "timeout", checkedAt: "2026-12-13T10:17:25.000Z" });
			pendingSignal = init?.signal ?? undefined;
			return pending;
		}
		return Response.json({ state: "meets-minimum", version: "1.5.30", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION });
	}) as typeof fetch;
	await mount();
	await act(async () => usageButton()!.click());
	assert.match(usageText(), /busy.*Try again/);
	assert.equal(calls, 1);
	await act(async () => usageButton()!.click());
	assert.match(usageText(), /Usage unavailable.*Last checked/);
	assert.equal(calls, 2);
	await act(async () => usageButton()!.click());
	assert.match(usageText(), /Usage check timed out.*Refresh usage again.*Last checked/);
	assert.doesNotMatch(usageText(), /Usage unavailable/);
	assert.equal(calls, 3);
	await act(async () => usageButton()!.click());
	assert.match(usageText(), /Checking/);
	await act(async () => toggle().click());
	assert(!usageButton());
	assert.equal(pendingSignal?.aborted, true);
	await act(async () => release(Response.json({ state: "available", checkedAt: "2026-12-13T10:17:00.000Z", groups: [{ name: "Stale quota", buckets: [] }] })));
	await act(async () => toggle().click());
	assert(usageButton());
	assert(!/Stale quota|Last checked/.test(usageText()));
	assert.equal(calls, 4);
});

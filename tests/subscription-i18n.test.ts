/** Subscription i18n drift guards (i18n wave, subscriptions increment). THE
 *  guarantees:
 *   1. the component EN mirror (SUBSCRIPTIONS_UI_EN) and the standalone EN
 *      constants stay byte-identical to messages/en.json;
 *   2. every settings.subscriptions.* key the component renders through t()
 *      has a mirror entry AND a catalog value;
 *   3. the electron EN mirrors (MESSAGES_EN / PROGRESS_EN) stay
 *      byte-identical to the catalog's errors.* and progress keys;
 *   4. subscriptionErrorKey is the single code→key definition, and
 *      makeSubscriptionTranslate never emits a raw key (unknown codes land on
 *      the learner's "unavailable" entry, an unusable catalog on the EN
 *      mirror);
 *   5. publicError keeps its historical EN-only behaviour (regex input for
 *      nativeSubscriptionError stays EN);
 *   6. nativeSubscriptionError's default path stays byte-identical to the
 *      pre-i18n message forms, and its regex cascade still matches EN input
 *      while only the OUTPUT is localized;
 *   7. createSubscriptions resolves learner text AT WRITE TIME when a
 *      translate is injected, and keeps the EN mirror verbatim without one. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test, after } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { SUBSCRIPTIONS_UI_EN, COPILOT_POLICY_NOTICE, SUBSCRIPTION_BACKGROUND_HINT, subscriptionNotice, subscriptionDisconnectCopy } from "../components/settings/subscription-connections.tsx";
import { nativeSubscriptionError, SUBSCRIPTION_CHAT_ERRORS_EN } from "../src/agent/subscription-stream.ts";
import { NATIVE_SUBSCRIPTIONS } from "../src/core/contracts/subscriptions.ts";

const require = createRequire(import.meta.url);
const { MESSAGES_EN, PROGRESS_EN, publicError, subscriptionErrorKey, makeSubscriptionTranslate, createSubscriptions } = require("../electron/subscriptions.cjs");

test("the component EN mirror and standalone constants stay byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(SUBSCRIPTIONS_UI_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
	assert.equal(COPILOT_POLICY_NOTICE, translateIn(en, "settings.subscriptions.copilotPolicyNotice"));
	assert.equal(SUBSCRIPTION_BACKGROUND_HINT, translateIn(en, "settings.subscriptions.backgroundHint"));
});

test("every settings.subscriptions.* render-site key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/settings/subscription-connections.tsx", "utf8");
	const rendered = [...src.matchAll(/t\("(settings\.subscriptions\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
	assert(rendered.length > 0, "no render-site keys found — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof SUBSCRIPTIONS_UI_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("the electron EN mirrors stay byte-identical to messages/en.json", () => {
	for (const [code, text] of Object.entries(MESSAGES_EN)) {
		assert.equal(text, translateIn(en, `settings.subscriptions.errors.${code}`), `errors.${code} drifted`);
	}
	assert.equal(PROGRESS_EN.browser, translateIn(en, "settings.subscriptions.progressBrowser"));
	assert.equal(PROGRESS_EN.waiting, translateIn(en, "settings.subscriptions.progressWaiting"));
});

test("subscriptionErrorKey is the single code→key definition", () => {
	assert.equal(subscriptionErrorKey("storage"), "settings.subscriptions.errors.storage");
	assert.equal(subscriptionErrorKey("interaction"), "settings.subscriptions.errors.interaction");
	assert.equal(subscriptionErrorKey("progressBrowser"), "settings.subscriptions.progressBrowser");
	assert.equal(subscriptionErrorKey("progressWaiting"), "settings.subscriptions.progressWaiting");
	assert.equal(subscriptionErrorKey("brand-new-code"), "settings.subscriptions.errors.brand-new-code");
});

test("makeSubscriptionTranslate never emits a raw key, in either locale", () => {
	const ruTranslate = makeSubscriptionTranslate((key: string) => { const text = translateIn(ru, key); return text === key ? undefined : text; });
	assert.equal(ruTranslate("storage"), translateIn(ru, "settings.subscriptions.errors.storage"));
	assert.equal(ruTranslate("progressBrowser"), translateIn(ru, "settings.subscriptions.progressBrowser"));
	assert.equal(ruTranslate("brand-new-code"), translateIn(ru, "settings.subscriptions.errors.unavailable"), "unknown code → the learner's unavailable entry");
	const enTranslate = makeSubscriptionTranslate((key: string) => { const text = translateIn(en, key); return text === key ? undefined : text; });
	assert.equal(enTranslate("login"), translateIn(en, "settings.subscriptions.errors.login"));
	assert.equal(enTranslate("progressWaiting"), translateIn(en, "settings.subscriptions.progressWaiting"));
	// An unusable catalog falls back to the EN mirror — loud, never a raw key.
	const broken = makeSubscriptionTranslate(() => undefined);
	assert.equal(broken("storage"), MESSAGES_EN.storage);
	assert.equal(broken("progressBrowser"), PROGRESS_EN.browser);
	assert.equal(broken("progressWaiting"), PROGRESS_EN.waiting);
	assert.equal(broken("whatever"), MESSAGES_EN.unavailable);
});

test("publicError keeps its historical EN-only behaviour (regex input stays EN)", () => {
	for (const [code, text] of Object.entries(MESSAGES_EN)) assert.equal(publicError({ code }), text, `publicError ${code} drifted`);
	assert.equal(publicError({ code: "brand-new-code" }), MESSAGES_EN.unavailable);
	assert.equal(publicError({}), MESSAGES_EN.unavailable);
	assert.equal(publicError(undefined), MESSAGES_EN.unavailable);
});

test("nativeSubscriptionError's default path stays byte-identical to the pre-i18n forms", () => {
	const suffix = " No API-key fallback was used.";
	const forms: Record<string, string> = {
		background: "{label} background use is off in this app. Enable it in Providers to run this work." + suffix,
		quota: "{label} usage limit reached. Check your provider account and try again later." + suffix,
		refresh: "{label} authorization could not be refreshed. Retry or reconnect in Providers." + suffix,
		cancelled: "{label} request cancelled or connection closed." + suffix,
		catalog: "The selected {label} model or connection is unavailable. Refresh Providers and explicitly choose an available model." + suffix,
		failed: "{label} request failed. Check the connection, account access and provider limits, then retry." + suffix,
	};
	for (const [key, form] of Object.entries(forms)) {
		assert.equal(SUBSCRIPTION_CHAT_ERRORS_EN[key as keyof typeof SUBSCRIPTION_CHAT_ERRORS_EN], translateIn(en, `settings.subscriptions.chatErrors.${key}`), `chatErrors.${key} mirror drifted`);
	}
	// The cascade matches EN input and interpolates the provider label.
	for (const p of NATIVE_SUBSCRIPTIONS) {
		assert.equal(nativeSubscriptionError(p.logicalId, "background is off"), forms.background!.replace("{label}", p.label));
		assert.equal(nativeSubscriptionError(p.logicalId, "429 quota"), forms.quota!.replace("{label}", p.label));
		assert.equal(nativeSubscriptionError(p.logicalId, "invalid_grant expired"), forms.refresh!.replace("{label}", p.label));
		assert.equal(nativeSubscriptionError(p.logicalId, "request cancelled"), forms.cancelled!.replace("{label}", p.label));
		assert.equal(nativeSubscriptionError(p.logicalId, "model catalog"), forms.catalog!.replace("{label}", p.label));
		assert.equal(nativeSubscriptionError(p.logicalId, "something else"), forms.failed!.replace("{label}", p.label));
	}
	// The suffix is baked into every catalog form (the test above pins "No API-key fallback").
	assert(nativeSubscriptionError("github-copilot-subscription", "x").endsWith(suffix));
});

test("nativeSubscriptionError localizes only the OUTPUT: RU input matching stays on EN, RU output renders", () => {
	const ruTranslate = (key: string, values?: Record<string, unknown>) => translateIn(ru, key, values);
	const out = nativeSubscriptionError("github-copilot-subscription", "quota exceeded", ruTranslate);
	assert.equal(out, translateIn(ru, "settings.subscriptions.chatErrors.quota", { label: "GitHub Copilot" }));
	assert.notEqual(out, translateIn(en, "settings.subscriptions.chatErrors.quota", { label: "GitHub Copilot" }));
	// The label itself stays the brand label (untranslated) in both locales.
	assert(out.includes("GitHub Copilot"));
});

test("subscriptionNotice / subscriptionDisconnectCopy keep their EN default paths", () => {
	for (const p of NATIVE_SUBSCRIPTIONS) {
		assert.equal(subscriptionNotice(p.label), translateIn(en, "settings.subscriptions.privacyNotice", { label: p.label }));
		assert.equal(subscriptionNotice(p.label, true), translateIn(en, "settings.subscriptions.privacyNoticeWeb", { label: p.label }));
		assert.equal(subscriptionDisconnectCopy(p.label), translateIn(en, "settings.subscriptions.disconnectBody", { label: p.label }));
		assert.equal(subscriptionDisconnectCopy(p.label, true), translateIn(en, "settings.subscriptions.disconnectBodyWeb", { label: p.label }));
	}
	// The web variants identify the server machine; the desktop variants the local device.
	assert(subscriptionNotice("Grok").includes("stored locally"));
	assert(subscriptionNotice("Grok", true).includes("on the machine running LearnHarness"));
	assert(subscriptionDisconnectCopy("Grok").includes("from this device"));
	assert(subscriptionDisconnectCopy("Grok", true).includes("from the machine running LearnHarness"));
});

// --- createSubscriptions write-time behaviour (no SDK needed: the ready
// block's failure paths cover the "unavailable" and "storage" writes). ---
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-subscription-i18n-"));
after(() => { fs.rmSync(scratch, { recursive: true, force: true }); });
function dir(name: string) { const d = path.join(scratch, name); fs.mkdirSync(d, { recursive: true }); return d; }

test("createSubscriptions writes EN mirror text verbatim with no translate injected", async () => {
	const controller = createSubscriptions({ directory: dir("en-default"), loadSDK: async () => { throw new Error("fixture"); }, openExternal: async () => {} });
	await controller.ready;
	for (const status of await controller.status()) {
		assert.equal(status.error, MESSAGES_EN.unavailable, `${status.providerId} kept the EN mirror`);
	}
	controller.close();
});

test("createSubscriptions resolves learner text AT WRITE TIME when a translate is injected", async () => {
	const translate = makeSubscriptionTranslate((key: string) => { const text = translateIn(ru, key); return text === key ? undefined : text; });
	const controller = createSubscriptions({ directory: dir("ru"), loadSDK: async () => { throw new Error("fixture"); }, openExternal: async () => {}, translate });
	await controller.ready;
	for (const status of await controller.status()) {
		assert.equal(status.error, translateIn(ru, "settings.subscriptions.errors.unavailable"), `${status.providerId} rendered the RU entry`);
		assert.notEqual(status.error, MESSAGES_EN.unavailable);
	}
	controller.close();
	// A translate that misses everywhere falls back to the EN mirror, never a raw key.
	const broken = makeSubscriptionTranslate(() => undefined);
	const fallback = createSubscriptions({ directory: dir("broken"), loadSDK: async () => { throw new Error("fixture"); }, openExternal: async () => {}, translate: broken });
	await fallback.ready;
	for (const status of await fallback.status()) assert.equal(status.error, MESSAGES_EN.unavailable);
	fallback.close();
});

test("createSubscriptions localizes the storage-failure write when a translate is injected", async () => {
	const translate = makeSubscriptionTranslate((key: string) => { const text = translateIn(ru, key); return text === key ? undefined : text; });
	// The provider factories throw: the per-entry catch writes errorText("storage").
	const sdk = {
		githubCopilotProvider: () => { throw new Error("fixture"); },
		xaiProvider: () => { throw new Error("fixture"); },
		createModels: () => ({ setProvider() {} }),
	};
	const controller = createSubscriptions({ directory: dir("storage-ru"), sdk, openExternal: async () => {}, translate });
	await controller.ready;
	for (const status of await controller.status()) {
		assert.equal(status.error, translateIn(ru, "settings.subscriptions.errors.storage"), `${status.providerId} localized the storage write`);
	}
	controller.close();
});
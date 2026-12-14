/** Subscription browser-route i18n drift guards (i18n wave, increment 11).
 *  THE guarantees:
 *   1. the subscriptionBrowser block exists in BOTH catalogs with strict key
 *      parity (a new key without a RU counterpart fails here);
 *   2. every RU subscriptionBrowser value is a real translation (not an EN
 *      copy), and the exact Google-locked RU strings (both new keys + the
 *      reused settings.subscriptions.errors.interaction leaf) stay pinned;
 *   3. the EN catalog values are byte-identical to the PRE-i18n route
 *      literals — the English sign-in tab renders exactly the strings it
 *      rendered before the i18n wave; the 410 reuses the EXISTING
 *      settings.subscriptions.errors.interaction leaf (one string, one
 *      translation; the Electron owner mirror pins the same leaf in
 *      subscription-i18n.test.ts);
 *   4. the route wiring: subscriptionBrowserResponse resolves the locale via
 *      serverLocale() ONCE per request and translates every error site
 *      through serverTranslate (extracted from the source); the pre-i18n
 *      literals are gone from the route; the controls-route bodies stay raw
 *      EN by design (the web client never reads them — every UI call site
 *      replaces its own thrown message with catalog text);
 *   5. behavioral: under the DEFAULT locale the route's error bodies are
 *      byte-identical to the pre-i18n literals; with a settings record
 *      general.locale=ru the SAME statuses (404/403/410) render the RU
 *      text; deleting the record flips the bodies back to EN — a language
 *      switch needs no server restart (variant A: readSettings re-reads
 *      disk per request).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

/** The pre-i18n route literals — byte anchors. The 410 body rides the reused
 *  settings.subscriptions.errors.interaction leaf. */
const PRE_I18N = {
	unavailable: "Unavailable.",
	openFromLearnHarness: "Open sign-in from LearnHarness.",
	expired: "This sign-in action is no longer available.",
};

test("the subscriptionBrowser block exists in both catalogs with strict key parity", () => {
	const enBlock = (en as { subscriptionBrowser?: Record<string, unknown> }).subscriptionBrowser;
	const ruBlock = (ru as { subscriptionBrowser?: Record<string, unknown> }).subscriptionBrowser;
	assert.ok(enBlock, "en.json must have subscriptionBrowser");
	assert.ok(ruBlock, "ru.json must have subscriptionBrowser");
	assert.deepEqual(Object.keys(ruBlock).sort(), Object.keys(enBlock).sort(), "subscriptionBrowser key parity between en.json and ru.json");
	assert.deepEqual(Object.keys(enBlock).sort(), ["openFromLearnHarness", "unavailable"], "the block's key set drifted");
});

test("every RU subscriptionBrowser value is a real translation (not an EN copy)", () => {
	for (const key of Object.keys((en as { subscriptionBrowser: Record<string, string> }).subscriptionBrowser)) {
		const enValue = translateIn(en, `subscriptionBrowser.${key}`);
		const ruValue = translateIn(ru, `subscriptionBrowser.${key}`);
		assert.equal(typeof ruValue, "string", `subscriptionBrowser.${key} RU missing`);
		assert.notEqual(ruValue, enValue, `subscriptionBrowser.${key} RU copies EN`);
	}
});

test("the exact Google-locked RU strings stay pinned (new keys + the reused leaf)", () => {
	assert.equal(translateIn(ru, "subscriptionBrowser.unavailable"), "Недоступно.");
	assert.equal(translateIn(ru, "subscriptionBrowser.openFromLearnHarness"), "Начните вход из LearnHarness.");
	// The reused 410 leaf (wording locked in the subscriptions wave).
	assert.equal(translateIn(ru, "settings.subscriptions.errors.interaction"), "Это действие входа больше недоступно.");
});

test("the EN values stay byte-identical to the pre-i18n route literals", () => {
	assert.equal(translateIn(en, "subscriptionBrowser.unavailable"), PRE_I18N.unavailable, "the 404 body is no longer the pre-i18n text");
	assert.equal(translateIn(en, "subscriptionBrowser.openFromLearnHarness"), PRE_I18N.openFromLearnHarness, "the 403 body is no longer the pre-i18n text");
	// The 410 reuse: the EXISTING settings leaf renders the pre-i18n literal.
	assert.equal(translateIn(en, "settings.subscriptions.errors.interaction"), PRE_I18N.expired, "the reused 410 leaf is no longer the pre-i18n text");
});

test("the route wiring resolves the locale per request and translates every browser-route error site", () => {
	const src = fs.readFileSync("src/server/web-subscription-http.ts", "utf8");
	// The locale is read ONCE per request (variant A), through the ONE seam
	// (serverTranslate over the same catalogs).
	assert.equal([...src.matchAll(/const locale = serverLocale\(\);/g)].length, 1, "the browser route must resolve the locale exactly once per request");
	assert.equal([...src.matchAll(/serverTranslate\(locale, key\)/g)].length, 1, "the translate seam drifted");
	// Every browser-route error site rides the seam: the two new keys once
	// each, the reused leaf exactly twice (both 410 sites).
	assert.equal([...src.matchAll(/t\("subscriptionBrowser\.unavailable"\)/g)].length, 1, "the 404 site drifted from the seam");
	assert.equal([...src.matchAll(/t\("subscriptionBrowser\.openFromLearnHarness"\)/g)].length, 1, "the 403 site drifted from the seam");
	assert.equal([...src.matchAll(/t\("settings\.subscriptions\.errors\.interaction"\)/g)].length, 2, "both 410 sites must reuse the settings leaf");
	// The pre-i18n literals are GONE from the route source: the catalog owns them.
	for (const text of Object.values(PRE_I18N)) assert.ok(!src.includes(`"${text}"`), `the raw literal "${text}" is still hardcoded in the route`);
	// The controls-route bodies stay raw EN by design (documented invisible):
	// the seam must not have leaked into subscriptionControlsResponse.
	assert.ok(src.includes('"Web subscription controls are unavailable in desktop-owned mode."'), "the controls-route 404 literal drifted (it is documented EN-only)");
	assert.ok(src.includes('"Subscription controls require a same-origin LearnHarness request."'), "the controls-route 403 literal drifted (it is documented EN-only)");
	assert.ok(src.includes('"The subscription connection could not be changed. Retry or reconnect in Providers."'), "the controls-route catch-all literal drifted (it is documented EN-only)");
});

test("behavioral: EN bodies stay byte-identical; the RU settings record localizes every status; flipping the record needs no restart", async () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-inc11-"));
	try {
		// The data-dir discipline: LH_DATA_DIR/LH_AUTH_FILE resolve at MODULE
		// LOAD, so they must be set BEFORE the first import of the route.
		process.env.LH_DATA_DIR = path.join(directory, "data");
		process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
		fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });
		delete process.env.LH_DESKTOP_SERVER;
		delete process.env.LH_DESKTOP_API_SECRET;
		const { subscriptionBrowserResponse } = await import("../src/server/web-subscription-http.ts");
		const { webSubscriptionOwner } = await import("../src/server/web-subscriptions.ts");

		const browserUrl = "http://localhost:3000/api/subscriptions/browser?id=00000000-0000-4000-8000-000000000001";
		const plainGet = () => new Request(browserUrl);
		const sameOriginGet = (id: string) => new Request(`http://localhost:3000/api/subscriptions/browser?id=${id}`, { headers: { "sec-fetch-site": "same-origin" } });
		const errorBody = async (response: Response) => (await response.json()) as { error: string };

		// EN baseline: no settings record on disk → the factory default (EN).
		// The bodies are byte-identical to the pre-i18n literals.
		const get403 = await subscriptionBrowserResponse(plainGet());
		assert.equal(get403.status, 403);
		assert.equal(get403.headers.get("cache-control"), "no-store");
		assert.equal((await errorBody(get403)).error, PRE_I18N.openFromLearnHarness);
		const post403 = await subscriptionBrowserResponse(new Request(browserUrl, { method: "POST" }));
		assert.equal(post403.status, 403);
		assert.equal((await errorBody(post403)).error, PRE_I18N.openFromLearnHarness);
		const malformed410 = await subscriptionBrowserResponse(sameOriginGet("nope"));
		assert.equal(malformed410.status, 410);
		assert.equal((await errorBody(malformed410)).error, PRE_I18N.expired);
		// The second 410 site: a well-formed id with no pending action.
		const stale410 = await subscriptionBrowserResponse(sameOriginGet("00000000-0000-4000-8000-000000000001"));
		assert.equal(stale410.status, 410);
		assert.equal((await errorBody(stale410)).error, PRE_I18N.expired);
		webSubscriptionOwner().close(); // release the lazily-created owner
		// The 404 (desktop-owned mode) under EN.
		process.env.LH_DESKTOP_SERVER = "1";
		const en404 = await subscriptionBrowserResponse(plainGet());
		assert.equal(en404.status, 404);
		assert.equal((await errorBody(en404)).error, PRE_I18N.unavailable);
		delete process.env.LH_DESKTOP_SERVER;

		// RU: a settings record with general.locale=ru localizes every status.
		fs.mkdirSync(path.join(directory, "data"), { recursive: true });
		const settingsFile = path.join(directory, "data", "settings.json");
		fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, general: { locale: "ru" } }));
		const ru403 = await subscriptionBrowserResponse(plainGet());
		assert.equal(ru403.status, 403);
		assert.equal((await errorBody(ru403)).error, translateIn(ru, "subscriptionBrowser.openFromLearnHarness"));
		const ru410 = await subscriptionBrowserResponse(sameOriginGet("nope"));
		assert.equal(ru410.status, 410);
		assert.equal((await errorBody(ru410)).error, translateIn(ru, "settings.subscriptions.errors.interaction"));
		process.env.LH_DESKTOP_SERVER = "1";
		const ru404 = await subscriptionBrowserResponse(plainGet());
		assert.equal(ru404.status, 404);
		assert.equal((await errorBody(ru404)).error, translateIn(ru, "subscriptionBrowser.unavailable"));
		delete process.env.LH_DESKTOP_SERVER;

		// Flipping back: deleting the record returns the bodies to EN with no
		// restart (readSettings re-reads disk per request).
		fs.rmSync(settingsFile);
		const back403 = await subscriptionBrowserResponse(plainGet());
		assert.equal(back403.status, 403);
		assert.equal((await errorBody(back403)).error, PRE_I18N.openFromLearnHarness);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

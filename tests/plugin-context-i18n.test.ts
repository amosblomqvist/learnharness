/** Plugin activation-context i18n seam guards (i18n wave, increment 14-base).
 *  THE guarantees:
 *   1. BOTH activation interfaces (PluginFrontendContext, PluginBackendContext)
 *      declare locale/t/pluralForm — additive API v1 growth approved via the
 *      Google architecture round (ranking A→C→B);
 *   2. the client binding rides the established seams: domLocale() snapshot +
 *      clientTranslate live-DOM-read; under tsx --test (no DOM, no provider)
 *      both resolve the factory default EN, so pre-i18n pins stay green;
 *   3. the server binding snapshots serverLocale() ONCE at backend activation
 *      and binds the memoized serverTranslateFor closure + pluralForm over the
 *      same snapshot (restart-required invariant makes snapshot==live safe);
 *   4. missing keys surface as the raw key through BOTH bindings (loud, never
 *      a silent empty string);
 *   5. bound plural selection follows CLDR at representative counts for ru
 *      (one/few/many) and en (one/other) — the flashcards cue/cues and
 *      card/cards sites depend on this;
 *   6. isolation law honored: LH_DATA_DIR points at a scratch dir BEFORE any
 *      import reaching store/settings → config (the machine record carries
 *      general.locale=ru and would otherwise leak RU into EN pins).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pluralForm, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { clientTranslate, domLocale } from "../components/i18n.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-context-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
// Dynamic AFTER env setup: server/i18n → store/settings → config resolves
// LH_DATA_DIR once at module load (chat-flow.test.ts idiom).
const { serverLocale, serverTranslate, serverTranslateFor } = await import("../src/server/i18n.ts");

const src = (file: string) => fs.readFileSync(file, "utf8");

test("both activation interfaces declare locale, t and pluralForm", () => {
	const core = src("src/core/plugins.ts");
	// Each field appears at least twice (backend interface + frontend interface).
	const count = (needle: string) => core.split(needle).length - 1;
	assert.ok(count("readonly locale: AppLocale;") >= 2, "locale must be declared on BOTH contexts");
	assert.ok(count("readonly t: Translate;") >= 2, "t must be declared on BOTH contexts");
	assert.ok(count("readonly pluralForm: (count: number) => PluralCategory;") >= 2, "pluralForm must be declared on BOTH contexts");
	// The types ride ONE definition: plugins.ts re-exports from ./i18n.ts.
	assert.ok(core.includes('export type { AppLocale, PluralCategory, Translate } from "./i18n.ts";'), "plugins.ts lost the single-definition type re-export");
});

test("client binding: no DOM and no provider resolve the factory-default EN catalog", () => {
	assert.equal(domLocale(), "en", "domLocale must fall back to the factory default without a document");
	// Byte-exact EN pin through the LIVE seam (same lookup as translateEn).
	assert.equal(clientTranslate("pluginHostErrors.unknownPlugin", { id: "x" }), "Unknown plugin: x");
	assert.equal(clientTranslate("nonexistent.block.key"), "nonexistent.block.key", "missing keys must be loud through clientTranslate");
	// Parity with the pure lookup over the EN catalog.
	assert.equal(clientTranslate("pluginManagerErrors.settingsMountSchema", { detail: "boom" }), translateIn(en, "pluginManagerErrors.settingsMountSchema", { detail: "boom" }));
});

test("server binding: isolated storage defaults to EN and the memoized closure matches serverTranslate", () => {
	assert.equal(serverLocale(), "en", "an empty settings record must resolve the factory default");
	const t = serverTranslateFor(serverLocale());
	assert.equal(t("pluginHostErrors.unknownPlugin", { id: "x" }), "Unknown plugin: x");
	assert.equal(t("nonexistent.block.key"), "nonexistent.block.key", "missing keys must be loud through the bound closure");
	// Identity stability (inc-10b lesson): repeated calls return the SAME closure.
	assert.equal(serverTranslateFor("en"), t, "serverTranslateFor must stay memoized per locale");
	// RU resolution stays available through the same mechanism.
	assert.equal(serverTranslate("ru", "pluginHostErrors.cleanupPrefix", { value: "boom" }), "Очистка: boom");
});

test("bound plural selection follows CLDR at representative counts", () => {
	// The host bindings are closures over pluralForm(locale, …); pin the
	// underlying category logic the flashcards cue/cues + card/cards sites use.
	assert.deepEqual([1, 2, 4, 5, 11, 21, 0].map(n => pluralForm("ru", n)), ["one", "few", "few", "many", "many", "one", "many"]);
	assert.deepEqual([1, 2, 0].map(n => pluralForm("en", n)), ["one", "other", "other"]);
});

test("source wiring: both hosts bind locale/t/pluralForm onto their contexts", () => {
	const host = src("src/server/plugin-host.ts");
	assert.ok(host.includes("locale: backendLocale,"), "plugin-host context lost the locale binding");
	assert.ok(host.includes("t: serverTranslateFor(backendLocale),"), "plugin-host context lost the t binding");
	assert.ok(host.includes("pluralForm: count => pluralForm(backendLocale, count),"), "plugin-host context lost the pluralForm binding");
	assert.ok(host.includes('import { pluralForm } from "../core/i18n.ts";'), "plugin-host lost the pluralForm import");

	const manager = src("components/plugin-manager.ts");
	assert.ok(manager.includes("locale: uiLocale,"), "plugin-manager context lost the locale binding");
	assert.ok(manager.includes("t: clientTranslate,"), "plugin-manager context lost the t binding");
	assert.ok(manager.includes("pluralForm: count => pluralForm(uiLocale, count),"), "plugin-manager context lost the pluralForm binding");
	assert.ok(manager.includes('import { clientTranslate, domLocale } from "./i18n";'), "plugin-manager lost the domLocale import");
});
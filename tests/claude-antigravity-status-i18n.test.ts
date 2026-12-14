/** claude-code/antigravity status i18n drift guards (i18n wave, status
 *  increment). THE guarantees:
 *   1. the EN catalog values of both blocks stay byte-identical to the
 *      pre-i18n source strings — INCLUDING the leading space of installTail
 *      (the JSX text node after </strong>), the trailing space of
 *      checkVersionOnly (before the Setup link), and the U+00B7 / U+2014 /
 *      U+2026 / U+2197 glyphs;
 *   2. both plural families (settings.claudeCode.status.aliasesVersion,
 *      settings.antigravity.status.modelsDiscovered) carry all four CLDR
 *      categories in BOTH catalogs;
 *   3. the {version}/{count}/{min} interpolation contracts render identically
 *      in EN and RU;
 *   4. the label functions' BARE call (the no-provider test path) stays
 *      byte-identical to the pre-i18n label forms — the EN default of the
 *      widened translate/locale parameters;
 *   5. the write-time catalogError contract: the EN mirror constants and the
 *      retirement class message stay byte-identical to the EN catalog, and
 *      serverTranslate resolves the RU entries (variant A);
 *   6. every catalog key both components render through t()/translate()
 *      exists in both catalogs (no render-site key drifts silently). */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { serverTranslate } from "../src/server/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { claudeCodeStatusLabel } from "../components/settings/claude-code-status.tsx";
import { antigravityStatusLabel } from "../components/settings/antigravity-status.tsx";
import { ANTIGRAVITY_DISCOVERY_ERROR_EN } from "../src/server/antigravity-config.ts";
import { AntigravityCatalogRetirementError } from "../src/agent/antigravity/catalog.ts";
import { CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_MODEL_ALIASES } from "../src/core/contracts/claude-code.ts";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

// The pre-i18n EN source strings, verbatim (the byte-identity anchors).
const EN_ANCHORS: Record<string, string> = {
	"settings.claudeCode.status.notFound": "Not found",
	"settings.claudeCode.status.aliasesVersion": "Version {version} · {count} model aliases",
	"settings.claudeCode.status.updateRequired": "Version {version} · update required",
	"settings.claudeCode.status.unchecked": "Version could not be checked",
	"settings.claudeCode.loadFailed": "Could not load Claude Code settings.",
	"settings.claudeCode.saveFailed": "Could not save Claude Code settings.",
	"settings.claudeCode.checking": "Checking…",
	"settings.claudeCode.checkAgain": "Check again",
	"settings.claudeCode.installLead": "Install and authenticate Claude Code in your terminal, then select a model in Models.",
	"settings.claudeCode.installTail": " LearnHarness starts it on demand; no background process required.",
	"settings.claudeCode.checkVersionOnly": "Checks version only—not authentication, model access, or quota. Claude Code controls billing. Requires v{min}+. ",
	"settings.claudeCode.setupLink": "Setup ↗",
	"settings.claudeCode.disclaimer": "Independently verify factual AI claims; they may be inaccurate, incomplete, misleading or outdated.",
	"settings.antigravity.status.notFound": "Not found",
	"settings.antigravity.status.meetsMinimum": "Version {version} · meets minimum",
	"settings.antigravity.status.modelsDiscovered": "Version {version} · {count} models discovered",
	"settings.antigravity.status.updateRequired": "Version {version} · update required",
	"settings.antigravity.status.unchecked": "Version could not be checked",
	"settings.antigravity.loadFailed": "Could not load Antigravity settings.",
	"settings.antigravity.saveFailed": "Could not save Antigravity settings.",
	"settings.antigravity.checking": "Checking…",
	"settings.antigravity.checkAgain": "Check again",
	"settings.antigravity.catalogError.discovery": "Could not discover Antigravity models. Check that the installed CLI is signed in, then try again.",
	"settings.antigravity.catalogError.retired": "Could not confirm that the Antigravity metadata process stopped.",
	"settings.antigravity.installLead": "Install and sign in to Antigravity CLI (agy) in your terminal, then select a model in Models.",
	"settings.antigravity.installTail": " LearnHarness starts it on demand; no background process required.",
	"settings.antigravity.checkVersionOnly": "Checks version and discovers models without inference—not a guarantee of quota or successful inference. Antigravity controls billing. Requires v{min}+. ",
	"settings.antigravity.setupLink": "Setup ↗",
	"settings.antigravity.nativePermissions": "Antigravity uses its native tool permissions. Actions already allowed by the CLI may not request LearnHarness approval.",
};

test("the EN catalog values stay byte-identical to the pre-i18n source strings", () => {
	for (const [key, anchor] of Object.entries(EN_ANCHORS)) {
		if (key.endsWith(".aliasesVersion") || key.endsWith(".modelsDiscovered")) continue; // covered by the plural-family tests
		assert.equal(translateIn(en, key), anchor, `${key} drifted`);
	}
	// The claude-code alias family renders the CONSTANT supported-alias count:
	// the pre-i18n form is exactly "N model aliases" (EN plural "other").
	const count = CLAUDE_CODE_MODEL_ALIASES.length;
	assert.equal(translateIn(en, "settings.claudeCode.status.aliasesVersion.other", { version: "2.1.310", count }), `Version 2.1.310 · ${count} model aliases`);
	// The antigravity discovery family matches the pre-i18n count conditional
	// ("model" for 1, "models" otherwise) in BOTH EN categories.
	assert.equal(translateIn(en, "settings.antigravity.status.modelsDiscovered.one", { version: "1.5.28", count: 1 }), "Version 1.5.28 · 1 model discovered");
	assert.equal(translateIn(en, "settings.antigravity.status.modelsDiscovered.other", { version: "1.5.28", count: 2 }), "Version 1.5.28 · 2 models discovered");
});

test("both plural families carry all four CLDR categories in both catalogs", () => {
	for (const base of ["settings.claudeCode.status.aliasesVersion", "settings.antigravity.status.modelsDiscovered"]) {
		for (const category of ["one", "few", "many", "other"]) {
			assert.equal(typeof translateIn(en, `${base}.${category}`), "string", `${base}.${category} missing from en.json`);
			assert.equal(typeof translateIn(ru, `${base}.${category}`), "string", `${base}.${category} missing from ru.json`);
		}
	}
});

test("the {version}/{count}/{min} contracts render identically in EN and RU", () => {
	// claude-code alias family: count 4 is "other" in both locales.
	assert.equal(translateIn(en, "settings.claudeCode.status.aliasesVersion.other", { version: "2.1.310", count: 4 }), "Version 2.1.310 · 4 model aliases");
	assert.equal(translateIn(ru, "settings.claudeCode.status.aliasesVersion.many", { version: "2.1.310", count: 5 }), "Версия 2.1.310 · 5 алиасов модели");
	// update-required keeps the version in both locales.
	assert.equal(translateIn(en, "settings.claudeCode.status.updateRequired", { version: "2.1.258" }), "Version 2.1.258 · update required");
	assert.equal(translateIn(ru, "settings.claudeCode.status.updateRequired", { version: "2.1.258" }), "Версия 2.1.258 · требуется обновление");
	// antigravity discovery: count 1 is "one", 2 "few" in RU.
	assert.equal(translateIn(en, "settings.antigravity.status.modelsDiscovered.one", { version: "1.5.28", count: 1 }), "Version 1.5.28 · 1 model discovered");
	assert.equal(translateIn(ru, "settings.antigravity.status.modelsDiscovered.one", { version: "1.5.28", count: 1 }), "Версия 1.5.28 · обнаружена 1 модель");
	assert.equal(translateIn(ru, "settings.antigravity.status.modelsDiscovered.few", { version: "1.5.28", count: 2 }), "Версия 1.5.28 · обнаружено 2 модели");
	assert.equal(translateIn(ru, "settings.antigravity.status.modelsDiscovered.many", { version: "1.5.28", count: 5 }), "Версия 1.5.28 · обнаружено 5 моделей");
	// meets-minimum and the {min} contracts.
	assert.equal(translateIn(en, "settings.antigravity.status.meetsMinimum", { version: "1.5.28" }), "Version 1.5.28 · meets minimum");
	assert.equal(translateIn(ru, "settings.antigravity.status.meetsMinimum", { version: "1.5.28" }), "Версия 1.5.28 · соответствует минимуму");
	assert.equal(translateIn(en, "settings.claudeCode.checkVersionOnly", { min: CLAUDE_CODE_MINIMUM_VERSION }), `Checks version only—not authentication, model access, or quota. Claude Code controls billing. Requires v${CLAUDE_CODE_MINIMUM_VERSION}+. `);
	assert.equal(translateIn(ru, "settings.claudeCode.checkVersionOnly", { min: CLAUDE_CODE_MINIMUM_VERSION }), `Проверяется только версия — не аутентификация, доступ к моделям или квота. За биллинг отвечает Claude Code. Требуется v${CLAUDE_CODE_MINIMUM_VERSION}+. `);
	assert.equal(translateIn(en, "settings.antigravity.checkVersionOnly", { min: ANTIGRAVITY_MINIMUM_VERSION }), `Checks version and discovers models without inference—not a guarantee of quota or successful inference. Antigravity controls billing. Requires v${ANTIGRAVITY_MINIMUM_VERSION}+. `);
	assert.equal(translateIn(ru, "settings.antigravity.checkVersionOnly", { min: ANTIGRAVITY_MINIMUM_VERSION }), `Проверяется версия и выполняются обнаружение моделей без инференса — это не гарантия квоты или успешного инференса. За биллинг отвечает Antigravity. Требуется v${ANTIGRAVITY_MINIMUM_VERSION}+. `);
});

test("the label functions' bare call stays byte-identical to the pre-i18n forms", () => {
	assert.equal(claudeCodeStatusLabel(null), "Version could not be checked");
	assert.equal(claudeCodeStatusLabel({ state: "not-found", version: null, minimumVersion: CLAUDE_CODE_MINIMUM_VERSION }), "Not found");
	assert.equal(claudeCodeStatusLabel({ state: "meets-minimum", version: "2.1.310", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION }), `Version 2.1.310 · ${CLAUDE_CODE_MODEL_ALIASES.length} model aliases`);
	assert.equal(claudeCodeStatusLabel({ state: "update-required", version: "2.1.258", minimumVersion: CLAUDE_CODE_MINIMUM_VERSION }), "Version 2.1.258 · update required");
	assert.equal(antigravityStatusLabel(null), "Version could not be checked");
	assert.equal(antigravityStatusLabel({ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION }), "Not found");
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION }), "Version 1.5.28 · meets minimum");
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, modelCount: 2 }), "Version 1.5.28 · 2 models discovered");
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, modelCount: 1 }), "Version 1.5.28 · 1 model discovered");
	assert.equal(antigravityStatusLabel({ state: "update-required", version: "1.5.28-rc.1", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION }), "Version 1.5.28-rc.1 · update required");
});

test("the write-time catalogError contract: EN mirrors and RU resolution", () => {
	// The EN discovery mirror and the retirement class message stay
	// byte-identical to the EN catalog entries.
	assert.equal(ANTIGRAVITY_DISCOVERY_ERROR_EN, translateIn(en, "settings.antigravity.catalogError.discovery"));
	assert.equal(new AntigravityCatalogRetirementError().message, translateIn(en, "settings.antigravity.catalogError.retired"));
	// Variant A: serverTranslate resolves the learner's entries.
	assert.equal(serverTranslate("en", "settings.antigravity.catalogError.discovery"), ANTIGRAVITY_DISCOVERY_ERROR_EN);
	assert.equal(serverTranslate("ru", "settings.antigravity.catalogError.discovery"), "Не удалось обнаружить модели Antigravity. Проверьте, что установленный CLI выполнен с входом в аккаунт, затем повторите попытку.");
	assert.equal(serverTranslate("ru", "settings.antigravity.catalogError.retired"), "Не удалось подтвердить, что процесс метаданных Antigravity остановлен.");
	assert.notEqual(serverTranslate("ru", "settings.antigravity.catalogError.discovery"), serverTranslate("en", "settings.antigravity.catalogError.discovery"));
});

test("every rendered catalog key exists in both catalogs", () => {
	const files = ["components/settings/claude-code-status.tsx", "components/settings/antigravity-status.tsx"];
	for (const file of files) {
		const src = fs.readFileSync(file, "utf8");
		// Static t("...") keys.
		const rendered = [...src.matchAll(/(?:\bt|translate)\("(settings\.(?:claudeCode|antigravity)\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
		// Template-literal plural keys: capture the prefix, expand categories.
		const templated = [...src.matchAll(/(?:\bt|translate)\(`(settings\.(?:claudeCode|antigravity)\.[A-Za-z0-9.]+)\.\$\{/g)].map((m) => m[1]!);
		assert(rendered.length + templated.length > 0, `${file}: no render-site keys found — the regex is stale`);
		for (const key of new Set(rendered)) {
			assert.equal(typeof translateIn(en, key), "string", `${file}: ${key} is rendered but missing from en.json`);
			assert.equal(typeof translateIn(ru, key), "string", `${file}: ${key} is rendered but missing from ru.json`);
		}
		for (const prefix of new Set(templated)) {
			for (const category of ["one", "few", "many", "other"]) {
				assert.equal(typeof translateIn(en, `${prefix}.${category}`), "string", `${file}: ${prefix}.${category} is rendered but missing from en.json`);
				assert.equal(typeof translateIn(ru, `${prefix}.${category}`), "string", `${file}: ${prefix}.${category} is rendered but missing from ru.json`);
			}
		}
	}
});
/** Extraction-errors i18n drift guards (i18n wave, extraction-errors increment).
 *  THE guarantees:
 *   1. the EN mirror (EXTRACTION_ERRORS_EN) stays byte-identical to
 *      messages/en.json extractionErrors.* — the catalog is a verbatim mirror
 *      of the coverage-route chrome, the formatExtractionError wrapper family,
 *      and the partial-batch template, so the English UI renders exactly the
 *      strings it rendered before the i18n wave;
 *   2. the extractionErrors block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. every RU value is a real translation (not an EN copy);
 *   4. formatExtractionError's default path (no translate injected — the pure
 *      cascade and the test fixtures) stays byte-identical to the EN mirror
 *      for EVERY classification branch, and the BYOK branches still render
 *      through the increment-4 envelope catalogs;
 *   5. ExtractionStageUnavailableError is REGENERATED from its machine fields
 *      (provider) under the injected translate — the EN message baked at
 *      construction time never leaks when a locale is injected;
 *   6. the partial-batch template interpolates {failed}/{total}/{reason} and
 *      its EN rendering is byte-identical to the pre-i18n write-site form;
 *   7. the coverage route's chrome keys (extracted from the route source, not
 *      a hardcoded list) exist in BOTH catalogs with real values;
 *   8. the composition root wires the server locale into the pipeline
 *      (errorTranslate), so production write-sites render the learner's
 *      locale;
 *   9. localization only affects the OUTPUT: RU input matching stays on EN
 *      (the regex cascade is EN-only by contract), RU output renders.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import {
	EXTRACTION_ERRORS_EN,
	ExtractionStageUnavailableError,
	formatExtractionError,
} from "../src/agent/subagents/extraction.ts";
import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	providerKeyMissing,
} from "../src/core/settings.ts";
import { NATIVE_SUBSCRIPTIONS } from "../src/core/contracts/subscriptions.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

test("the EN mirror stays byte-identical to messages/en.json extractionErrors.*", () => {
	assert.ok((en as { extractionErrors?: Record<string, string> }).extractionErrors, "en.json must have extractionErrors");
	assert.ok((ru as { extractionErrors?: Record<string, string> }).extractionErrors, "ru.json must have extractionErrors");
	const enBlock = (en as { extractionErrors: Record<string, string> }).extractionErrors;
	const ruBlock = (ru as { extractionErrors: Record<string, string> }).extractionErrors;
	for (const [key, text] of Object.entries(EXTRACTION_ERRORS_EN)) {
		assert.equal(text, translateIn(en, `extractionErrors.${key}`), `extractionErrors.${key} drifted`);
	}
	assert.deepEqual(Object.keys(ruBlock).sort(), Object.keys(enBlock).sort(), "extractionErrors key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(EXTRACTION_ERRORS_EN).sort(), Object.keys(enBlock).sort(), "the EN mirror and the catalog block diverge");
});

test("every RU extractionErrors value is a real translation (not an EN copy)", () => {
	const ruBlock = (ru as { extractionErrors: Record<string, string> }).extractionErrors;
	for (const [key, value] of Object.entries(EXTRACTION_ERRORS_EN)) {
		assert.equal(typeof ruBlock[key], "string", `extractionErrors.${key} RU missing`);
		assert.notEqual(ruBlock[key], value, `extractionErrors.${key} RU copies EN`);
	}
});

test("formatExtractionError's default path stays byte-identical to the pre-i18n forms", () => {
	// Every wrapper branch: the EN input matches the regex, the EN mirror
	// renders (the no-provider default path = translateEn).
	const samples: Array<[unknown, string]> = [
		[new Error("background use is off"), "backgroundRequired"],
		[new Error("The extractor never submitted findings"), "extractorNoFindings"],
		[new Error("The auditor never submitted a review"), "auditorNoReview"],
		[new Error("429 rate limit exceeded"), "rateLimited"],
		[new Error("401 unauthorized"), "authFailed"],
		[new Error("ETIMEDOUT"), "networkTimeout"],
		[new Error("context length exceeded"), "contextLimit"],
		[new Error("unknown model"), "modelUnavailable"],
		[new Error("something else entirely"), "fallback"],
		[undefined, "fallback"],
	];
	for (const [err, form] of samples) {
		assert.equal(formatExtractionError(err), EXTRACTION_ERRORS_EN[form], `cascade ${String(err instanceof Error ? err.message : err)} → ${form} drifted`);
	}
	// The BYOK branches still render through the increment-4 envelope
	// catalogs (not hardcoded strings).
	assert.equal(
		formatExtractionError(new ModelsNotConfiguredError(["cheap"])),
		translateIn(en, "byokRefusals.modelsNotConfigured"),
		"the models-not-configured branch no longer renders the catalog",
	);
	assert.equal(
		formatExtractionError(new ProviderKeyMissingError("openai", ["cheap"])),
		providerKeyMissing("openai", ["cheap"]).error,
		"the provider-key-missing branch no longer delegates to the envelope renderer",
	);
});

test("ExtractionStageUnavailableError is REGENERATED from its machine fields under the injected locale", () => {
	const ruTranslate = (key: string, values?: Record<string, unknown>) => translateIn(ru, key, values);
	// chatgpt provider → the ChatGPT catalog form (increment-7 anchor).
	assert.equal(
		formatExtractionError(new ExtractionStageUnavailableError("extractor", "chatgpt")),
		translateIn(en, "settings.chatgpt.chatErrors.modelUnavailable"),
	);
	assert.notEqual(
		formatExtractionError(new ExtractionStageUnavailableError("extractor", "chatgpt"), ruTranslate),
		translateIn(en, "settings.chatgpt.chatErrors.modelUnavailable"),
		"the chatgpt stage-unavailable refusal did not localize",
	);
	// Native subscription provider → the subscription catalog form (label stays the brand label).
	for (const p of NATIVE_SUBSCRIPTIONS) {
		assert.equal(
			formatExtractionError(new ExtractionStageUnavailableError("extractor", p.logicalId)),
			translateIn(en, "settings.subscriptions.chatErrors.catalog", { label: p.label }),
			`the ${p.logicalId} stage-unavailable refusal drifted`,
		);
	}
	// Any other provider (or none) → the extractionErrors form.
	for (const provider of ["openai", undefined]) {
		assert.equal(
			formatExtractionError(new ExtractionStageUnavailableError("extractor", provider)),
			EXTRACTION_ERRORS_EN.modelUnavailable,
			`the generic stage-unavailable refusal (${String(provider)}) drifted`,
		);
		assert.notEqual(
			formatExtractionError(new ExtractionStageUnavailableError("extractor", provider), ruTranslate),
			EXTRACTION_ERRORS_EN.modelUnavailable,
			`the generic stage-unavailable refusal (${String(provider)}) did not localize`,
		);
	}
});

test("the partial-batch template interpolates and its EN rendering is byte-identical to the pre-i18n form", () => {
	const enRender = translateIn(en, "extractionErrors.partial", { failed: 1, total: 2, reason: "Extraction was rate-limited by the provider. Try again later." });
	assert.equal(enRender, "Partial extraction: 1 of 2 batches failed. Extraction was rate-limited by the provider. Try again later.");
	// The RU rendering interpolates the same values (the «X из Y» partitive
	// construction takes the genitive plural for any count — one template).
	const ruRender = translateIn(ru, "extractionErrors.partial", { failed: 1, total: 2, reason: "причина" });
	assert.ok(ruRender.includes("1") && ruRender.includes("2") && ruRender.includes("причина"), "the RU partial template did not interpolate");
	// The literal {chatId: string} braces in bodyMustBeChatId are NOT
	// interpolation placeholders (translateIn's \{(\w+)\} cannot match them).
	assert.equal(translateIn(en, "extractionErrors.bodyMustBeChatId"), "Body must be {chatId: string}");
	assert.equal(translateIn(ru, "extractionErrors.bodyMustBeChatId"), "Тело запроса должно соответствовать формату {chatId: string}");
});

test("the coverage route's chrome keys exist in both catalogs (extracted from the route source)", () => {
	const src = fs.readFileSync("app/api/graph/coverage/extract/route.ts", "utf8");
	const rendered = [...src.matchAll(/\bt\("([^"]+)"\)/g)].map((m) => m[1]!);
	// Non-vacuity: the extraction must find the chrome keys.
	assert.ok(rendered.length >= 5, "the extraction found fewer than the route's chrome keys — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
	// The reuse targets are the established serverErrors keys.
	assert.ok(rendered.includes("serverErrors.invalidJsonBody"), "the route no longer reuses serverErrors.invalidJsonBody");
	assert.ok(rendered.includes("serverErrors.unknownChat"), "the route no longer reuses serverErrors.unknownChat");
});

test("the composition root wires the server locale into the pipeline error write-sites", () => {
	const src = fs.readFileSync("src/server/chat-handler.ts", "utf8");
	assert.match(src, /errorTranslate:\s*\(\)\s*=>\s*serverTranslateFor\(serverLocale\(\)\)/, "the pipeline composition root no longer injects the learner's locale");
});
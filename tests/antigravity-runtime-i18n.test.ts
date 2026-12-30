/** Antigravity runtime-error i18n drift guards (i18n wave, runtime
 *  increment). THE guarantees:
 *   1. the EN mirror (ANTIGRAVITY_RUNTIME_EN) stays byte-identical to
 *      messages/en.json antigravityRuntime.* — leaf-for-leaf, the
 *      minimum-version form's {min} interpolation included (the mirror
 *      holds the RENDERED string, pinned against ANTIGRAVITY_MINIMUM_VERSION
 *      so recognition and catalog cannot drift apart) — so the English chat
 *      banner renders exactly the strings it rendered before the i18n wave;
 *   2. the antigravityRuntime block keeps strict key parity between en.json
 *      and ru.json (a new key without a RU counterpart fails here);
 *   3. every RU value is a real translation (not an EN copy);
 *   4. the live throw-site anchors (the four acp-agent.ts constants,
 *      AntigravityError.NotInstalled, the two installation.ts throws, and
 *      the seven model-selection.ts throws) stay byte-identical to the EN
 *      anchors — extracted from the sources, not a hardcoded list;
 *   5. identity recognition: antigravityRuntimeErrorT() re-translates every
 *      known EN form (byte-identical under the EN seam, localized under the
 *      RU seam) and leaves unknown text, undefined and empty alone;
 *   6. the session-core boundary re-translates at RENDER time: the seam
 *      call is wired (extracted from the source), and a SessionModel with a
 *      persisted EN runtime error renders the RU text under an injected RU
 *      translate while the EN fallback (no translate) stays byte-identical.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateEn, translateIn, type Translate } from "../src/core/i18n.ts";
import { ANTIGRAVITY_RUNTIME_EN, antigravityRuntimeErrorT } from "../src/core/antigravity-runtime.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";
import type { LhMessage } from "../src/core";
import { SessionModel } from "../components/session-core.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

/** The catalog block's leaf keys (full dotted paths). */
const leafKeys = (prefix: string, block: Record<string, unknown>): string[] =>
	Object.keys(block).map((key) => `${prefix}.${key}`);

/** The RU seam (the shape the app's useT() takes over the ru catalog). */
const ruTranslate: Translate = (key, values) => translateIn(ru, key, values);

test("the EN mirror stays byte-identical to messages/en.json antigravityRuntime.*", () => {
	const enBlock = (en as { antigravityRuntime?: Record<string, unknown> }).antigravityRuntime;
	const ruBlock = (ru as { antigravityRuntime?: Record<string, unknown> }).antigravityRuntime;
	assert.ok(enBlock, "en.json must have antigravityRuntime");
	assert.ok(ruBlock, "ru.json must have antigravityRuntime");
	// Leaf-for-leaf: every mirror entry equals the catalog leaf. The
	// minimum-version form interpolates {min} with the pinned constant.
	for (const [key, text] of Object.entries(ANTIGRAVITY_RUNTIME_EN)) {
		const rendered = key === "antigravityRuntime.minimumVersionRequired"
			? translateIn(en, key, { min: ANTIGRAVITY_MINIMUM_VERSION })
			: translateIn(en, key);
		assert.equal(text, rendered, `${key} drifted`);
	}
	// The mirror covers exactly the catalog block's leaves (no extra, no missing).
	const enKeys = leafKeys("antigravityRuntime", enBlock).sort();
	assert.deepEqual(Object.keys(ANTIGRAVITY_RUNTIME_EN).sort(), enKeys, "the EN mirror and the catalog block diverge");
	// Recognition rides exact rendered text: duplicate values would collapse
	// the recognition map, so the mirror must be value-unique.
	assert.equal(new Set(Object.values(ANTIGRAVITY_RUNTIME_EN)).size, Object.keys(ANTIGRAVITY_RUNTIME_EN).length, "the mirror has duplicate EN values");
	// Strict key parity between the catalogs.
	assert.deepEqual(leafKeys("antigravityRuntime", ruBlock).sort(), enKeys, "antigravityRuntime key parity between en.json and ru.json");
});

test("every RU antigravityRuntime value is a real translation (not an EN copy)", () => {
	for (const [key, value] of Object.entries(ANTIGRAVITY_RUNTIME_EN)) {
		const ruValue = key === "antigravityRuntime.minimumVersionRequired"
			? translateIn(ru, key, { min: ANTIGRAVITY_MINIMUM_VERSION })
			: translateIn(ru, key);
		assert.equal(typeof ruValue, "string", `${key} RU missing`);
		assert.notEqual(ruValue, value, `${key} RU copies EN`);
	}
});

test("the live throw-site anchors stay byte-identical (extracted from the sources)", () => {
	// The four acp-agent.ts constants (the RUNTIME_UNAVAILABLE family).
	const acpSrc = fs.readFileSync("src/agent/antigravity/acp-agent.ts", "utf8");
	const constants = [...acpSrc.matchAll(/const (RUNTIME_UNAVAILABLE|RETIREMENT_FAILED|APP_STOP_UNCONFIRMED|UNSYNCHRONIZED_END) = "([^"]+)"/g)];
	assert.equal(constants.length, 4, "the acp-agent.ts constant extraction is stale");
	const constantKey: Record<string, string> = {
		RUNTIME_UNAVAILABLE: "antigravityRuntime.runtimeUnavailable",
		RETIREMENT_FAILED: "antigravityRuntime.retirementFailed",
		APP_STOP_UNCONFIRMED: "antigravityRuntime.appStopUnconfirmed",
		UNSYNCHRONIZED_END: "antigravityRuntime.unsynchronizedEnd",
	};
	for (const [, name, text] of constants) {
		assert.equal(text, ANTIGRAVITY_RUNTIME_EN[constantKey[name!]!], `${name} drifted from the EN mirror`);
	}
	// AntigravityError.NotInstalled (the live installation guard).
	const constantsSrc = fs.readFileSync("src/agent/antigravity/constants.ts", "utf8");
	const notInstalled = constantsSrc.match(/NotInstalled: "([^"]+)"/);
	assert.ok(notInstalled, "the NotInstalled extraction is stale");
	assert.equal(notInstalled[1], ANTIGRAVITY_RUNTIME_EN["antigravityRuntime.notInstalled"], "NotInstalled drifted from the EN mirror");
	// The two installation.ts throws: the literal identity guard and the
	// version template (rendered form pinned against the constant).
	const installationSrc = fs.readFileSync("src/agent/antigravity/installation.ts", "utf8");
	const identity = [...installationSrc.matchAll(/throw new Error\("([^"]+)"\)/g)].map((m) => m[1]);
	assert.ok(identity.includes(ANTIGRAVITY_RUNTIME_EN["antigravityRuntime.runtimeIdentityUnconfirmed"]), "the installation identity throw drifted");
	assert.ok(installationSrc.includes("Antigravity ACP requires agy v${ANTIGRAVITY_MINIMUM_VERSION} or later."), "the version template drifted");
	assert.equal(ANTIGRAVITY_RUNTIME_EN["antigravityRuntime.minimumVersionRequired"], `Antigravity ACP requires agy v${ANTIGRAVITY_MINIMUM_VERSION} or later.`, "the rendered minimum-version form drifted");
	// The seven model-selection.ts throws (the model/permission/thinking guards;
	// rebase: upstream added a second model-confirmation site).
	const selectionSrc = fs.readFileSync("src/agent/antigravity/model-selection.ts", "utf8");
	const selectionThrows = [...selectionSrc.matchAll(/throw new Error\("([^"]+)"\)/g)].map((m) => m[1]!);
	assert.equal(selectionThrows.length, 7, "the model-selection.ts throw extraction is stale");
	const mirrored = new Set(Object.values(ANTIGRAVITY_RUNTIME_EN));
	for (const text of selectionThrows) {
		assert.ok(mirrored.has(text), `the model-selection throw "${text}" is not in the EN mirror`);
	}
});

test("identity recognition: known EN forms re-translate; unknown text, undefined and empty stay raw", () => {
	// Every known EN form is recognized and re-translated under BOTH seams:
	// the EN seam renders byte-identical (the pre-i18n banner text), the RU
	// seam localizes.
	for (const [key, text] of Object.entries(ANTIGRAVITY_RUNTIME_EN)) {
		assert.equal(antigravityRuntimeErrorT(text, translateEn), text, `${key} did not re-translate byte-identically under EN`);
		const localized = antigravityRuntimeErrorT(text, ruTranslate);
		assert.equal(typeof localized, "string", `${key} did not localize under RU`);
		assert.notEqual(localized, text, `${key} RU did not resolve`);
	}
	// Unrecognized text, undefined and empty are never touched.
	assert.equal(antigravityRuntimeErrorT("Some foreign CLI error", translateEn), undefined);
	assert.equal(antigravityRuntimeErrorT(undefined, translateEn), undefined);
	assert.equal(antigravityRuntimeErrorT("", translateEn), undefined);
});

test("the session-core boundary re-translates at render time", () => {
	const src = fs.readFileSync("components/session-core.ts", "utf8");
	// The seam call is wired into the providerError computation (non-vacuous,
	// exactly once — the boundary is ONE point).
	const calls = [...src.matchAll(/antigravityRuntimeErrorT\(latest\.errorMessage, this\.translate\)/g)];
	assert.equal(calls.length, 1, "the session-core boundary seam is missing or duplicated — the extraction is stale");
	// Behavioral: a persisted EN runtime error renders the RU text under an
	// injected RU translate, and the EN fallback stays byte-identical.
	const enForm = ANTIGRAVITY_RUNTIME_EN["antigravityRuntime.requestAborted"];
	const failed: LhMessage = {
		id: "fixture-failure", role: "assistant", content: [{ type: "text", text: "fixture" }],
		api: "openai-completions", provider: ANTIGRAVITY_PROVIDER, model: "fixture",
		stopReason: "error", errorMessage: enForm, timestamp: 1,
	} as LhMessage;
	const model = new SessionModel({ chatId: "fixture", initialMessages: [failed], translate: ruTranslate });
	assert.equal(model.getState().error?.message, translateIn(ru, "antigravityRuntime.requestAborted"), "the boundary did not re-translate under RU");
	assert.equal(new SessionModel({ chatId: "fixture", initialMessages: [failed] }).getState().error?.message, enForm, "the EN fallback is not byte-identical");
	// Unknown text passes through raw.
	const unknown: LhMessage = { ...failed, errorMessage: "Some foreign CLI error" } as LhMessage;
	assert.equal(new SessionModel({ chatId: "fixture", initialMessages: [unknown] }).getState().error?.message, "Some foreign CLI error", "unknown text did not pass through raw");
});

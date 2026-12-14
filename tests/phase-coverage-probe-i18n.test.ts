/** phase / extraction-coverage / probe-card / tool-activity i18n drift guards
 *  (i18n wave, phase-coverage-probe increment). THE guarantees:
 *   1. the EN catalog values of the four new blocks stay byte-identical to
 *      the pre-i18n source strings — INCLUDING the ASCII apostrophe (U+0027)
 *      of extractionCoverage.ringAria (the pre-i18n JSX string used a plain
 *      ', NOT a U+2019 lookalike), the U+00B7 (·) middle dot of planSeam,
 *      the U+2014 (—) em-dash of probeDone.malformed and
 *      extractionCoverage.none, the U+2026 (…) ellipsis of every
 *      activity/writing label, and the LEADING SPACE of toolActivity.liveSuffix
 *      (the JSX template concatenates it onto the activity label);
 *   2. the three plural families (phaseDivider.planSeam,
 *      extractionCoverage.unextractedMessages, probeDone.strand) carry all
 *      four CLDR categories in BOTH catalogs;
 *   3. the {count}/{tokens}/{error} interpolation contracts render identically
 *      in EN and RU;
 *   4. toolActivityLabel()/streamingToolActivity()'s BARE call (the no-provider
 *      test path) stays byte-identical to the pre-i18n labels — the EN default
 *      of the widened translate parameter;
 *   5. every catalog key these surfaces render through t()/translate() exists
 *      in both catalogs (no render-site key drifts silently). */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import type { LhViewMessage } from "../src/core/view.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { toolActivityLabel, streamingToolActivity } from "../src/core/pending.ts";

// The pre-i18n EN source strings, verbatim (the byte-identity anchors).
const EN_ANCHORS: Record<string, string> = {
	"phaseDivider.probing": "Probing",
	"phaseDivider.planning": "Planning",
	"phaseDivider.teaching": "Teaching",
	"extractionCoverage.title": "Extraction coverage",
	"extractionCoverage.uncovered": "Uncovered",
	"extractionCoverage.covered": "Covered",
	"extractionCoverage.messages": "Messages",
	"extractionCoverage.chunkThreshold": "Chunk threshold",
	"extractionCoverage.lastExtraction": "Last extraction",
	"extractionCoverage.status": "Status",
	"extractionCoverage.tokens": "tokens",
	"extractionCoverage.tok": "tok",
	"extractionCoverage.none": "—",
	"extractionCoverage.ringAria": "How much of this session isn't mapped yet",
	"extractionCoverage.extracting": "extracting…",
	"extractionCoverage.fullyExtracted": "fully extracted",
	"extractionCoverage.running": "Running",
	"extractionCoverage.extract": "Extract",
	"extractionCoverage.errStart": "Could not start extraction.",
	"extractionCoverage.errReach": "Could not reach the server to start extraction.",
	"extractionCoverage.errStatus": "Could not refresh extraction status.",
	"probeDone.heading": "Probe assessment",
	"probeDone.writing": "Writing the assessment…",
	"probeDone.malformed": "The assessment was malformed — the prober retried with a corrected one.",
	"toolActivity.read": "Reading a file…",
	"toolActivity.ls": "Listing a directory…",
	"toolActivity.find": "Finding files…",
	"toolActivity.grep": "Searching file contents…",
	"toolActivity.research": "Dispatching research…",
	"toolActivity.demo": "Building a demo…",
	"toolActivity.visual": "Making a visual…",
	"toolActivity.pdf": "Reading a PDF…",
	"toolActivity.plan_init": "Drawing up the plan…",
	"toolActivity.probe_done": "Concluding the assessment…",
	"toolActivity.question": "Writing a question…",
	"toolActivity.working": "Working…",
	"toolActivity.liveSuffix": " — live",
	"toolActivity.inputStreaming": "Input (streaming)",
};

test("the EN catalog values stay byte-identical to the pre-i18n source strings", () => {
	for (const [key, anchor] of Object.entries(EN_ANCHORS)) {
		assert.equal(translateIn(en, key), anchor, `${key} drifted`);
	}
	// The glyph-bearing values carry their exact code points (no lookalikes).
	assert.ok(translateIn(en, "phaseDivider.planSeam.one").includes("\u00B7"), "planSeam lost its U+00B7 middle dot");
	assert.ok(translateIn(en, "probeDone.malformed").includes("\u2014"), "malformed lost its U+2014 em-dash");
	assert.ok(translateIn(en, "extractionCoverage.none") === "\u2014", "none is not a bare U+2014");
	// ringAria keeps the ASCII apostrophe of the pre-i18n JSX string — a
	// U+2019 lookalike would be drift.
	assert.ok(translateIn(en, "extractionCoverage.ringAria").includes("\u0027"), "ringAria lost its ASCII apostrophe");
	assert.ok(!translateIn(en, "extractionCoverage.ringAria").includes("\u2019"), "ringAria gained a U+2019 lookalike");
	assert.ok(translateIn(en, "extractionCoverage.extracting").endsWith("\u2026"), "extracting lost its U+2026 ellipsis");
	assert.ok(translateIn(en, "probeDone.writing").endsWith("\u2026"), "writing lost its U+2026 ellipsis");
	// liveSuffix keeps its LEADING space (the card concatenates it onto the label).
	assert.equal(translateIn(en, "toolActivity.liveSuffix"), " \u2014 live");
	assert.ok(translateIn(en, "toolActivity.liveSuffix").startsWith(" "), "liveSuffix lost its leading space");
});

test("the three plural families carry all four CLDR categories in both catalogs", () => {
	for (const base of ["phaseDivider.planSeam", "extractionCoverage.unextractedMessages", "probeDone.strand"]) {
		for (const category of ["one", "few", "many", "other"]) {
			assert.equal(typeof translateIn(en, `${base}.${category}`), "string", `${base}.${category} missing from en.json`);
			assert.equal(typeof translateIn(ru, `${base}.${category}`), "string", `${base}.${category} missing from ru.json`);
		}
	}
});

test("the {count}/{tokens}/{error} contracts render identically in EN and RU", () => {
	// planSeam: EN 1 = "one", 3 = "other"; RU 1 = "one", 2 = "few", 5 = "many".
	assert.equal(translateIn(en, "phaseDivider.planSeam.one", { count: 1 }), "Plan · 1 node");
	assert.equal(translateIn(en, "phaseDivider.planSeam.other", { count: 3 }), "Plan · 3 nodes");
	assert.equal(translateIn(ru, "phaseDivider.planSeam.one", { count: 1 }), "План · 1 узел");
	assert.equal(translateIn(ru, "phaseDivider.planSeam.few", { count: 2 }), "План · 2 узла");
	assert.equal(translateIn(ru, "phaseDivider.planSeam.many", { count: 5 }), "План · 5 узлов");
	// unextractedMessages: EN 1 = "one", 5 = "other".
	assert.equal(translateIn(en, "extractionCoverage.unextractedMessages.one", { count: 1 }), "1 message unextracted");
	assert.equal(translateIn(en, "extractionCoverage.unextractedMessages.other", { count: 5 }), "5 messages unextracted");
	assert.equal(translateIn(ru, "extractionCoverage.unextractedMessages.one", { count: 1 }), "1 сообщение не извлечено");
	assert.equal(translateIn(ru, "extractionCoverage.unextractedMessages.few", { count: 2 }), "2 сообщения не извлечено");
	assert.equal(translateIn(ru, "extractionCoverage.unextractedMessages.many", { count: 5 }), "5 сообщений не извлечено");
	// uncoveredTokens: the {tokens} slot carries the unitless formatTokens output.
	assert.equal(translateIn(en, "extractionCoverage.uncoveredTokens", { tokens: "2k" }), "2k tok uncovered");
	assert.equal(translateIn(ru, "extractionCoverage.uncoveredTokens", { tokens: "2k" }), "2k ток не покрыто");
	// strand: EN 1 = "one", 2 = "other"; RU 1 = "one", 2 = "few", 5 = "many".
	assert.equal(translateIn(en, "probeDone.strand.one", { count: 1 }), "1 strand");
	assert.equal(translateIn(en, "probeDone.strand.other", { count: 2 }), "2 strands");
	assert.equal(translateIn(ru, "probeDone.strand.one", { count: 1 }), "1 направление");
	assert.equal(translateIn(ru, "probeDone.strand.few", { count: 2 }), "2 направления");
	assert.equal(translateIn(ru, "probeDone.strand.many", { count: 5 }), "5 направлений");
	// retried: the {error} slot carries the refusal text.
	assert.equal(translateIn(en, "probeDone.retried", { error: "boom" }), "The prober retried: boom");
	assert.equal(translateIn(ru, "probeDone.retried", { error: "boom" }), "Исследователь повторил: boom");
});

test("toolActivityLabel()/streamingToolActivity()'s bare call stays byte-identical to the pre-i18n labels", () => {
	// The dedicated labels.
	assert.equal(toolActivityLabel("read"), "Reading a file…");
	assert.equal(toolActivityLabel("ls"), "Listing a directory…");
	assert.equal(toolActivityLabel("find"), "Finding files…");
	assert.equal(toolActivityLabel("grep"), "Searching file contents…");
	assert.equal(toolActivityLabel("research"), "Dispatching research…");
	assert.equal(toolActivityLabel("demo"), "Building a demo…");
	assert.equal(toolActivityLabel("visual"), "Making a visual…");
	assert.equal(toolActivityLabel("pdf"), "Reading a PDF…");
	assert.equal(toolActivityLabel("plan_init"), "Drawing up the plan…");
	assert.equal(toolActivityLabel("probe_done"), "Concluding the assessment…");
	// Question tools and unknown tools fall to their fixed labels.
	assert.equal(toolActivityLabel("quiz"), "Writing a question…");
	assert.equal(toolActivityLabel("probe"), "Writing a question…");
	assert.equal(toolActivityLabel("ask_user_question"), "Writing a question…");
	assert.equal(toolActivityLabel("mystery_tool"), "Working…");
	// streamingToolActivity resolves the last assistant message's streaming tool.
	const msg = (role: string, parts: unknown[]): LhViewMessage => ({ id: "m1", role, parts }) as unknown as LhViewMessage;
	const toolPart = (tool: string, state: string) => ({ type: `tool-${tool}`, toolCallId: "c1", state, input: {} });
	assert.equal(streamingToolActivity([msg("assistant", [toolPart("read", "input-streaming")])]), "Reading a file…");
	assert.equal(streamingToolActivity([msg("assistant", [toolPart("quiz", "input-streaming")])]), "Writing a question…");
	assert.equal(streamingToolActivity([msg("assistant", [toolPart("mystery_tool", "input-streaming")])]), "Working…");
	assert.equal(streamingToolActivity([msg("assistant", [toolPart("grep", "output-available")])]), null);
	assert.equal(streamingToolActivity([msg("user", [{ type: "text", text: "hi" }])]), null);
	assert.equal(streamingToolActivity([]), null);
	// Each bare label equals the catalog value at its key (no silent drift).
	assert.equal(toolActivityLabel("read"), translateIn(en, "toolActivity.read"));
	assert.equal(toolActivityLabel("mystery_tool"), translateIn(en, "toolActivity.working"));
	assert.equal(toolActivityLabel("quiz"), translateIn(en, "toolActivity.question"));
});

test("every rendered catalog key exists in both catalogs", () => {
	const files = [
		"components/phase-divider.tsx",
		"components/extraction-coverage.tsx",
		"components/artifacts/probe-done-card.tsx",
		"components/artifacts/live-tool-card.tsx",
		"src/core/pending.ts",
	];
	// The four new blocks (the render sites only reference these).
	const block = "(?:phaseDivider|extractionCoverage|probeDone|toolActivity)";
	const allRendered = new Set<string>();
	const allTemplated = new Set<string>();
	for (const file of files) {
		const src = fs.readFileSync(file, "utf8");
		// Static t("...") / translate("...") keys (underscores included: plan_init).
		const staticRe = new RegExp(`(?:\\bt|translate)\\("(${block}\\.[A-Za-z0-9_]+)"`, "g");
		for (const m of src.matchAll(staticRe)) allRendered.add(m[1]!);
		// Template-literal keys: the key segment after the block is OPTIONAL —
		// `phaseDivider.${DIVIDER_LABEL[phase]}` carries a bare block prefix with a
		// dynamic suffix; the plural families carry a literal key segment
		// (`planSeam`, `unextractedMessages`, `strand`). The `t(` prefix is
		// required (a bare backtick in a comment must not count).
		const templatedRe = new RegExp(`(?:\\bt|translate)\\\(\\\`(${block}(?:\\.[A-Za-z0-9_]+)*)\\.\\$\\{`, "g");
		for (const m of src.matchAll(templatedRe)) allTemplated.add(m[1]!);
	}
	assert(allRendered.size + allTemplated.size > 0, "no render-site keys found — the regexes are stale");
	for (const key of allRendered) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
	}
	// Template prefixes: plural families (with a key segment) expand to the
	// four CLDR categories; bare block prefixes (dynamic suffix) are verified
	// against their ACTUAL code-side key ranges below.
	for (const prefix of allTemplated) {
		if (prefix === "phaseDivider" || prefix === "toolActivity") continue; // dynamic ranges
		for (const category of ["one", "few", "many", "other"]) {
			assert.equal(typeof translateIn(en, `${prefix}.${category}`), "string", `${prefix}.${category} is rendered but missing from en.json`);
			assert.equal(typeof translateIn(ru, `${prefix}.${category}`), "string", `${prefix}.${category} is rendered but missing from ru.json`);
		}
	}
	// The plural-family templates must actually appear (the regexes found them).
	assert(allTemplated.has("phaseDivider.planSeam"), "planSeam template not found — the regex is stale");
	assert(allTemplated.has("extractionCoverage.unextractedMessages"), "unextractedMessages template not found — the regex is stale");
	assert(allTemplated.has("probeDone.strand"), "strand template not found — the regex is stale");
	// The dynamic-suffix ranges are extracted from the CODE ITSELF (not a
	// hardcoded list): DIVIDER_LABEL values in phase-divider.tsx and the
	// ACTIVITY_TOOLS set members in pending.ts — a new member without a
	// catalog key fails this guard.
	const pdSrc = fs.readFileSync("components/phase-divider.tsx", "utf8");
	const chipMatch = pdSrc.match(/DIVIDER_LABEL[^=]*=\s*\{([^}]*)\}/);
	assert(chipMatch, "DIVIDER_LABEL map not found in phase-divider.tsx — the extraction is stale");
	const chipValues = [...chipMatch![1]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
	assert(chipValues.length > 0, "DIVIDER_LABEL has no values — the extraction is stale");
	for (const value of chipValues) {
		assert.equal(typeof translateIn(en, `phaseDivider.${value}`), "string", `phaseDivider.${value} (DIVIDER_LABEL) missing from en.json`);
		assert.equal(typeof translateIn(ru, `phaseDivider.${value}`), "string", `phaseDivider.${value} (DIVIDER_LABEL) missing from ru.json`);
	}
	const pendingSrc = fs.readFileSync("src/core/pending.ts", "utf8");
	const setMatch = pendingSrc.match(/ACTIVITY_TOOLS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
	assert(setMatch, "ACTIVITY_TOOLS set not found in pending.ts — the extraction is stale");
	const toolValues = [...setMatch![1]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
	assert(toolValues.length > 0, "ACTIVITY_TOOLS has no members — the extraction is stale");
	for (const tool of toolValues) {
		assert.equal(typeof translateIn(en, `toolActivity.${tool}`), "string", `toolActivity.${tool} (ACTIVITY_TOOLS) missing from en.json`);
		assert.equal(typeof translateIn(ru, `toolActivity.${tool}`), "string", `toolActivity.${tool} (ACTIVITY_TOOLS) missing from ru.json`);
	}
	// The fallback labels the dynamic ranges bottom out at.
	for (const key of ["toolActivity.question", "toolActivity.working"]) {
		assert.equal(typeof translateIn(en, key), "string", `${key} missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} missing from ru.json`);
	}
});

test("the new blocks keep strict key parity between en.json and ru.json", () => {
	function keyPaths(obj: unknown, prefix = ""): string[] {
		const out: string[] = [];
		for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
			const p = prefix ? `${prefix}.${k}` : k;
			if (v && typeof v === "object" && !Array.isArray(v)) out.push(...keyPaths(v, p));
			else out.push(p);
		}
		return out;
	}
	for (const block of ["phaseDivider", "extractionCoverage", "probeDone", "toolActivity"]) {
		// keyPaths starts with prefix "" — the paths are block-relative already.
		const enKeys = new Set(keyPaths((en as Record<string, unknown>)[block]));
		const ruKeys = new Set(keyPaths((ru as Record<string, unknown>)[block]));
		const missRu = [...enKeys].filter((k) => !ruKeys.has(k));
		const missEn = [...ruKeys].filter((k) => !enKeys.has(k));
		assert.deepEqual(missRu, [], `${block}: keys in en.json missing from ru.json`);
		assert.deepEqual(missEn, [], `${block}: keys in ru.json missing from en.json`);
		assert.ok(enKeys.size > 0, `${block}: empty in en.json`);
	}
});

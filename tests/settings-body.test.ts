/**
 * Tests for the section parsers (settings-storage wave, 2026-09-19):
 * src/server/settings-body.ts — general/agent/appearance/graph strictness.
 * Same discipline as parseSettingsBody (its tests live in
 * default-settings.test.ts): every known field is strict (bad type/shape
 * → 400-style error, never a silent clamp), unknown keys drop, absent
 * fields mean absent overrides. Pure — no fs.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import {
	parseAgentSettingsBody,
	parseAntigravitySettingsBody,
	parseModelsSettingsBody,
	parseAppearanceSettingsBody,
	parseGeneralSettingsBody,
	parseCompactionSettingsBody,
	parseGraphSettingsBody,
	SETTINGS_SECTIONS,
} from "../src/server/settings-body.ts";

describe("parseGeneralSettingsBody", () => {
	it("parses {} and {autoUpdate} replace-whole", () => {
		const empty = parseGeneralSettingsBody({});
		assert.ok(empty.ok);
		assert.deepEqual(empty.settings, {});
		const on = parseGeneralSettingsBody({ autoUpdate: true });
		assert.ok(on.ok);
		assert.deepEqual(on.settings, { autoUpdate: true });
	});

	it("rejects non-objects and non-boolean autoUpdate", () => {
		assert.equal(parseGeneralSettingsBody("x").ok, false);
		assert.equal(parseGeneralSettingsBody({ autoUpdate: "yes" }).ok, false);
	});
});

describe("parseAgentSettingsBody", () => {
	it("worker concurrency accepts positive safe integers only; absent resets to the default", () => {
		for (const value of [1, 8, 100_000, Number.MAX_SAFE_INTEGER]) {
			assert.deepEqual(parseAgentSettingsBody({ workerRequestConcurrency: value, tools: { research: false } }), {
				ok: true, settings: { workerRequestConcurrency: value, tools: { research: false } },
			});
		}
		for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, -Infinity, "8", "", null, true, [], {}]) {
			const result = parseAgentSettingsBody({ workerRequestConcurrency: value });
			assert.equal(result.ok, false, String(value));
			if (!result.ok) assert.match(result.error, /workerRequestConcurrency.*positive.*safely representable whole number/);
		}
		assert.deepEqual(parseAgentSettingsBody({ workerRequestConcurrency: undefined }), { ok: true, settings: {} });
	});

	it("models: valid roles with model pair and/or thinkingLevel; unknown role is a 400 with the list", () => {
		const r = parseAgentSettingsBody({
			models: {
				researcher: { model: { provider: "openrouter", id: "qwen/qwen3.8-flash" } },
				auditor: { thinkingLevel: "high" },
			},
		});
		assert.ok(r.ok);
		assert.deepEqual(r.settings.models, {
			researcher: { model: { provider: "openrouter", id: "qwen/qwen3.8-flash" } },
			auditor: { thinkingLevel: "high" },
		});
		const bad = parseAgentSettingsBody({ models: { teacher: {} } });
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.match(bad.error, /unknown role "teacher" \(supported: researcher, demoBuilder, visualMaker, extractor, auditor, sideQuestion\)/);
		const malformed = parseAgentSettingsBody({ models: { researcher: { model: { provider: 1, id: "x" } } } });
		assert.equal(malformed.ok, false);
	});

	it("tools and prompts: boolean maps; non-boolean values are 400s", () => {
		const r = parseAgentSettingsBody({ tools: { research: false }, prompts: { "system-prompt.md": true } });
		assert.ok(r.ok);
		assert.deepEqual(r.settings.tools, { research: false });
		assert.deepEqual(r.settings.prompts, { "system-prompt.md": true });
		assert.equal(parseAgentSettingsBody({ tools: { quiz: "no" } }).ok, false);
		assert.equal(parseAgentSettingsBody({ prompts: { "x.md": 1 } }).ok, false);
		// switch validity (segment membership, file presence) is the ROUTE's
		// cross-validation — the parser only sees shapes.
	});

	it("search: recognizes Exa, Firecrawl, and Ollama and rejects unknown engines", () => {
		const ok = parseAgentSettingsBody({ search: { engine: "tavily" } });
		assert.ok(ok.ok);
		assert.deepEqual(ok.settings.search, { engine: "tavily" });
		const exa = parseAgentSettingsBody({ search: { engine: "exa" } });
		assert.ok(exa.ok);
		assert.deepEqual(exa.settings.search, { engine: "exa" });
		const fc = parseAgentSettingsBody({ search: { engine: "firecrawl" } });
		assert.ok(fc.ok);
		assert.deepEqual(fc.settings.search, { engine: "firecrawl" });
		const ollama = parseAgentSettingsBody({ search: { engine: "ollama" } });
		assert.ok(ollama.ok);
		assert.deepEqual(ollama.settings.search, { engine: "ollama" });
		assert.equal(parseAgentSettingsBody({ search: { engine: "deepseek" } }).ok, false);
		assert.equal(parseAgentSettingsBody({ search: { engine: "chatgpt" } }).ok, false);
		const clear = parseAgentSettingsBody({ search: {} });
		assert.ok(clear.ok);
		assert.equal(clear.settings.search, undefined, "absent engine = back to auto-detect");
		assert.equal(parseAgentSettingsBody({ search: { engine: "google" } }).ok, false);
		assert.equal(parseAgentSettingsBody({ search: "tavily" }).ok, false, "search must be an object");
		assert.equal(parseAgentSettingsBody({ search: { engine: 1 } }).ok, false);
	});

	it("graphTools: strict object subsection, enabled boolean when present — wave 7, 2026-09-23", () => {
		const off = parseAgentSettingsBody({ graphTools: { enabled: false } });
		assert.ok(off.ok);
		assert.deepEqual(off.settings.graphTools, { enabled: false });
		const bare = parseAgentSettingsBody({ graphTools: {} });
		assert.ok(bare.ok);
		assert.deepEqual(bare.settings.graphTools, {}, "explicit subsection with no key = the default ON");
		assert.equal(parseAgentSettingsBody({ graphTools: "off" }).ok, false, "graphTools must be an object");
		assert.equal(parseAgentSettingsBody({ graphTools: { enabled: "yes" } }).ok, false, "enabled must be a boolean");
		assert.equal(parseAgentSettingsBody({ graphTools: null }).ok, false);
	});

	it("an empty {} agent section parses to {} (replace-whole clear)", () => {
		const r = parseAgentSettingsBody({});
		assert.ok(r.ok);
		assert.deepEqual(r.settings, {});
	});
});

describe("parseAppearanceSettingsBody", () => {
	it("parses every field; hex-or-null colors; clamps happen at sanitize, rejects here", () => {
		const r = parseAppearanceSettingsBody({
			theme: "catppuccin-latte",
			background: "#ffffff",
			fontFamily: "Some Font",
			proseFontSize: 20,
			sessionNameSerif: false,
			mdRendering: { headingWeight: 700, boldColor: "#ff8800", italicColor: null },
		});
		assert.ok(r.ok);
		assert.deepEqual(r.settings, {
			theme: "catppuccin-latte",
			background: "#ffffff",
			fontFamily: "Some Font",
			proseFontSize: 20,
			sessionNameSerif: false,
			mdRendering: { headingWeight: 700, boldColor: "#ff8800", italicColor: null },
		});
	});

	it("rejects bad enums, ranges, and colors — with specific messages, never clamps", () => {
		const cases: unknown[] = [
			{ theme: "Sepia!" },
			{ background: "blue" },
			{ background: 42 },
			{ fontFamily: "" },
			{ fontFamily: 12 },
			{ proseFontSize: 30 },
			{ proseFontSize: 64.5 },
			{ sessionNameSerif: 1 },
			{ mdRendering: { headingWeight: 1000 } },
			{ mdRendering: { boldColor: "red" } },
		];
		for (const body of cases) {
			assert.equal(parseAppearanceSettingsBody(body).ok, false, JSON.stringify(body));
		}
		// boundary values that MUST pass: 12 and 24, 100 and 900, #fff
		assert.ok(parseAppearanceSettingsBody({ proseFontSize: 12 }));
		assert.ok(parseAppearanceSettingsBody({ proseFontSize: 24 }));
		assert.ok(parseAppearanceSettingsBody({ mdRendering: { headingWeight: 100 } }));
		assert.ok(parseAppearanceSettingsBody({ mdRendering: { headingWeight: 900 } }));
		assert.ok(parseAppearanceSettingsBody({ background: "#abc" }));
		// null = "the theme's color" — explicit, valid
		assert.ok(parseAppearanceSettingsBody({ background: null, fontFamily: null }));
	});

	it("accepts a theme id and color overrides, rejects bad values", () => {
		const ok = parseAppearanceSettingsBody({ theme: "rose-pine-dawn", colors: { warning: "#f0f0f0", error: null } });
		assert.ok(ok.ok);
		assert.deepEqual(ok.ok && ok.settings, { theme: "rose-pine-dawn", colors: { warning: "#f0f0f0", error: null } });
		const badTheme = parseAppearanceSettingsBody({ theme: "Rosé Pine" });
		assert.equal(badTheme.ok, false);
		assert.match(!badTheme.ok ? badTheme.error : "", /theme must be a theme id/);
		const unknownColor = parseAppearanceSettingsBody({ colors: { sepia: "#000000" } });
		assert.equal(unknownColor.ok, false);
		assert.match(!unknownColor.ok ? unknownColor.error : "", /unknown color "sepia"/);
		assert.equal(parseAppearanceSettingsBody({ colors: { error: "red" } }).ok, false);
		assert.equal(parseAppearanceSettingsBody({ colors: "red" }).ok, false);
	});

	it("drops the light-mode wave's mode/lightBackground like any unknown key", () => {
		const ok = parseAppearanceSettingsBody({ mode: "light", lightBackground: "#f0f0f0" });
		assert.ok(ok.ok);
		assert.deepEqual(ok.ok && ok.settings, {});
	});

	it("rejects non-object bodies and non-object mdRendering", () => {
		assert.equal(parseAppearanceSettingsBody([1]).ok, false);
		assert.equal(parseAppearanceSettingsBody({ mdRendering: "big" }).ok, false);
	});
});

describe("parseGraphSettingsBody", () => {
	it("parses the collapsed section replace-whole (wave 7: the master switch ONLY)", () => {
		const r = parseGraphSettingsBody({ enabled: false });
		assert.ok(r.ok);
		assert.deepEqual(r.settings, { enabled: false });
		assert.equal(parseGraphSettingsBody({}).ok, true);
	});

	it("rejects non-boolean switches and unknown bodies", () => {
		assert.equal(parseGraphSettingsBody({ enabled: "off" }).ok, false);
		assert.equal(parseGraphSettingsBody("nope").ok, false);
	});

	it("rendering (2026-10-06): boolean display switch — replace-whole like every sibling", () => {
		const off = parseGraphSettingsBody({ enabled: true, rendering: false });
		assert.ok(off.ok);
		assert.deepEqual(off.settings, { enabled: true, rendering: false });
		// absent = unset (factory ON at resolution)
		const absent = parseGraphSettingsBody({ enabled: true });
		assert.ok(absent.ok);
		assert.deepEqual(absent.settings, { enabled: true });
		assert.equal(parseGraphSettingsBody({ rendering: "off" }).ok, false, "rendering must be a boolean");
	});

	it("extractionChunkTokens: whole tokens ≥ the 500 floor (extraction-UX redesign, 2026-09-24)", () => {
		const ok = parseGraphSettingsBody({ enabled: true, extractionChunkTokens: 2048 });
		assert.ok(ok.ok);
		assert.deepEqual(ok.settings, { enabled: true, extractionChunkTokens: 2048 });
		// absent = unset — replace-whole keeps the factory default at resolution
		const absent = parseGraphSettingsBody({ enabled: true });
		assert.ok(absent.ok);
		assert.deepEqual(absent.settings, { enabled: true });
		// fractions floor to whole tokens
		const fraction = parseGraphSettingsBody({ extractionChunkTokens: 1024.9 });
		assert.ok(fraction.ok);
		assert.equal(fraction.settings.extractionChunkTokens, 1024);
		// below the cost floor: 400 with the floor named (penny-batches)
		const tiny = parseGraphSettingsBody({ extractionChunkTokens: 100 });
		assert.equal(tiny.ok, false, "below-floor rejected");
		assert.match(tiny.ok === false ? tiny.error : "", /at least 500/);
		// junk shapes: 400
		assert.equal(parseGraphSettingsBody({ extractionChunkTokens: "4096" }).ok, false);
		assert.equal(parseGraphSettingsBody({ extractionChunkTokens: NaN }).ok, false);
		assert.equal(parseGraphSettingsBody({ extractionChunkTokens: null }).ok, false);
	});

	it("the dead wave-6 rungs in a body are ignored — the section collapses on write", () => {
		// Old clients may still send {embedding: true, embeddingModel: …};
		// the parser reads ONLY the master switch — the dead keys are not
		// an error, they are just not part of the section anymore.
		const r = parseGraphSettingsBody({ enabled: false, clustering: true, labeling: true });
		assert.ok(r.ok);
		assert.deepEqual(r.settings, { enabled: false });
	});
});

describe("parseCompactionSettingsBody (owner round 14)", () => {
	it("rejects non-boolean reasoning choices rather than silently changing the estimator", () => {
		for (const includeReasoning of ["true", "false", 0, 1, null, [], {}]) {
			const result = parseCompactionSettingsBody({ includeReasoning });
			assert.ok(!result.ok);
			assert.match(result.error, /includeReasoning must be true or false/);
		}
	});
	it("parses a threshold; absent = the empty section (factory default at resolution)", () => {
		const r = parseCompactionSettingsBody({ thresholdTokens: 120000 });
		assert.ok(r.ok);
		assert.deepEqual(r.settings, { thresholdTokens: 120000 });
		const none = parseCompactionSettingsBody({});
		assert.ok(none.ok);
		assert.deepEqual(none.settings, {});
	});
	it("floors to integers", () => {
		const r = parseCompactionSettingsBody({ thresholdTokens: 120000.9 });
		assert.ok(r.ok);
		assert.equal(r.settings.thresholdTokens, 120000);
	});
	it("rejects below the 32k floor with the anti-churn rationale", () => {
		const r = parseCompactionSettingsBody({ thresholdTokens: 20_000 });
		assert.ok(!r.ok);
		assert.match(r.error ?? "", /at least 32000/);
		assert.match(r.error ?? "", /churn/);
	});
	it("rejects non-numbers", () => {
		const r = parseCompactionSettingsBody({ thresholdTokens: "big" });
		assert.ok(!r.ok);
		assert.match(r.error ?? "", /must be a number/);
	});
});

describe("SETTINGS_SECTIONS (the route's section map)", () => {
	it("maps the supported record sections", () => {
		// compaction joined (owner round 14): its own section PUT — the
		// threshold is engine behavior, not an agent-section key. The custom
		// endpoint is NOT a section: it is one more provider in the Keys list,
		// connected through POST /api/custom-provider.
		assert.deepEqual(
			Object.keys(SETTINGS_SECTIONS),
			["general", "chat", "agent", "appearance", "graph", "compaction", "models", "dictation", "claudeCode", "antigravity"],
		);
	});
});

describe("parseModelsSettingsBody (model slots wave, 2026-09-20)", () => {
	it("parses the three slot tiers — model required, level rides (BYOK, owner 2026-09-22)", () => {
		const r = parseModelsSettingsBody({
			strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } },
			cheap: { model: { provider: "zai", id: "glm-5.3-flash" }, thinkingLevel: "high" },
			vision: { model: { provider: "zai", id: "glm-5.3-flash" }, thinkingLevel: "low" },
		});
		assert.ok(r.ok);
		assert.deepEqual(r.settings, {
			strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } },
			cheap: { model: { provider: "zai", id: "glm-5.3-flash" }, thinkingLevel: "high" },
			vision: { model: { provider: "zai", id: "glm-5.3-flash" }, thinkingLevel: "low" },
		});
		// a thinkingLevel WITHOUT a model can never run (no factory floor)
		const levelOnly = parseModelsSettingsBody({ cheap: { thinkingLevel: "high" } });
		assert.equal(levelOnly.ok, false);
		if (!levelOnly.ok) {
			assert.match(levelOnly.error, /slot "cheap" must set a model/);
		}
	});

	it("{} is the legal clear-slots write", () => {
		const r = parseModelsSettingsBody({});
		assert.ok(r.ok);
		assert.deepEqual(r.settings, {});
	});

	it("unknown slots are 400s with the supported list", () => {
		const bad = parseModelsSettingsBody({ mega: { thinkingLevel: "high" } });
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.match(bad.error, /unknown slot "mega" \(supported: strong, cheap, vision\)/);
	});

	it("a present-but-empty slot object is rejected (absent slot = unset)", () => {
		const bad = parseModelsSettingsBody({ strong: {} });
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.match(bad.error, /slot "strong" must set a model/);
	});

	it("malformed slot shapes are 400s", () => {
		assert.equal(parseModelsSettingsBody({ cheap: { model: { provider: "x" } } }).ok, false);
		assert.equal(parseModelsSettingsBody({ vision: { thinkingLevel: 7 } }).ok, false);
		assert.equal(parseModelsSettingsBody("nope").ok, false);
	});
});

describe("parseAntigravitySettingsBody & sanitizeUserSettings (allowBackgroundUse)", () => {
	it("parses boolean allowBackgroundUse and rejects non-booleans", () => {
		const enabled = parseAntigravitySettingsBody({ enabled: true, allowBackgroundUse: true });
		assert.ok(enabled.ok);
		assert.deepEqual(enabled.settings, { enabled: true, allowBackgroundUse: true });

		const disabled = parseAntigravitySettingsBody({ enabled: true, allowBackgroundUse: false });
		assert.ok(disabled.ok);
		assert.deepEqual(disabled.settings, { enabled: true, allowBackgroundUse: false });

		for (const bad of ["true", 1, 0, null, {}, []]) {
			const rejected = parseAntigravitySettingsBody({ enabled: true, allowBackgroundUse: bad });
			assert.equal(rejected.ok, false);
			if (!rejected.ok) assert.match(rejected.error, /allowBackgroundUse must be a boolean/);
		}
	});

	it("sanitizes antigravity.allowBackgroundUse strictly as boolean, defaulting to absent (off)", () => {
		const missing = sanitizeUserSettings({ version: 1, antigravity: { enabled: true } });
		assert.equal(missing?.antigravity?.allowBackgroundUse, undefined);

		const invalid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, allowBackgroundUse: "yes" } });
		assert.equal(invalid?.antigravity?.allowBackgroundUse, undefined);

		const valid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, allowBackgroundUse: true } });
		assert.equal(valid?.antigravity?.allowBackgroundUse, true);
	});
});

describe("parseAntigravitySettingsBody & sanitizeUserSettings (allowPluginInference)", () => {
	it("parses boolean allowPluginInference and rejects non-booleans", () => {
		const enabled = parseAntigravitySettingsBody({ enabled: true, allowPluginInference: true });
		assert.ok(enabled.ok);
		assert.deepEqual(enabled.settings, { enabled: true, allowPluginInference: true });

		const disabled = parseAntigravitySettingsBody({ enabled: true, allowPluginInference: false });
		assert.ok(disabled.ok);
		assert.deepEqual(disabled.settings, { enabled: true, allowPluginInference: false });

		for (const bad of ["true", 1, 0, null, {}, []]) {
			const rejected = parseAntigravitySettingsBody({ enabled: true, allowPluginInference: bad });
			assert.equal(rejected.ok, false);
			if (!rejected.ok) assert.match(rejected.error, /allowPluginInference must be a boolean/);
		}
	});

	it("sanitizes antigravity.allowPluginInference strictly as boolean, defaulting to absent (off)", () => {
		const missing = sanitizeUserSettings({ version: 1, antigravity: { enabled: true } });
		assert.equal(missing?.antigravity?.allowPluginInference, undefined);

		const invalid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, allowPluginInference: "yes" } });
		assert.equal(invalid?.antigravity?.allowPluginInference, undefined);

		const valid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, allowPluginInference: true } });
		assert.equal(valid?.antigravity?.allowPluginInference, true);
	});
});

describe("parseAntigravitySettingsBody & sanitizeUserSettings (autoRetryEmptyResponses)", () => {
	it("parses boolean autoRetryEmptyResponses and rejects non-booleans", () => {
		const enabled = parseAntigravitySettingsBody({ enabled: true, autoRetryEmptyResponses: true });
		assert.ok(enabled.ok);
		assert.deepEqual(enabled.settings, { enabled: true, autoRetryEmptyResponses: true });

		const disabled = parseAntigravitySettingsBody({ enabled: true, autoRetryEmptyResponses: false });
		assert.ok(disabled.ok);
		assert.deepEqual(disabled.settings, { enabled: true, autoRetryEmptyResponses: false });

		for (const bad of ["true", 1, 0, null, {}, []]) {
			const rejected = parseAntigravitySettingsBody({ enabled: true, autoRetryEmptyResponses: bad });
			assert.equal(rejected.ok, false);
			if (!rejected.ok) assert.match(rejected.error, /autoRetryEmptyResponses must be a boolean/);
		}
	});

	it("sanitizes antigravity.autoRetryEmptyResponses strictly as boolean, defaulting to absent (off)", () => {
		const missing = sanitizeUserSettings({ version: 1, antigravity: { enabled: true } });
		assert.equal(missing?.antigravity?.autoRetryEmptyResponses, undefined);

		const invalid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoRetryEmptyResponses: "yes" } });
		assert.equal(invalid?.antigravity?.autoRetryEmptyResponses, undefined);

		const valid = sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoRetryEmptyResponses: true } });
		assert.equal(valid?.antigravity?.autoRetryEmptyResponses, true);
	});
});

describe("parseAntigravitySettingsBody & sanitizeUserSettings (compactionModel)", () => {
	it("parses an explicit summarizer, treats null as following the cheap slot, and rejects bad shapes", () => {
		const chosen = parseAntigravitySettingsBody({ enabled: true, compactionModel: { provider: "openrouter", id: "cheap", thinkingLevel: "low" } });
		assert.ok(chosen.ok);
		assert.deepEqual(chosen.settings, { enabled: true, compactionModel: { provider: "openrouter", id: "cheap", thinkingLevel: "low" } });

		const follow = parseAntigravitySettingsBody({ enabled: true, compactionModel: null });
		assert.ok(follow.ok);
		assert.deepEqual(follow.settings, { enabled: true });

		for (const bad of ["x", 1, {}, { provider: "p" }, { provider: "p", id: "" }, { provider: "p", id: "i", thinkingLevel: 3 }]) {
			const rejected = parseAntigravitySettingsBody({ enabled: true, compactionModel: bad });
			assert.equal(rejected.ok, false);
		}
	});

	it("sanitizes antigravity.compactionModel, dropping malformed values", () => {
		const valid = sanitizeUserSettings({ version: 1, antigravity: { compactionModel: { provider: "p", id: "i" } } });
		assert.deepEqual(valid?.antigravity?.compactionModel, { provider: "p", id: "i" });
		const invalid = sanitizeUserSettings({ version: 1, antigravity: { compactionModel: { provider: 1 } } });
		assert.equal(invalid?.antigravity?.compactionModel, undefined);
	});
});

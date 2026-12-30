/** Claude-code runtime-error i18n drift guards (i18n wave, increment 10b).
 *  THE guarantees:
 *   1. the EN mirror (CLAUDE_CODE_RUNTIME_EN) stays byte-identical to
 *      messages/en.json claudeCodeRuntime.* — leaf-for-leaf — so the
 *      English chat banner renders exactly the strings it rendered before
 *      the i18n wave; the mirror covers exactly the FIXED leaves (the three
 *      interpolated templates are absent here by design);
 *   2. the claudeCodeRuntime block keeps strict key parity between en.json
 *      and ru.json (a new key without a RU counterpart fails here);
 *   3. every RU value is a real translation (not an EN copy);
 *   4. the live throw-site anchors (the constants.ts enum members, the
 *      stream.ts message constants, the eight tool-consistency fail()
 *      literals, the two tool-bridge.ts literals, the launch.ts version
 *      throw) stay byte-identical to the EN anchors — extracted from the
 *      sources, not a hardcoded list; the three INTERPOLATED keys are
 *      pinned the other way round: their throw sites call the translate
 *      seam with the catalog key + the exact placeholder values, and the
 *      EN catalog templates render the pre-i18n texts byte-identically;
 *   5. identity recognition: claudeCodeRuntimeErrorT() re-translates every
 *      known EN form (byte-identical under the EN seam, localized under the
 *      RU seam) and leaves unknown text, undefined and empty alone;
 *   6. the session-core boundary re-translates at RENDER time: the seam
 *      call is wired (extracted from the source), and a SessionModel with a
 *      persisted EN runtime error renders the RU text under an injected RU
 *      translate while the EN fallback (no translate) stays byte-identical;
 *   7. the throw-site seam is wired at every interpolated write site
 *      (formatRefusalMessage, setStopReason, the launcher version-update
 *      throw — extracted from the sources), and piEngineForSpec routes
 *      claude-code through the locale-keyed instance cache;
 *   8. instance-cache stability: the EN instance IS the module-level
 *      streamClaudeCode (the pre-i18n production instance, byte-identical
 *      behavior), a non-default translate gets ONE stable cached instance
 *      (the live-process `owner` must not churn across requests), and the
 *      server's serverTranslateFor memoizes its closures per locale so the
 *      identity-keyed cache stays bounded in production.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { translateEn, translateIn, type Translate } from "../src/core/i18n.ts";
import { CLAUDE_CODE_RUNTIME_EN, claudeCodeRuntimeErrorT } from "../src/core/claude-code-runtime.ts";
import { CLAUDE_CODE_PROVIDER } from "../src/core/contracts/claude-code.ts";
import type { LhMessage } from "../src/core";
import { SessionModel } from "../components/session-core.ts";
import { claudeCodeStreamFor, streamClaudeCode } from "../src/agent/claude-code/stream.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

/** The catalog block's leaf keys (full dotted paths). */
const leafKeys = (prefix: string, block: Record<string, unknown>): string[] =>
	Object.keys(block).map((key) => `${prefix}.${key}`);

/** The RU seam (the shape the app's useT() takes over the ru catalog). */
const ruTranslate: Translate = (key, values) => translateIn(ru, key, values);

/** The three interpolated templates: translated at the WRITE site, so they
 *  are deliberately absent from the render-time mirror. */
const INTERPOLATED_ONLY = ["claudeCodeRuntime.modelRefused", "claudeCodeRuntime.unhandledStopReason", "claudeCodeRuntime.versionUpdateRequired"] as const;

test("the EN mirror stays byte-identical to messages/en.json claudeCodeRuntime.*", () => {
	const enBlock = (en as { claudeCodeRuntime?: Record<string, unknown> }).claudeCodeRuntime;
	const ruBlock = (ru as { claudeCodeRuntime?: Record<string, unknown> }).claudeCodeRuntime;
	assert.ok(enBlock, "en.json must have claudeCodeRuntime");
	assert.ok(ruBlock, "ru.json must have claudeCodeRuntime");
	// Leaf-for-leaf: every mirror entry equals the catalog leaf.
	for (const [key, text] of Object.entries(CLAUDE_CODE_RUNTIME_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
	// The mirror covers exactly the FIXED leaves: the catalog block minus the
	// three interpolated templates (no extra, no missing).
	const fixedKeys = leafKeys("claudeCodeRuntime", enBlock).filter((key) => !(INTERPOLATED_ONLY as readonly string[]).includes(key)).sort();
	assert.deepEqual(Object.keys(CLAUDE_CODE_RUNTIME_EN).sort(), fixedKeys, "the EN mirror and the FIXED catalog leaves diverge");
	// Recognition rides exact rendered text: duplicate values would collapse
	// the recognition map, so the mirror must be value-unique.
	assert.equal(new Set(Object.values(CLAUDE_CODE_RUNTIME_EN)).size, Object.keys(CLAUDE_CODE_RUNTIME_EN).length, "the mirror has duplicate EN values");
	// Strict key parity between the catalogs (all 19 leaves).
	assert.deepEqual(leafKeys("claudeCodeRuntime", ruBlock).sort(), leafKeys("claudeCodeRuntime", enBlock).sort(), "claudeCodeRuntime key parity between en.json and ru.json");
});

test("every RU claudeCodeRuntime value is a real translation (not an EN copy)", () => {
	// Sample values for the interpolated templates' placeholders.
	const sample: Record<string, Record<string, unknown>> = {
		"claudeCodeRuntime.unhandledStopReason": { reason: "end_turn" },
		"claudeCodeRuntime.versionUpdateRequired": { version: "2.0.0", minimumVersion: "2.1.259" },
	};
	for (const key of leafKeys("claudeCodeRuntime", (en as { claudeCodeRuntime: Record<string, unknown> }).claudeCodeRuntime)) {
		const values = sample[key];
		const enValue = translateIn(en, key, values);
		const ruValue = translateIn(ru, key, values);
		assert.equal(typeof ruValue, "string", `${key} RU missing`);
		assert.notEqual(ruValue, enValue, `${key} RU copies EN`);
	}
});

test("the live throw-site anchors stay byte-identical (extracted from the sources)", () => {
	// The constants.ts enum members (the CLI-found / signed-in guards).
	const constantsSrc = fs.readFileSync("src/agent/claude-code/constants.ts", "utf8");
	const cliNotFound = constantsSrc.match(/CliNotFound = "([^"]+)"/);
	const notSignedIn = constantsSrc.match(/NotSignedIn = "([^"]+)"/);
	assert.ok(cliNotFound, "the CliNotFound extraction is stale");
	assert.ok(notSignedIn, "the NotSignedIn extraction is stale");
	assert.equal(cliNotFound[1], CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.cliNotFound"], "CliNotFound drifted from the EN mirror");
	assert.equal(notSignedIn[1], CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.notSignedIn"], "NotSignedIn drifted from the EN mirror");
	// The stream.ts message constants (start / stop-reason / not-streamed).
	const streamSrc = fs.readFileSync("src/agent/claude-code/stream.ts", "utf8");
	const constantKey: Record<string, string> = {
		START_FAILED_MESSAGE: "claudeCodeRuntime.startFailed",
		NO_STOP_REASON_MESSAGE: "claudeCodeRuntime.endedWithoutStopReason",
		NOT_STREAMED_MESSAGE: "claudeCodeRuntime.finishedWithoutStreaming",
	};
	for (const [name, key] of Object.entries(constantKey)) {
		const m = streamSrc.match(new RegExp(`${name} = "([^"]+)"`));
		assert.ok(m, `the ${name} extraction is stale`);
		assert.equal(m[1], CLAUDE_CODE_RUNTIME_EN[key], `${name} drifted from the EN mirror`);
	}
	// The eight tool-consistency fail() literals: every one must be mirrored.
	const failLiterals = [...streamSrc.matchAll(/this\.fail\("([^"]+)"/g)].map((m) => m[1]!);
	const mirrored = new Set(Object.values(CLAUDE_CODE_RUNTIME_EN));
	for (const text of failLiterals) {
		assert.ok(mirrored.has(text), `the stream.ts fail() literal "${text}" is not in the EN mirror`);
	}
	// The two tool-bridge.ts literals (MCP identity + undeclared tool).
	const bridgeSrc = fs.readFileSync("src/agent/claude-code/tool-bridge.ts", "utf8");
	const identity = bridgeSrc.match(/MCP_IDENTITY_ERROR = "([^"]+)"/);
	assert.ok(identity, "the MCP_IDENTITY_ERROR extraction is stale");
	assert.equal(identity[1], CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.mcpIdentityError"], "MCP_IDENTITY_ERROR drifted from the EN mirror");
	const undeclared = bridgeSrc.match(/McpError\(ErrorCode\.InvalidParams, "([^"]+)"\)/);
	assert.ok(undeclared, "the undeclared-tool extraction is stale");
	assert.equal(undeclared[1], CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.undeclaredHarnessTool"], "the undeclared-tool literal drifted from the EN mirror");
	// The launch.ts version-check throw (a FIXED string).
	const launchSrc = fs.readFileSync("src/agent/claude-code/launch.ts", "utf8");
	assert.ok(launchSrc.includes(`"${CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.versionCheckFailed"]}"`), "the version-check throw drifted from the EN mirror");
	// The three INTERPOLATED keys are translated at the WRITE site (the
	// increment-7 piEngineForSpec seam): pin (a) each write site calls the
	// translate seam with the catalog key and the exact placeholder values,
	// and (b) the EN catalog templates render the pre-i18n texts
	// byte-identically (the hardcoded anchors).
	assert.ok(launchSrc.includes(`translate("claudeCodeRuntime.versionUpdateRequired", { version: status.version, minimumVersion: status.minimumVersion })`), "the version-update throw site drifted from the seam");
	assert.equal(translateIn(en, "claudeCodeRuntime.versionUpdateRequired", { version: "2.0.0", minimumVersion: "2.1.259" }), "Claude Code 2.0.0 requires an update. LearnHarness requires at least 2.1.259; update Claude Code outside LearnHarness.", "the EN version-update template is no longer the pre-i18n text");
	assert.ok(streamSrc.includes(`this.translate("claudeCodeRuntime.unhandledStopReason", { reason: stopReason })`), "the stop-reason write site drifted from the seam");
	assert.equal(translateIn(en, "claudeCodeRuntime.unhandledStopReason", { reason: "end_turn" }), "Unhandled stop reason: end_turn", "the EN stop-reason template is no longer the pre-i18n text");
	// The refusal base: the constant stays the EN anchor for the catalog leaf,
	// and the write site localizes it through the seam (the CLI's category/
	// explanation suffix is raw diagnostic data and passes through verbatim).
	const refused = streamSrc.match(/REFUSAL_MESSAGE = "([^"]+)"/);
	assert.ok(refused, "the REFUSAL_MESSAGE extraction is stale");
	assert.equal(refused[1], translateIn(en, "claudeCodeRuntime.modelRefused"), "the refusal base drifted from the catalog");
	assert.ok(streamSrc.includes(`translate("claudeCodeRuntime.modelRefused")`), "the refusal-base write site drifted from the seam");
});

test("identity recognition: known EN forms re-translate; unknown text, undefined and empty stay raw", () => {
	// Every known EN form is recognized and re-translated under BOTH seams:
	// the EN seam renders byte-identical (the pre-i18n banner text), the RU
	// seam localizes.
	for (const [key, text] of Object.entries(CLAUDE_CODE_RUNTIME_EN)) {
		assert.equal(claudeCodeRuntimeErrorT(text, translateEn), text, `${key} did not re-translate byte-identically under EN`);
		const localized = claudeCodeRuntimeErrorT(text, ruTranslate);
		assert.equal(typeof localized, "string", `${key} did not localize under RU`);
		assert.notEqual(localized, text, `${key} RU did not resolve`);
	}
	// Unrecognized text, undefined and empty are never touched.
	assert.equal(claudeCodeRuntimeErrorT("Some foreign CLI error", translateEn), undefined);
	assert.equal(claudeCodeRuntimeErrorT(undefined, translateEn), undefined);
	assert.equal(claudeCodeRuntimeErrorT("", translateEn), undefined);
});

test("the session-core boundary re-translates at render time", () => {
	const src = fs.readFileSync("components/session-core.ts", "utf8");
	// The claude-code seam call is wired into the providerError computation
	// (non-vacuous, exactly once — the boundary is ONE point), alongside the
	// antigravity recognizer.
	const calls = [...src.matchAll(/claudeCodeRuntimeErrorT\(latest\.errorMessage, this\.translate\)/g)];
	assert.equal(calls.length, 1, "the session-core boundary seam is missing or duplicated — the extraction is stale");
	// Behavioral: a persisted EN runtime error renders the RU text under an
	// injected RU translate, and the EN fallback stays byte-identical.
	const enForm = CLAUDE_CODE_RUNTIME_EN["claudeCodeRuntime.cliNotFound"];
	const failed: LhMessage = {
		id: "fixture-failure", role: "assistant", content: [{ type: "text", text: "fixture" }],
		api: "claude-code-cli", provider: CLAUDE_CODE_PROVIDER, model: "fixture",
		stopReason: "error", errorMessage: enForm, timestamp: 1,
	} as LhMessage;
	const model = new SessionModel({ chatId: "fixture", initialMessages: [failed], translate: ruTranslate });
	assert.equal(model.getState().error?.message, translateIn(ru, "claudeCodeRuntime.cliNotFound"), "the boundary did not re-translate under RU");
	assert.equal(new SessionModel({ chatId: "fixture", initialMessages: [failed] }).getState().error?.message, enForm, "the EN fallback is not byte-identical");
	// Unknown text passes through raw.
	const unknown: LhMessage = { ...failed, errorMessage: "Some foreign CLI error" } as LhMessage;
	assert.equal(new SessionModel({ chatId: "fixture", initialMessages: [unknown] }).getState().error?.message, "Some foreign CLI error", "unknown text did not pass through raw");
});

test("the throw-site seam is wired and the instance cache keeps the live-process owner stable", async (t) => {
	// piEngineForSpec routes claude-code through the locale-keyed cache
	// (the increment-10b branch, extracted from the source).
	const modelsSrc = fs.readFileSync("src/agent/models.ts", "utf8");
	assert.ok(modelsSrc.includes("spec.provider === CLAUDE_CODE_PROVIDER ? claudeCodeStreamFor(translate)"), "the piEngineForSpec claude-code branch drifted from the seam");

	// The EN instance IS the module-level production instance: the pre-i18n
	// streamClaudeCode object itself (the registered provider keeps pointing
	// at it too), so the English path is byte-identical by construction.
	assert.equal(claudeCodeStreamFor(translateEn), streamClaudeCode, "the EN claude-code instance is not the pre-i18n production instance");
	assert.equal(claudeCodeStreamFor(), streamClaudeCode, "the default claude-code instance is not the pre-i18n production instance");

	// A non-default translate gets ONE stable cached instance. piEngineForSpec
	// runs PER REQUEST and each stream function carries its own `owner` Symbol:
	// a churned owner would break the live-process reuse the question tool
	// depends on (its call is held across requests until the learner answers).
	const ruInstance = claudeCodeStreamFor(ruTranslate);
	assert.notEqual(ruInstance, streamClaudeCode, "the RU instance must differ from the EN instance");
	assert.equal(claudeCodeStreamFor(ruTranslate), ruInstance, "the RU instance is not cached — the live-process owner would churn across requests");

	// The server closure is memoized per locale, so the identity-keyed cache
	// stays bounded in production: serverTranslateFor("ru") returns the SAME
	// Translate on every request, and the production chain
	// (serverTranslateFor → piEngineForSpec → claudeCodeStreamFor) is
	// identity-stable end to end.
	const dataDir = fs.mkdtempSync(join(os.tmpdir(), "lh-inc10b-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	process.env.LH_DATA_DIR = dataDir;
	const { serverTranslateFor } = await import("../src/server/i18n.ts");
	const ruSeam = serverTranslateFor("ru");
	assert.equal(serverTranslateFor("ru"), ruSeam, "serverTranslateFor does not memoize — the instance cache would churn");
	assert.notEqual(serverTranslateFor("en"), ruSeam, "serverTranslateFor memoizes per the wrong key");
	assert.equal(claudeCodeStreamFor(serverTranslateFor("ru")), claudeCodeStreamFor(ruSeam), "the production chain is not identity-stable");
	// The memoized closure still resolves the RU catalog (same lookup).
	assert.equal(ruSeam("claudeCodeRuntime.cliNotFound"), translateIn(ru, "claudeCodeRuntime.cliNotFound"));
});
/** Side-thread chrome i18n drift guards (i18n wave, side-thread increment).
 *  THE guarantees:
 *   1. the EN catalog values of sideThread.* stay byte-identical to the
 *      original hardcoded strings in components/side-thread.tsx,
 *      components/use-side-thread.ts, and components/right-panel.tsx — the
 *      catalog is a verbatim mirror, not a rephrase, so the English UI renders
 *      exactly the strings it rendered before the i18n wave;
 *   2. the sideThread block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. the reused composerActions.pickNodes key (plugin-knowledge-picker.tsx)
 *      still resolves in BOTH locales (no accidental removal);
 *   4. the three placeholder strings survive the catalog round-trip
 *      byte-for-byte — the U+2026 HORIZONTAL ELLIPSIS is preserved;
 *   5. translateEn()'s no-provider default (the SSR / no-provider test path)
 *      stays byte-identical to the mirror — side-thread.test.tsx,
 *      dictation-continuations.test.tsx, native-panel-restoration.test.tsx,
 *      and plugin-session-surfaces.test.tsx render without a provider, so the
 *      EN default path must not drift;
 *   6. every sideThread.* key is actually rendered (no dead mirror entries)
 *      and every rendered key exists in both catalogs — extracted from the
 *      source, not a hardcoded list, so a new t() call without a catalog key
 *      fails here.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { translateEn } from "../components/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

// These are the EXACT strings that were hardcoded in the source files before
// the i18n wave. The \u2026 escapes are byte-exact U+2026 HORIZONTAL ELLIPSIS.
const SIDE_THREAD_EN: Record<string, string> = {
	askActionName: "Ask",
	askActionAria: "Ask a side question about this selection",
	shortenSelection: "Shorten selection",
	placeholderPassage: "Ask about this passage\u2026",
	placeholderFollowUp: "Ask a follow-up\u2026",
	placeholderSide: "Ask a side question\u2026",
	showQuotedAria: "Show the quoted tutor text",
	showInLesson: "Show in the lesson",
	micLevelAria: "Microphone input level",
	question: "Side question",
	dockConversation: "Dock side conversation",
	floatConversation: "Float side conversation",
	pinToSide: "Pin to side",
	unpinToFloat: "Unpin to float",
	unpinLabel: "Unpin {title}",
	unpin: "Unpin",
	closeConversation: "Close side conversation",
	close: "Close",
	stopped: "Stopped",
	answering: "Answering",
	retryAnswer: "Retry answer",
	goToCurrentStep: "Go to current step",
	stopDictation: "Stop side dictation",
	startDictation: "Start side dictation",
	dictateQuestion: "Dictate side question",
	stopAnswer: "Stop side answer",
	sendQuestion: "Send side question",
	conversationsNotReadable: "The side conversations could not be read.",
	invalidConversationList: "Invalid side conversation list.",
	conversationUnreachable: "The side conversation could not be reached.",
	answerNoStream: "The side answer had no response stream.",
	conversationSegmentMismatch: "The side conversation no longer matches this teaching segment.",
	answerFailed: "The side answer failed.",
	answerDisconnected: "The side answer disconnected. Reopen the conversation to reconnect.",
};

test("the sideThread block exists in both catalogs with strict key parity", () => {
	assert.ok(en.sideThread, "en.json must have a sideThread block");
	assert.ok(ru.sideThread, "ru.json must have a sideThread block");
	const enKeys = Object.keys(en.sideThread).sort();
	const ruKeys = Object.keys(ru.sideThread).sort();
	assert.deepEqual(ruKeys, enKeys, "sideThread key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(SIDE_THREAD_EN).sort(), enKeys, "the EN mirror and the catalog block diverge");
});

test("the EN sideThread values are byte-identical to the original hardcoded strings", () => {
	for (const [key, value] of Object.entries(SIDE_THREAD_EN)) {
		assert.equal(translateIn(en, `sideThread.${key}`), value, `sideThread.${key} EN value must be byte-identical`);
	}
});

test("the three placeholder strings keep their U+2026 ellipsis byte-for-byte", () => {
	for (const key of ["placeholderPassage", "placeholderFollowUp", "placeholderSide"]) {
		const value = translateIn(en, `sideThread.${key}`);
		assert.ok(value.includes("\u2026"), `sideThread.${key} lost its U+2026 ellipsis`);
		assert.equal(value, SIDE_THREAD_EN[key], `sideThread.${key} drifted`);
	}
});

test("the reused composerActions.pickNodes key still resolves in both locales", () => {
	// plugin-knowledge-picker.tsx reuses this existing key at two aria-label
	// sites; it must not have been removed.
	assert.equal(en.composerActions.pickNodes, "Pick nodes");
	assert.equal(ru.composerActions.pickNodes, "Выбрать узлы");
});

test("translateEn()'s no-provider default stays byte-identical to the mirror", () => {
	for (const [key, value] of Object.entries(SIDE_THREAD_EN)) {
		assert.equal(translateEn(`sideThread.${key}`), value, `sideThread.${key}: translateEn default drifted`);
	}
	// The reused picker key resolves through the same default path.
	assert.equal(translateEn("composerActions.pickNodes"), "Pick nodes");
});

test("every sideThread.* key is rendered and every rendered key exists in both catalogs", () => {
	// Extract every t("...") / translate("...") catalog key from the four
	// source files this increment touched. The regexes must be non-vacuous.
	const sources = [
		"components/side-thread.tsx",
		"components/use-side-thread.ts",
		"components/right-panel.tsx",
		// Upstream moved the tab-close title to right-panel-tabs (the
		// HostCloseButton closeLabel refactor dropped side-thread.tsx's
		// title= sideThread.close site); the key still renders here.
		"components/right-panel-tabs.tsx",
		"components/plugin-knowledge-picker.tsx",
	];
	const keyRe = /(?:\bt|translate)\("([A-Za-z0-9_.]+)"/g;
	const rendered = new Set<string>();
	for (const file of sources) {
		const src = fs.readFileSync(file, "utf8");
		for (const m of src.matchAll(keyRe)) rendered.add(m[1]!);
	}
	// Non-vacuity: the extraction must actually find the side-thread keys and
	// the reused picker key (a stale regex would silently pass).
	assert.ok([...rendered].some((k) => k.startsWith("sideThread.")), "the extraction found no sideThread.* keys — the regex is stale");
	assert.ok(rendered.has("composerActions.pickNodes"), "the extraction missed composerActions.pickNodes — the regex is stale");
	// Every rendered key resolves in BOTH catalogs (loud miss = raw key).
	for (const key of rendered) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
	// No dead mirror entries: every sideThread.* catalog key is rendered.
	for (const key of Object.keys(en.sideThread)) {
		assert.ok(rendered.has(`sideThread.${key}`), `sideThread.${key} is in the catalog but never rendered — the block is stale`);
	}
});
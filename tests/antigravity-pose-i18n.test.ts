/** Antigravity pose/side settlement i18n drift guards (i18n wave, pose
 *  increment). THE guarantees:
 *   1. the four EN mirror constants stay byte-identical to messages/en.json at
 *      the matching antigravityPose.* key (and to the pre-i18n source strings);
 *   2. every antigravityPose.* EN catalog value stays byte-identical to the
 *      pre-i18n source string — including the truncated sideSettlement first
 *      sentence and the sideThreadReplacement render string;
 *   3. all seven keys exist in BOTH catalogs (key parity);
 *   4. identity recognition: isAntigravitySideContinuationUnavailable() still
 *      recognizes the two legacy EN texts verbatim and the locale-independent
 *      id prefix, and rejects unrelated text and undefined;
 *   5. write-time translation: serverTranslate() resolves the RU entries while
 *      the EN entries stay byte-identical, and markUnsynchronizedNativePose()
 *      actually writes the RU error text under a ru locale (its default stays
 *      EN, so the pure-call host-settlement pins stay green);
 *   6. the side-thread render site's t("antigravityPose.sideThreadReplacement")
 *      key exists in both catalogs. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { translateIn } from "../src/core/i18n.ts";
import { serverTranslate } from "../src/server/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import {
	ANTIGRAVITY_POSE_ERROR_ID_PREFIX, ANTIGRAVITY_POSE_UNSYNCHRONIZED, ANTIGRAVITY_POSE_METADATA_UNAVAILABLE,
	ANTIGRAVITY_SIDE_UNSYNCHRONIZED, ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, antigravityPoseErrorId, isAntigravitySideContinuationUnavailable,
} from "../src/core/contracts/antigravity.ts";
import { markUnsynchronizedNativePose } from "../src/server/antigravity-pose.ts";
import { PRACTICE_PROBLEM_TOOL, type LhMessage } from "../src/core/native-messages.ts";
import type { StoredChatRecord } from "../src/core/antigravity-resume.ts";
import type { ChatStore } from "../src/core/ports.ts";

// The pre-i18n EN source strings, verbatim (the byte-identity anchors). The
// first four equal the exported EN mirror constants; the last three were
// inline literals in the pre-i18n server/component code.
const EN_ANCHORS: Record<string, string> = {
	"antigravityPose.poseUnsynchronized": "This Antigravity question or problem is saved, but its native continuation is not synchronized. It cannot be answered in this session.",
	"antigravityPose.poseMetadataUnavailable": "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved question or problem can be resumed.",
	"antigravityPose.continuationUnsynchronized": "Antigravity finished, but its native continuation is not synchronized. It cannot be safely resumed.",
	"antigravityPose.sideSettlement": "This Antigravity side answer is saved, but its native continuation is not synchronized.",
	"antigravityPose.sideUnsynchronized": "This Antigravity side answer is saved, but its native continuation is not synchronized. This thread cannot be continued with Antigravity.",
	"antigravityPose.sideMetadataUnavailable": "Antigravity model metadata is not available yet. Refresh the model catalog and reload this side conversation to check whether it can be resumed.",
	"antigravityPose.sideThreadReplacement": "This answer could not be linked to a reusable Antigravity session.",
};

const KEYS = Object.keys(EN_ANCHORS);

/** Narrow the LhMessage union to an assistant terminal error's text. */
const errorMessageOf = (message: LhMessage | undefined): string | undefined =>
	message?.role === "assistant" ? message.errorMessage : undefined;

test("the EN mirror constants stay byte-identical to messages/en.json", () => {
	assert.equal(ANTIGRAVITY_POSE_UNSYNCHRONIZED, translateIn(en, "antigravityPose.poseUnsynchronized"));
	assert.equal(ANTIGRAVITY_POSE_METADATA_UNAVAILABLE, translateIn(en, "antigravityPose.poseMetadataUnavailable"));
	assert.equal(ANTIGRAVITY_SIDE_UNSYNCHRONIZED, translateIn(en, "antigravityPose.sideUnsynchronized"));
	assert.equal(ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, translateIn(en, "antigravityPose.sideMetadataUnavailable"));
});

test("every EN catalog value stays byte-identical to the pre-i18n source string", () => {
	for (const [key, anchor] of Object.entries(EN_ANCHORS)) {
		assert.equal(translateIn(en, key), anchor, `${key} drifted`);
	}
});

test("all seven keys exist in both catalogs (key parity)", () => {
	for (const key of KEYS) {
		assert.equal(typeof translateIn(en, key), "string", `${key} missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} missing from ru.json`);
	}
});

test("identity recognition: legacy EN texts and the id prefix, and nothing else", () => {
	assert.equal(isAntigravitySideContinuationUnavailable(ANTIGRAVITY_SIDE_UNSYNCHRONIZED), true);
	assert.equal(isAntigravitySideContinuationUnavailable(ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE), true);
	assert.equal(isAntigravitySideContinuationUnavailable(antigravityPoseErrorId("pose-1")), true);
	assert.equal(isAntigravitySideContinuationUnavailable(`${ANTIGRAVITY_POSE_ERROR_ID_PREFIX}pose-1`), true);
	assert.equal(isAntigravitySideContinuationUnavailable("Request failed"), false);
	assert.equal(isAntigravitySideContinuationUnavailable(undefined), false);
	assert.equal(isAntigravitySideContinuationUnavailable(""), false);
	// The prefix itself is the stable, locale-independent anchor.
	assert.equal(ANTIGRAVITY_POSE_ERROR_ID_PREFIX, "agy-unsynchronized-");
});

test("write-time translation: serverTranslate resolves RU, EN stays byte-identical", () => {
	for (const [key, anchor] of Object.entries(EN_ANCHORS)) {
		assert.equal(serverTranslate("en", key), anchor, `${key} EN write-time text drifted`);
		const ruText = serverTranslate("ru", key);
		assert.equal(typeof ruText, "string", `${key} RU write-time text missing`);
		assert.notEqual(ruText, anchor, `${key} RU did not resolve`);
	}
});

test("markUnsynchronizedNativePose writes the RU error text under a ru locale", () => {
	const problem = {
		...fauxAssistantMessage([fauxToolCall(PRACTICE_PROBLEM_TOOL, { statement: "Pose fixture statement", mode: "composition", modelSolution: "Pose fixture solution" }, { id: "pose-call" })], { stopReason: "toolUse" }),
		id: "problem-pose", provider: "antigravity", model: "fixture-model",
	} as unknown as LhMessage;
	const ack = { id: "pose-ack", role: "toolResult", toolCallId: "pose-call", toolName: PRACTICE_PROBLEM_TOOL, content: [], details: null, isError: false, timestamp: 0 } as unknown as LhMessage;
	const record = { id: "chat", title: "Pose fixture", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", messages: [problem, ack] } as unknown as StoredChatRecord;
	let captured: LhMessage[] | undefined;
	const store = {
		getChat: (id: string) => (id === "chat" ? record : null),
		saveMessages: (_id: string, messages: LhMessage[]) => { captured = messages; },
	} as unknown as ChatStore;

	// Default locale (EN) — the pure-call path the host-settlement pins rely on.
	captured = undefined;
	const enResult = markUnsynchronizedNativePose(store, "chat", [problem]);
	assert.equal(enResult.marked, true, "the fixture pose must be recognized");
	const enTerminal = captured!.find(message => message.id === antigravityPoseErrorId("problem-pose"));
	assert.equal(errorMessageOf(enTerminal), translateIn(en, "antigravityPose.poseUnsynchronized"));

	// RU locale — the write-time translation must land the RU text.
	captured = undefined;
	const ruResult = markUnsynchronizedNativePose(store, "chat", [problem], "ru");
	assert.equal(ruResult.marked, true);
	const ruTerminal = captured!.find(message => message.id === antigravityPoseErrorId("problem-pose"));
	assert.equal(errorMessageOf(ruTerminal), serverTranslate("ru", "antigravityPose.poseUnsynchronized"));
	assert.notEqual(errorMessageOf(ruTerminal), errorMessageOf(enTerminal));
	// Identity rides the id prefix, never the visible text.
	assert.ok(ruTerminal!.id.startsWith(ANTIGRAVITY_POSE_ERROR_ID_PREFIX));
});

test("the side-thread render site's replacement key exists in both catalogs", () => {
	const src = fs.readFileSync("components/side-thread.tsx", "utf8");
	const rendered = [...src.matchAll(/\bt\("(antigravityPose\.[A-Za-z0-9.]+)"\)/g)].map((m) => m[1]!);
	assert(rendered.includes("antigravityPose.sideThreadReplacement"), "side-thread.tsx no longer renders the replacement key — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
	}
});
import assert from "node:assert/strict";
import { test } from "node:test";
import { createButtonLabel, currentSentence, makingSteps, reviewLength, segmentTags } from "../components/videos/video-view-model.ts";
import type { VideoRecord } from "../src/core/videos.ts";

test("narration splits into words and cue tags", () => {
	assert.deepEqual(segmentTags("So {SLOPE}that feeling has a name: {ARROW} the gradient."), [
		{ kind: "text", value: "So " }, { kind: "cue", value: "SLOPE" }, { kind: "text", value: "that feeling has a name: " }, { kind: "cue", value: "ARROW" }, { kind: "text", value: " the gradient." },
	]);
	assert.deepEqual(segmentTags("plain"), [{ kind: "text", value: "plain" }]);
});

test("the transcript follows playback", () => {
	const t = [{ text: "A.", start: 0, end: 2 }, { text: "B.", start: 2.35, end: 5 }, { text: "C.", start: 60.5, end: 63 }];
	assert.equal(currentSentence(t, 0), 0);
	assert.equal(currentSentence(t, 2.2), 0, "the gap belongs to the sentence before");
	assert.equal(currentSentence(t, 3), 1);
	assert.equal(currentSentence(t, 61), 2);
	assert.equal(currentSentence([], 5), -1);
});

test("the create button says what will happen", () => {
	assert.equal(createButtonLabel(true, "full"), "Write the script");
	assert.equal(createButtonLabel(false, "full"), "Make video");
	assert.equal(createButtonLabel(false, "short"), "Make short");
	assert.equal(createButtonLabel(true, "short"), "Write the script");
});

test("the review counter compares words with the target", () => {
	assert.deepEqual(reviewLength(1940, 1800, "am_puck"), { words: 1940, seconds: 776, state: "ok" });
	assert.equal(reviewLength(2200, 1800, "am_puck").state, "over");
	assert.equal(reviewLength(1500, 1800, "am_puck").state, "under");
});

const rec = (over: Partial<VideoRecord>): VideoRecord => ({
	version: 1, id: "vid_1", title: "t", kind: "full", createdAt: "2026-11-29T00:00:00Z", updatedAt: "", status: "making", step: "render", steps: {}, usage: {},
	settings: { kind: "full", sources: [], minutes: 5, voice: "am_puck", review: true, concept: "" }, ...over,
});

test("the making list marks finished, running and waiting steps", () => {
	const r = rec({
		step: "render", progress: "Rendering scene 4 of 6",
		steps: {
			script: { startedAt: "2026-11-29T00:00:00Z", endedAt: "2026-11-29T00:02:00Z" },
			review: { startedAt: "2026-11-29T00:02:00Z", endedAt: "2026-11-29T00:10:00Z" },
			narration: { startedAt: "2026-11-29T00:10:00Z", endedAt: "2026-11-29T00:12:24Z" },
			code: { startedAt: "2026-11-29T00:12:24Z", endedAt: "2026-11-29T00:15:12Z" },
			layout: { startedAt: "2026-11-29T00:13:00Z", endedAt: "2026-11-29T00:15:12Z" },
			render: { startedAt: "2026-11-29T00:15:12Z" },
		},
	});
	const steps = makingSteps(r);
	assert.deepEqual(steps.map((s) => [s.label, s.state]), [
		["Script", "done"], ["Narration", "done"], ["Animation code", "done"], ["Layout check", "done"],
		["Rendering", "now"], ["Joining audio and video", "todo"], ["Captions", "todo"],
	]);
	assert.equal(steps[0]!.note, "approved");
	assert.equal(steps[1]!.note, "2:24");
	assert.equal(steps[4]!.note, "Rendering scene 4 of 6");
	const auto = makingSteps(rec({ settings: { ...r.settings, review: false }, step: "narration", steps: { script: { startedAt: "x", endedAt: "y" } } }));
	assert.notEqual(auto[0]!.note, "approved");
	const failed = makingSteps(rec({ status: "failed", step: "layout", error: { message: "overlaps", step: "layout" }, steps: {} }));
	assert.equal(failed.find((s) => s.label === "Layout check")!.state, "failed");
});

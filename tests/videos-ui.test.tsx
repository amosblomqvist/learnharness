import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createButtonLabel, currentSentence, makingSteps, reviewLength, segmentTags } from "../components/videos/video-view-model.ts";
import { ScriptReview } from "../components/videos/script-review.tsx";
import { LengthSplit } from "../components/videos/create-form.tsx";
import type { VideoRecord, VideoScript } from "../src/core/videos.ts";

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
	assert.deepEqual(reviewLength(1940, 1896, "am_puck"), { words: 1940, seconds: 737, state: "ok" });
	assert.equal(reviewLength(2200, 1896, "am_puck").state, "over");
	assert.equal(reviewLength(1500, 1896, "am_puck").state, "under");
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

const reviewHtml = (script: VideoScript) => renderToStaticMarkup(createElement(ScriptReview, { video: rec({ status: "review", step: "review", script }), onChange: () => {} }));
const plain = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
/** The outline's group names, in order. */
const groups = (html: string) => [...html.matchAll(/data-testid="outline-group"[^>]*><div[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]);

test("the review outline groups scenes by part, in the order they play, skipping empty groups", () => {
	const scene = (n: number, part: VideoScript["scenes"][number]["part"]) => ({ name: `Scene${n}_S`, title: `Scene ${n}`, part, visual: "v", segments: [{ key: `s${n}_seg1`, text: "Hi {A} there.", beats: [{ cue: "A", show: "a" }] }] });
	const html = reviewHtml({ title: "t", slug: "t", check: "", claims: [], legend: [{ name: "x", color: "BLUE", meaning: "m" }], scenes: [scene(1, "question"), scene(2, "build"), scene(3, "build"), scene(4, "example"), scene(5, "wrap")] });
	assert.deepEqual(groups(html), ["Question", "Build", "Worked example", "Wrap"]);
	const noWrap = reviewHtml({ title: "t", slug: "t", check: "", claims: [], scenes: [scene(1, "question"), scene(2, "build"), scene(3, "example")] });
	assert.deepEqual(groups(noWrap), ["Question", "Build", "Worked example"]);
});

test("the review shows each beat with its cue tag, the scene's visual, and the legend once", () => {
	const html = reviewHtml({
		title: "t", slug: "t", check: "", claims: [],
		legend: [{ name: "x", color: "BLUE", meaning: "the guess" }, { name: "the slope", color: "ORANGE", meaning: "how steep" }],
		scenes: [
			{ name: "Scene1_Ask", title: "Which way?", part: "question", visual: "a ball on a hill", segments: [
				{ key: "s1_seg1", text: "Which way? {PAUSE} It rolls {ROLL} down.", beats: [{ cue: "PAUSE", show: "hold: the ball waits" }, { cue: "ROLL", show: "the ball rolls left" }] },
			] },
			{ name: "Scene2_Build", title: "Build", part: "build", visual: "the slope", segments: [{ key: "s2_seg1", text: "So {A} this.", beats: [{ cue: "A", show: "a" }] }] },
		],
	});
	const text = plain(html);
	assert.match(text, /Visual: a ball on a hill/);
	assert.doesNotMatch(text, /Visual: the slope/, "only the open scene");
	const beats = /<ul aria-label="Beats in s1_seg1"[^>]*>(.*?)<\/ul>/.exec(html)![1]!;
	assert.deepEqual([...beats.matchAll(/<li>(.*?)<\/li>/g)].map((m) => plain(m[1]!)), ["PAUSE hold: the ball waits", "ROLL the ball rolls left"]);
	assert.match(beats, /<span class="[^"]*font-mono[^"]*">ROLL<\/span>/, "the cue in the narration's cue-tag style");
	assert.equal(text.match(/Colour legend/g)?.length, 1);
	assert.match(text, /x — blue \(the guess\)/);
	assert.match(text, /the slope — orange \(how steep\)/);
	assert.doesNotMatch(text, /On screen:/);
});

test("an older script still reviews: its concepts and worked example groups, its on-screen notes, no visual or legend", () => {
	const html = reviewHtml({
		title: "t", slug: "t", check: "x1 = 1.8", claims: [],
		scenes: [
			{ name: "Scene1_A", title: "Why", part: "concepts", segments: [{ key: "s1_seg1", text: "Here's {EQ} the idea.", onScreen: "the curve" }] },
			{ name: "Scene2_B", title: "Example", part: "example", segments: [{ key: "s2_seg1", text: "c", onScreen: "" }] },
		],
	});
	assert.deepEqual(groups(html), ["Concepts", "Worked example"]);
	const text = plain(html);
	assert.match(text, /On screen: the curve/);
	assert.doesNotMatch(text, /Visual:|Colour legend|Python check/);
	assert.doesNotMatch(html, /Beats in/);
	const exampleFirst = reviewHtml({ title: "t", slug: "t", check: "x1 = 1.8", claims: [], scenes: [{ name: "Scene1_B", title: "Example", part: "example", segments: [{ key: "s1_seg1", text: "c" }] }] });
	assert.match(plain(exampleFirst), /Python check:\s*x1 = 1\.8/, "the check shows on the first worked example scene");
});

test("the create form shows the split in minutes and seconds", () => {
	assert.equal(plain(renderToStaticMarkup(createElement(LengthSplit, { minutes: 5, words: 790 }))), "~5 min: 0:30 question → 3:00 build → 1:15 worked example → 0:15 wrap. About 790 words.");
	assert.equal(plain(renderToStaticMarkup(createElement(LengthSplit, { minutes: 12, words: 1896 }))), "~12 min: 1:15 question → 7:15 build → 3:00 worked example → 0:30 wrap. About 1,896 words.");
});

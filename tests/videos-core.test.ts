import assert from "node:assert/strict";
import { test } from "node:test";
import {
	allocation, chaptersFrom, estimateSeconds, inParallel, parseVideoSettings, renderSlots, scriptWords, segmentWords, shortRewriteTarget, slugify, transcriptFrom, ttsScenes, validateScript, wordTarget,
	type VideoScript, type VideoSettings,
} from "../src/core/videos.ts";

const words = (n: number, cue = "") => `${cue ? `{${cue}} ` : ""}${Array.from({ length: n }, (_, i) => `w${i}`).join(" ")}.`;
const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
	kind: "full", sources: [{ kind: "claims", label: "SGD", claimIds: ["c1"] }], minutes: 5, voice: "am_puck", review: true, concept: "", ...over,
});
// 5 min × 150 = 750 words: 2 scenes × 4 segments × ~99 words (within 15 %).
const script = (segWords = 99, segsPerScene = 4, scenes = 2): VideoScript => ({
	title: "Gradient descent", slug: "gd", check: "x1 = 1.8", claims: ["c1"],
	scenes: Array.from({ length: scenes }, (_, s) => ({
		name: `Scene${s + 1}_Part`, title: `Part ${s + 1}`, part: s === 0 ? "concepts" : "example",
		segments: Array.from({ length: segsPerScene }, (_, g) => ({ key: `s${s + 1}_seg${g + 1}`, text: words(segWords, `CUE${g}`), onScreen: "a curve" })),
	})),
});

test("the time split and the word target follow the skill", () => {
	assert.deepEqual(allocation(12), { motivation: 2, concepts: 5, example: 4, wrap: 1 });
	assert.deepEqual(allocation(5), { motivation: 1, concepts: 1, example: 2, wrap: 1 });
	assert.equal(wordTarget({ kind: "full", minutes: 12, voice: "am_puck" }), 1800);
	assert.equal(wordTarget({ kind: "full", minutes: 12, voice: "af_heart" }), 1800);
	assert.equal(wordTarget({ kind: "short", minutes: 1, voice: "am_puck" }), 142);
	assert.equal(estimateSeconds(150, "am_puck"), 60);
});

test("cue markers don't count as words", () => {
	assert.equal(segmentWords("Here's {EQ} the idea."), 3);
	assert.equal(scriptWords(script(99, 4, 2)), 8 * 99);
});

test("script validation names the first problem", () => {
	const s = settings();
	const known = new Set(["c1"]);
	assert.equal(validateScript(script(), s, known), null);
	const short40 = script();
	short40.scenes[0]!.segments[1]!.text = words(40);
	assert.match(validateScript(short40, s, known)!, /s1_seg2.*40 words.*60–100/);
	assert.match(validateScript(script(99, 2, 4), s, known)!, /Scene1_Part.*2 segments.*3–5/);
	const dupCue = script();
	dupCue.scenes[0]!.segments[0]!.text = `{EQ} one {EQ} ${words(70)}`;
	assert.match(validateScript(dupCue, s, known)!, /s1_seg1.*EQ.*twice/);
	const lower = script();
	lower.scenes[0]!.segments[0]!.text = `{eq} ${words(80)}`;
	assert.match(validateScript(lower, s, known)!, /s1_seg1.*\{eq\}/);
	const claim = script();
	claim.claims = ["nope"];
	assert.match(validateScript(claim, s, known)!, /unknown claim id nope/);
	assert.match(validateScript(script(75, 4, 2), s, known)!, /600 words.*750/, "20 % under the target");
	const edited = script();
	edited.scenes[0]!.segments[1] = { ...edited.scenes[0]!.segments[1]!, text: words(30), edited: true };
	assert.equal(validateScript(edited, s, known), null, "the owner's edits are exempt from segment limits");
});

test("shorts: 20–50 word segments, at most 147 words", () => {
	const s = settings({ kind: "short", minutes: 1 });
	const ok = script(36, 4, 1);
	assert.equal(validateScript(ok, s, new Set(["c1"])), null);
	assert.match(validateScript(script(45, 4, 1), s, new Set(["c1"]))!, /180 words.*147/);
	assert.match(validateScript(script(15, 4, 1), s, new Set(["c1"]))!, /15 words.*20–50/);
});

test("TTS input keeps scene and segment order", () => {
	const out = ttsScenes(script(99, 3, 2));
	assert.deepEqual(Object.keys(out), ["Scene1_Part", "Scene2_Part"]);
	assert.deepEqual(Object.keys(out.Scene1_Part!.segments), ["s1_seg1", "s1_seg2", "s1_seg3"]);
});

test("chapters and the transcript come from durations.json", () => {
	const sc: VideoScript = {
		title: "t", slug: "t", check: "", claims: [],
		scenes: [
			{ name: "Scene1_A", title: "Why", part: "concepts", segments: [{ key: "s1_seg1", text: "a", onScreen: "" }, { key: "s1_seg2", text: "b", onScreen: "" }] },
			{ name: "Scene2_B", title: "Example", part: "example", segments: [{ key: "s2_seg1", text: "c", onScreen: "" }] },
		],
	};
	const durations = {
		Scene1_A: { scene_duration: 100.5, segments: {
			s1_seg1: { duration: 60, sentences: [{ text: "First.", start: 0, end: 2 }, { text: "Second.", start: 2.35, end: 5 }] },
			s1_seg2: { duration: 40, sentences: [{ text: "Third.", start: 0, end: 3 }] },
		} },
		Scene2_B: { scene_duration: 80, segments: { s2_seg1: { duration: 80, sentences: [{ text: "Fourth.", start: 1, end: 4 }] } } },
		segments: {}, meta: { segment_gap: 0.5 },
	};
	assert.deepEqual(chaptersFrom(durations, sc), [{ title: "Why", start: 0 }, { title: "Example", start: 100.5 }]);
	const t = transcriptFrom(durations, sc);
	assert.deepEqual(t.map((x) => [x.text, x.start]), [["First.", 0], ["Second.", 2.35], ["Third.", 60.5], ["Fourth.", 101.5]]);
	assert.deepEqual(chaptersFrom({}, sc), [], "no audio yet, no chapters");
});

test("settings parsing", () => {
	assert.equal(parseVideoSettings({ kind: "full", sources: [] }).ok, false);
	const full = parseVideoSettings({ kind: "full", sources: [{ kind: "lesson", label: "GD", chatId: "chat_1" }], minutes: 13, voice: "nope", resolution: "4k", captions: "soft" });
	assert.ok(full.ok);
	assert.equal(full.settings.minutes, 12, "clamped to the nearest preset");
	assert.equal(full.settings.voice, "am_puck");
	assert.equal("resolution" in full.settings, false, "1080p 30 fps always; no setting");
	assert.equal("captions" in full.settings, false, "captions always on; no setting");
	assert.equal(full.settings.review, true, "review is on unless turned off");
	const short = parseVideoSettings({ kind: "short", sources: [{ kind: "claims", label: "x", claimIds: ["a"] }], minutes: 30, captions: "soft", review: false });
	assert.ok(short.ok);
	assert.equal(short.settings.minutes, 1);
	assert.equal(short.settings.review, false);
});

test("clone voices: parsing keeps clone:<id> (a valid id only); 150 words a minute", () => {
	const src = [{ kind: "lesson", label: "GD", chatId: "chat_1" }];
	const ok = parseVideoSettings({ kind: "full", sources: src, minutes: 5, voice: "clone:noah-a1b2c3" });
	assert.ok(ok.ok);
	assert.equal(ok.settings.voice, "clone:noah-a1b2c3");
	const bad = parseVideoSettings({ kind: "full", sources: src, minutes: 5, voice: "clone:../x" });
	assert.ok(bad.ok);
	assert.equal(bad.settings.voice, "am_puck");
	assert.equal(wordTarget({ kind: "full", minutes: 5, voice: "clone:noah-a1b2c3" }), 750);
	assert.equal(estimateSeconds(150, "clone:noah-a1b2c3"), 60);
});

test("slugs", () => {
	assert.equal(slugify("Gradient descent, explained!"), "gradient_descent_explain");
	assert.equal(slugify("!!!"), "video");
});

test("scenes render several at once: about one per two cores, at most five, and 2 GB of memory each", () => {
	const GB = 1024 ** 3;
	assert.equal(renderSlots(11, 18 * GB), 5, "an M3 Pro");
	assert.equal(renderSlots(16, 64 * GB), 5);
	assert.equal(renderSlots(16, 5 * GB), 2, "memory limits it");
	assert.equal(renderSlots(2, 8 * GB), 1);
	assert.equal(renderSlots(1, 1 * GB), 1, "never zero");
});

test("inParallel runs at most `limit` at once and visits everything", async () => {
	let running = 0;
	let peak = 0;
	const seen: number[] = [];
	await inParallel([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
		running++;
		peak = Math.max(peak, running);
		await new Promise((r) => setTimeout(r, 5 * (8 - n)));
		seen.push(n);
		running--;
	});
	assert.equal(peak, 3);
	assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5, 6, 7]);
});

test("inParallel lets the others finish before it rethrows the first error", async () => {
	const done: number[] = [];
	await assert.rejects(inParallel([1, 2, 3], 3, async (n) => {
		if (n === 1) throw new Error("boom");
		await new Promise((r) => setTimeout(r, 10));
		done.push(n);
	}), /boom/);
	assert.deepEqual(done.sort(), [2, 3]);
});

test("a short's rewrite target fits the voice's measured pace into a minute", () => {
	assert.equal(shortRewriteTarget(139), 132);
	assert.equal(shortRewriteTarget(170), 142);
});

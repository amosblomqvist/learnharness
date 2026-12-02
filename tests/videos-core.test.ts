import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BEAT_GAP_WORDS, LEGEND_COLORS, allocation, allocationText, chaptersFrom, estimateSeconds, inParallel, parseVideoSettings, renderSlots, scriptWords, segmentCues, segmentWords, shortRewriteTarget, slugify,
	transcriptFrom, ttsScenes, validateScript, wordTarget,
	type ScenePart, type VideoScene, type VideoScript, type VideoSegment, type VideoSettings,
} from "../src/core/videos.ts";

const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
	kind: "full", sources: [{ kind: "claims", label: "SGD", claimIds: ["c1"] }], minutes: 5, voice: "am_puck", review: true, concept: "", ...over,
});
/** A segment of `n` words with a cue (and its beat) before every `per` words. */
const seg = (key: string, n: number, per = 25): VideoSegment => {
	const cues: string[] = [];
	const chunks: string[] = [];
	for (let i = 0; i < n; i += per) {
		const cue = `C${i / per}`;
		cues.push(cue);
		chunks.push(`{${cue}} ${Array.from({ length: Math.min(per, n - i) }, (_, j) => `w${i + j}`).join(" ")}`);
	}
	return { key, text: `${chunks.join(" ")}.`, beats: cues.map((cue) => ({ cue, show: `show ${cue}` })) };
};
/** The wrap's recall question: its first segment ends "…? {PAUSE}" (same word count). */
const recall = (sg: VideoSegment): VideoSegment => ({
	...sg, text: sg.text.replace(/\.$/, "? {PAUSE}"), beats: [...(sg.beats ?? []), { cue: "PAUSE", show: "hold: the question stays up" }],
});
/** A script with one scene per part, each with that many segments of `per` words; a wrap asks its recall question. */
const script = (parts: [ScenePart, number][] = [["question", 1], ["build", 3], ["example", 3], ["wrap", 1]], per = 99, every = 25): VideoScript => ({
	title: "Gradient descent", slug: "gd", check: "x1 = 1.8", claims: ["c1"],
	legend: [{ name: "x", color: "BLUE", meaning: "the guess" }, { name: "the slope", color: "ORANGE", meaning: "how steep it is" }],
	scenes: parts.map(([part, n], s) => ({
		name: `Scene${s + 1}_Part`, title: `Part ${s + 1}`, part, visual: "a curve with a ball on it",
		segments: Array.from({ length: n }, (_, g) => (part === "wrap" && g === 0 ? recall : (x: VideoSegment) => x)(seg(`s${s + 1}_seg${g + 1}`, per, every))),
	})),
});
const known = new Set(["c1"]);
const check = (sc: VideoScript, over: Partial<VideoSettings> = {}) => validateScript(sc, settings(over), known);
/** The script with its scene `s`, segment `g` changed. */
const withSegment = (sc: VideoScript, s: number, g: number, change: Partial<VideoSegment>) => {
	sc.scenes[s]!.segments[g] = { ...sc.scenes[s]!.segments[g]!, ...change };
	return sc;
};

test("the time split: ~10 % question, ~25 % worked example, ~5 % wrap, the build the rest, in 15 s steps", () => {
	assert.deepEqual(allocation(5), { question: 30, build: 180, example: 75, wrap: 15 });
	assert.deepEqual(allocation(8), { question: 45, build: 285, example: 120, wrap: 30 });
	assert.deepEqual(allocation(12), { question: 75, build: 435, example: 180, wrap: 30 });
	assert.deepEqual(allocation(30), { question: 180, build: 1080, example: 450, wrap: 90 });
	for (const m of [5, 8, 12, 15, 20, 25, 30]) {
		const a = allocation(m);
		assert.equal(a.question + a.build + a.example + a.wrap, m * 60, `${m} min adds up`);
		assert.ok(a.question >= 15 && a.wrap >= 15);
	}
	assert.deepEqual(allocation(1), { question: 15, build: 15, example: 15, wrap: 15 }, "never under 15 s for the question and the wrap");
	assert.equal(allocationText(5), "0:30 question → 3:00 build → 1:15 worked example → 0:15 wrap");
	assert.equal(allocationText(12), "1:15 question → 7:15 build → 3:00 worked example → 0:30 wrap");
});

test("the word target: 150 words a minute for every voice", () => {
	assert.equal(wordTarget({ kind: "full", minutes: 12, voice: "am_puck" }), 1800);
	assert.equal(wordTarget({ kind: "full", minutes: 12, voice: "af_heart" }), 1800);
	assert.equal(wordTarget({ kind: "short", minutes: 1, voice: "af_heart" }), 125, "one idea told clearly, with room for its pause");
	assert.equal(estimateSeconds(150, "am_puck"), 60);
});

test("cue markers don't count as words; cues come out in order", () => {
	assert.equal(segmentWords("Here's {EQ} the idea."), 3);
	assert.equal(scriptWords(script([["question", 2], ["build", 3], ["example", 3]], 99)), 8 * 99);
	assert.deepEqual(segmentCues("Which way? {PAUSE} It rolls {DOWN} downhill {ARROW}."), ["PAUSE", "DOWN", "ARROW"]);
	assert.deepEqual(segmentCues("no cues"), []);
});

test("script validation names the first problem", () => {
	assert.equal(check(script()), null);
	assert.match(check(withSegment(script(), 1, 1, seg("s2_seg2", 40)))!, /s2_seg2.*40 words.*60–100/);
	const dupCue = withSegment(script(), 0, 0, { text: `{EQ} one {EQ} ${"w ".repeat(70)}` });
	assert.match(check(dupCue)!, /s1_seg1.*EQ.*twice/);
	const lower = withSegment(script(), 0, 0, { text: `{eq} ${"w ".repeat(80)}` });
	assert.match(check(lower)!, /s1_seg1.*\{eq\}/);
	const claim = script();
	claim.claims = ["nope"];
	assert.match(check(claim)!, /unknown claim id nope/);
	assert.match(check(script(undefined, 75))!, /600 words.*750/, "20 % under the target");
	const edited = withSegment(script(), 1, 1, { text: "My own short words.", beats: [], edited: true });
	assert.equal(check(edited), null, "the owner's edits are exempt from segment limits and the beat rules");
});

test("full videos: a question first, then build, example and wrap, in that order", () => {
	assert.equal(check(script([["question", 2], ["build", 3], ["build", 3], ["example", 3], ["wrap", 1]], 66)), null, "several builds and a wrap");
	assert.match(check(script([["build", 3], ["question", 2], ["example", 3], ["wrap", 1]]))!, /A full video starts with a question scene .*Scene1_Part is "build"/);
	assert.match(check(script([["question", 2], ["example", 3], ["build", 3], ["wrap", 1]]))!, /Scene3_Part \("build"\) comes after Scene2_Part \("example"\); parts go question → build → example → wrap/);
	assert.match(check(script([["question", 2], ["build", 3], ["wrap", 1], ["example", 3]], 88))!, /Scene4_Part \("example"\) comes after Scene3_Part \("wrap"\)/);
	assert.match(check(script([["question", 2], ["example", 6], ["wrap", 1]]))!, /Add a build scene/);
	assert.match(check(script([["question", 2], ["build", 6], ["wrap", 1]]))!, /Add a worked example scene/);
	assert.match(check(script([["question", 2], ["build", 3], ["example", 3]]))!, /End with a wrap scene: the opening question asked again .* with \{PAUSE\}/, "the wrap is required");
	const noRecall = script();
	noRecall.scenes[3]!.segments[0] = seg("s4_seg1", 99);
	assert.match(check(noRecall)!, /Scene4_Part: the wrap asks the opening question again .* \{PAUSE\}/, "and asks its recall question");
	const legacy = script();
	legacy.scenes[1]!.part = "concepts";
	assert.equal(check(legacy), null, "an older script's concepts stand where the build does");
	const odd = script();
	(odd.scenes[1] as { part: string }).part = "motivation";
	assert.match(check(odd)!, /Scene2_Part: part "motivation" must be question, build, example or wrap/);
	assert.equal(check(script([["build", 4]], 32, 20), { kind: "short", minutes: 1 }), null, "shorts have no part order");
});

test("full videos: question and wrap scenes have 1–3 segments; build and example scenes 3–5", () => {
	assert.equal(check(script([["question", 1], ["build", 4], ["example", 3], ["wrap", 1]], 88)), null);
	assert.match(check(script([["question", 4], ["build", 3], ["example", 3], ["wrap", 1]], 79))!, /Scene1_Part has 4 segments; question scenes use 1–3/);
	assert.match(check(script([["question", 2], ["build", 2], ["build", 3], ["example", 3], ["wrap", 1]], 79))!, /Scene2_Part has 2 segments; build scenes use 3–5/);
	assert.match(check(script([["question", 1], ["build", 4], ["example", 6], ["wrap", 1]], 72))!, /Scene3_Part has 6 segments; example scenes use 3–5/);
	assert.match(check(script([["question", 1], ["build", 3], ["example", 3], ["wrap", 4]], 72))!, /Scene4_Part has 4 segments; wrap scenes use 1–3/);
	const legacy = script([["question", 2], ["build", 2], ["example", 4], ["wrap", 1]]);
	legacy.scenes[1]!.part = "concepts";
	assert.match(check(legacy)!, /Scene2_Part has 2 segments; concepts scenes use 3–5/);
});

test("the legend: 1–7 entries, each named once, a legend colour used once, with a meaning", () => {
	const legend = (l: VideoScript["legend"]) => { const sc = script(); sc.legend = l; return check(sc); };
	assert.match(legend(undefined)!, /Give the video a legend: 1–7 entries.*BLUE, TEAL, GREEN, RED, PINK, ORANGE, PURPLE/);
	assert.match(legend([])!, /Give the video a legend/);
	assert.equal(legend(LEGEND_COLORS.map((color, i) => ({ name: `n${i}`, color, meaning: "m" }))), null, "all seven");
	assert.match(legend([...LEGEND_COLORS, "BLUE" as const].map((color, i) => ({ name: `n${i}`, color, meaning: "m" })))!, /8 entries; use at most 7/);
	assert.match(legend([{ name: " ", color: "BLUE", meaning: "m" }])!, /Legend entry 1 has no name/);
	assert.match(legend([{ name: "x", color: "BLUE", meaning: "m" }, { name: "x", color: "RED", meaning: "m" }])!, /lists "x" twice/);
	assert.match(legend([{ name: "x", color: "YELLOW" as never, meaning: "m" }])!, /Legend "x": colour YELLOW isn't one of .*yellow is kept for highlights/);
	assert.match(legend([{ name: "x", color: "BLUE", meaning: "m" }, { name: "y", color: "BLUE", meaning: "m" }])!, /gives BLUE to both "x" and "y"; use each colour once/);
	assert.match(legend([{ name: "x", color: "BLUE", meaning: "" }])!, /Legend "x" has no meaning/);
	const short = script([["build", 4]], 32, 20);
	short.legend = undefined;
	assert.match(check(short, { kind: "short", minutes: 1 })!, /Give the video a legend/, "shorts too");
});

test("every scene names its core visual", () => {
	const sc = script();
	sc.scenes[2]!.visual = "  ";
	assert.match(check(sc)!, /Scene3_Part has no visual; name the core visual/);
	delete sc.scenes[2]!.visual;
	assert.match(check(sc)!, /Scene3_Part has no visual/);
});

test("beats: one per cue, in the text's order, each with a show", () => {
	const text = `{A} ${"w ".repeat(25)}{B} ${"w ".repeat(25)}{C} ${"w ".repeat(25)}end.`;
	const at = (beats: VideoSegment["beats"], t = text) => check(withSegment(script(), 1, 0, { text: t, beats }));
	const ok = [{ cue: "A", show: "a" }, { cue: "B", show: "b" }, { cue: "C", show: "c" }];
	assert.equal(at(ok), null);
	assert.match(at(undefined)!, /s2_seg1 has no beats; give one beat per \{CUE\} in its text \(A, B, C\)/);
	assert.match(at([])!, /s2_seg1 has no beats/);
	assert.match(at([ok[0]!, ok[2]!])!, /s2_seg1: cue \{B\} has no beat/);
	assert.match(at([...ok, { cue: "D", show: "d" }])!, /s2_seg1: beat "D" has no \{D\} in the text/);
	assert.match(at([...ok, { cue: "B", show: "again" }])!, /s2_seg1: cue \{B\} has more than one beat/);
	assert.match(at([ok[1]!, ok[0]!, ok[2]!])!, /s2_seg1: the beats must follow the cues' order in the text: A, B, C/);
	assert.match(at([ok[0]!, { cue: "B", show: " " }, ok[2]!])!, /s2_seg1: beat \{B\} has no show/);
	assert.match(at([], `${"w ".repeat(80)}end.`)!, /s2_seg1 has no \{CUE\} markers/);
});

test("beat density: at most 30 spoken words (full) or 20 (short) between beats, counting the segment's start and end", () => {
	assert.equal(BEAT_GAP_WORDS.full, 30);
	assert.equal(BEAT_GAP_WORDS.short, 20);
	const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
	const at = (text: string, cues: string[]) => check(withSegment(script(), 1, 0, { text, beats: cues.map((cue) => ({ cue, show: "s" })) }));
	assert.equal(at(`${words(30)} {A} ${words(30)} {B} ${words(30)}.`, ["A", "B"]), null, "30 is the limit");
	assert.match(at(`${words(31)} {A} ${words(30)} {B} ${words(30)}.`, ["A", "B"])!, /s2_seg1: 31 spoken words run from the segment's start to \{A\} with no beat; full videos keep it to 30/);
	assert.match(at(`{A} ${words(20)} {B} ${words(40)} {C} ${words(20)}.`, ["A", "B", "C"])!, /40 spoken words run between \{B\} and \{C\}/);
	assert.match(at(`{A} ${words(29)} {B} ${words(31)}.`, ["A", "B"])!, /31 spoken words run from \{B\} to the segment's end/);
	const short = script([["build", 4]], 32, 20);
	assert.equal(check(short, { kind: "short", minutes: 1 }), null);
	const tooSparse = withSegment(script([["build", 4]], 32, 20), 0, 0, { text: `{A} ${words(21)} {B} ${words(17)}.`, beats: [{ cue: "A", show: "a" }, { cue: "B", show: "b" }] });
	assert.match(check(tooSparse, { kind: "short", minutes: 1 })!, /s1_seg1: 21 spoken words run between \{A\} and \{B\} with no beat; shorts keep it to 20/);
});

test("{PAUSE}: right after a question mark; at most two per full-video scene, one per short", () => {
	const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
	const beats = (cues: string[]) => cues.map((cue) => ({ cue, show: cue === "PAUSE" ? "hold: the question stays up" : "s" }));
	const paused = (t: string, cues: string[]) => withSegment(script(), 1, 0, { text: t, beats: beats(cues) });
	assert.equal(check(paused(`{A} ${words(20)} which way does it roll? {PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"])), null);
	assert.equal(check(paused(`{A} ${words(20)} which way does it roll?{PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"])), null, "no space is fine too");
	assert.match(check(paused(`{A} ${words(20)} it rolls. {PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"]))!, /s2_seg1: \{PAUSE\} must come right after a question mark/);
	const twice = paused(`{A} ${words(20)} which way? {PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"]);
	withSegment(twice, 1, 1, { text: `{A} ${words(20)} and now? {PAUSE} ${words(20)} {B} ${words(20)}.`, beats: beats(["A", "PAUSE", "B"]) });
	assert.equal(check(twice), null, "a prediction and a recall question in one scene");
	withSegment(twice, 1, 2, { text: `{A} ${words(20)} and then? {PAUSE} ${words(20)} {B} ${words(20)}.`, beats: beats(["A", "PAUSE", "B"]) });
	assert.match(check(twice)!, /Scene2_Part has 3 \{PAUSE\} cues; use at most two per scene \(a prediction and a recall question\): remove the one in s2_seg1/);
	const other = paused(`{A} ${words(20)} which way? {PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"]);
	withSegment(other, 2, 0, { text: `{A} ${words(20)} and now? {PAUSE} ${words(20)} {B} ${words(20)}.`, beats: beats(["A", "PAUSE", "B"]) });
	assert.equal(check(other), null, "one in each of two scenes is fine");
	const learner = paused(`{A} ${words(20)} which way? {PAUSE} ${words(20)} {B} ${words(20)}.`, ["A", "PAUSE", "B"]);
	withSegment(learner, 1, 1, { text: "My own words. {PAUSE} more.", edited: true });
	withSegment(learner, 1, 2, { text: "More of mine. {PAUSE} more.", edited: true });
	assert.match(check(learner)!, /3 \{PAUSE\} cues.*remove the one in s2_seg1/, "the learner's pauses count; the model removes its own");
	const onlyLearner = withSegment(script(), 1, 1, { text: `${words(95)} so. {PAUSE} more.`, edited: true });
	withSegment(onlyLearner, 1, 2, { text: `${words(95)} then. {PAUSE} more.`, edited: true });
	assert.equal(check(onlyLearner), null, "the learner's own lines are never checked");
	const short = withSegment(script([["build", 4]], 32, 20), 0, 3, { text: `{A} ${words(18)} right? {PAUSE} ${words(13)}.`, beats: beats(["A", "PAUSE"]) });
	assert.equal(check(short, { kind: "short", minutes: 1 }), null, "a short's prediction before its answer");
	withSegment(short, 0, 0, { text: `{A} ${words(18)} right? {PAUSE} ${words(13)}.`, beats: beats(["A", "PAUSE"]) });
	assert.match(check(short, { kind: "short", minutes: 1 })!, /Scene1_Part has 2 \{PAUSE\} cues; a short has one \(the prediction before the answer\)/);
});

test("shorts: 20–50 word segments, at most 135 words", () => {
	const s = { kind: "short" as const, minutes: 1 };
	assert.equal(check(script([["build", 4]], 32, 20), s), null);
	assert.match(check(script([["build", 4]], 36, 20), s)!, /144 words.*at most 135/);
	assert.match(check(script([["build", 4]], 15, 20), s)!, /15 words.*20–50/);
});

test("TTS input keeps scene and segment order", () => {
	const out = ttsScenes(script([["question", 3], ["build", 3]]));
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
	assert.equal(full.settings.voice, "af_heart", "an unknown voice falls back to the default");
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
	assert.equal(bad.settings.voice, "af_heart");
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
	assert.equal(shortRewriteTarget(120), 108, "54 s of speech (the pause takes 3) at 120 wpm");
	assert.equal(shortRewriteTarget(170), 125);
});

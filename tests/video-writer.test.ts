import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { keepEdits, writeScript, writerPrompt, writerSystem } from "../src/agent/video/writer.ts";
import { SHORT_MAX_WORDS, type VideoScript, type VideoSettings } from "../src/core/videos.ts";

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
	kind: "full", sources: [{ kind: "claims", label: "Optimization", claimIds: ["c1"] }], minutes: 12, voice: "am_puck", review: true, concept: "", ...over,
});
const sources = { text: [{ name: "Claims: Optimization", body: "- Gradient: points uphill" }], claims: [{ id: "c1", name: "Gradient", statement: "points uphill" }], assets: [] };
/** `n` words with a cue before every 25 (cues C0, C1, …). */
const w = (n: number) => Array.from({ length: Math.ceil(n / 25) }, (_, c) => `{C${c}} ${Array.from({ length: Math.min(25, n - c * 25) }, (_, i) => `w${c * 25 + i}`).join(" ")}`).join(" ") + ".";
const beatsFor = (n: number) => Array.from({ length: Math.ceil(n / 25) }, (_, c) => ({ cue: `C${c}`, show: `step ${c}` }));
/** 12 min: 20 segments. */
const PARTS: [string, number][] = [["question", 2], ["build", 4], ["build", 4], ["build", 4], ["example", 4], ["wrap", 2]];
/** A submit_script payload with `per` words in every segment. */
const payload = (per: number) => ({
	title: "Gradient descent, explained",
	legend: [{ name: " x ", color: "BLUE", meaning: " the guess " }, { name: "the slope", color: "ORANGE", meaning: "how steep it is" }],
	check: "x1 = 1.8",
	claims: ["c1"],
	scenes: PARTS.map(([part, n], s) => ({
		name: `Scene${s + 1}_Part`, title: `Part ${s + 1}`, part, visual: " a hill with a ball on it ",
		// The wrap's first segment ends on its recall question: "…? {PAUSE}" (same words).
		segments: Array.from({ length: n }, (_, g) => (part === "wrap" && g === 0
			? { key: `s${s + 1}_seg${g + 1}`, text: `${w(per).replace(/\.$/, "")}? {PAUSE}`, beats: [...beatsFor(per), { cue: "PAUSE", show: "hold: the question stays up" }] }
			: { key: `s${s + 1}_seg${g + 1}`, text: w(per), beats: beatsFor(per) })),
	})),
});

test("the prompts carry the skill's rules verbatim and the targets", () => {
	const sys = writerSystem("full");
	assert.match(sys, /Teach it the way 3Blue1Brown does\.\*\* Above everything else/);
	assert.match(sys, /## Structure: question first, simple to complex, name it last \(MANDATORY\)/);
	assert.doesNotMatch(sys, /Short format \(MANDATORY for every short\)/);
	assert.match(writerSystem("short"), /Short format \(MANDATORY for every short\)/);
	const p = writerPrompt({ settings: settings(), sources, target: 1896 });
	assert.match(p, /1896 words/);
	assert.match(p, /Time split: ~12 min: 1:15 question → 7:15 build → 3:00 worked example → 0:30 wrap\./);
	assert.match(p, /\[c1\] Gradient: points uphill/);
	const short = writerPrompt({ settings: settings({ kind: "short", minutes: 1, concept: "step size" }), sources, target: 155 });
	assert.match(short, /under a minute/);
	assert.match(short, /one 3 s prediction pause/);
	assert.match(short, /write the one takeaway sentence/);
	assert.match(short, /step size/);
	assert.doesNotMatch(short, /Time split/);
	assert.match(short, new RegExp(`never more than ${SHORT_MAX_WORDS}`));
});

test("a revision shows the current script with its legend, visuals and beats", () => {
	const previous: VideoScript = {
		title: "t", slug: "t", check: "", claims: [], legend: [{ name: "x", color: "BLUE", meaning: "the guess" }],
		scenes: [{ name: "Scene1_A", title: "A", part: "question", visual: "a hill", segments: [{ key: "s1_seg1", text: "Which way {DOWN}?", beats: [{ cue: "DOWN", show: "the ball rolls" }], edited: true }] }],
	};
	const p = writerPrompt({ settings: settings(), sources, target: 1896, previous });
	assert.match(p, /"legend": \[/);
	assert.match(p, /"visual": "a hill"/);
	assert.match(p, /"show": "the ball rolls"/);
	assert.match(p, /keep them word for word: s1_seg1/);
});

test("the owner's edited lines survive a rewrite word for word, with the beats they had", () => {
	const previous: VideoScript = {
		title: "t", slug: "t", check: "", claims: [],
		scenes: [{ name: "Scene1_A", title: "A", part: "build", visual: "v", segments: [
			{ key: "s1_seg1", text: "My own {A} words.", beats: [{ cue: "A", show: "mine" }], edited: true },
			{ key: "s1_seg2", text: "old {B}", beats: [{ cue: "B", show: "old" }] },
		] }],
	};
	const next: VideoScript = { ...previous, scenes: [{ ...previous.scenes[0]!, segments: [
		{ key: "s1_seg1", text: "The model's {C} rewrite.", beats: [{ cue: "C", show: "new" }] },
		{ key: "s1_seg2", text: "new {D}", beats: [{ cue: "D", show: "new" }] },
	] }] };
	const kept = keepEdits(next, previous);
	assert.deepEqual(kept.scenes[0]!.segments, [
		{ key: "s1_seg1", text: "My own {A} words.", beats: [{ cue: "A", show: "mine" }], edited: true },
		{ key: "s1_seg2", text: "new {D}", beats: [{ cue: "D", show: "new" }] },
	]);
	assert.equal(keepEdits(next, undefined), next);
});

test("an older script's edited line keeps its on-screen note, and no beats it never had", () => {
	const previous: VideoScript = { title: "t", slug: "t", check: "", claims: [], scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [{ key: "s1_seg1", text: "My own words.", onScreen: "x", edited: true }, { key: "s1_seg2", text: "old", onScreen: "y" }] }] };
	const next: VideoScript = { ...previous, scenes: [{ name: "Scene1_A", title: "A", part: "build", visual: "v", segments: [{ key: "s1_seg1", text: "The model's {A} rewrite.", beats: [{ cue: "A", show: "a" }] }, { key: "s1_seg2", text: "new {B}", beats: [{ cue: "B", show: "b" }] }] }] };
	const kept = keepEdits(next, previous);
	assert.deepEqual(kept.scenes[0]!.segments[0], { key: "s1_seg1", text: "My own words.", onScreen: "x", edited: true });
	assert.deepEqual(kept.scenes[0]!.segments[1], { key: "s1_seg2", text: "new {B}", beats: [{ cue: "B", show: "b" }] });
});

test("a submit that breaks the rules is sent back; the corrected one is kept; feedback and edits reach the model", async () => {
	const seen: string[] = [];
	const engine = fauxEngine([
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage([fauxToolCall("run_python", { code: "print(3 - 0.1*12)" }, { id: "p1" })], { stopReason: "toolUse" });
		},
		fauxAssistantMessage([fauxToolCall("submit_script", payload(40), { id: "s1" })], { stopReason: "toolUse" }),
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage([fauxToolCall("submit_script", payload(95), { id: "s2" })], { stopReason: "toolUse" });
		},
	]);
	const ran: string[] = [];
	const script = await writeScript({
		settings: settings(), sources, target: 1896, engine,
		feedback: "Use a hiker, not a hillside",
		runPython: async (code) => { ran.push(code); return "1.8\n"; },
	});
	assert.deepEqual(ran, ["print(3 - 0.1*12)"]);
	assert.match(seen[0]!, /Use a hiker, not a hillside/);
	assert.match(seen[1]!, /s1_seg1 has 40 words/, "the rule violation went back to the model");
	assert.equal(script.title, "Gradient descent, explained");
	assert.equal(script.slug, "gradient_descent_explain");
	assert.equal(script.scenes.length, 6);
	assert.deepEqual(script.scenes.map((s) => s.part), ["question", "build", "build", "build", "example", "wrap"]);
	assert.equal(script.scenes[0]!.visual, "a hill with a ball on it");
	assert.deepEqual(script.scenes[0]!.segments[0]!.beats, beatsFor(95));
	assert.equal(script.scenes[0]!.segments[0]!.onScreen, undefined);
	assert.deepEqual(script.legend, [{ name: "x", color: "BLUE", meaning: "the guess" }, { name: "the slope", color: "ORANGE", meaning: "how steep it is" }]);
});

test("the writer's rule checks reach it: a beat out of step with its cues is sent back", async () => {
	const bad = payload(95);
	bad.scenes[1]!.segments[0]!.beats = beatsFor(95).slice(1);
	const seen: string[] = [];
	const engine = fauxEngine([
		fauxAssistantMessage([fauxToolCall("submit_script", bad, { id: "s1" })], { stopReason: "toolUse" }),
		(ctx) => { seen.push(JSON.stringify(ctx.messages.at(-1))); return fauxAssistantMessage([fauxToolCall("submit_script", payload(95), { id: "s2" })], { stopReason: "toolUse" }); },
	]);
	await writeScript({ settings: settings(), sources, target: 1896, engine, runPython: async () => "" });
	assert.match(seen[0]!, /s2_seg1: cue \{C0\} has no beat/);
});

test("a beat's cue written with braces is read as the cue's name", async () => {
	const body = payload(95);
	body.scenes[0]!.segments[0]!.beats = beatsFor(95).map((b) => ({ ...b, cue: ` {${b.cue}} ` }));
	const engine = fauxEngine([fauxAssistantMessage([fauxToolCall("submit_script", body, { id: "s1" })], { stopReason: "toolUse" })]);
	const script = await writeScript({ settings: settings(), sources, target: 1896, engine, runPython: async () => "" });
	assert.deepEqual(script.scenes[0]!.segments[0]!.beats!.map((b) => b.cue), ["C0", "C1", "C2", "C3"]);
});

test("the writer can say how hard words sound; respellings for words it never uses are dropped", async () => {
	const sys = writerSystem("full");
	assert.match(sys, /pronunciations/);
	const body = { ...payload(95), pronunciations: [{ word: "w1", sounds_like: "double you one" }, { word: "Nakamura", sounds_like: "nah kah moo rah" }] };
	const engine = fauxEngine([fauxAssistantMessage([fauxToolCall("submit_script", body, { id: "s1" })], { stopReason: "toolUse" })]);
	const script = await writeScript({ settings: settings(), sources, target: 1896, engine, runPython: async () => "" });
	assert.deepEqual(script.pronunciations, [{ word: "w1", sayLike: "double you one" }]);
});

test("one prompt file each: full videos stop at the shorts-only section, shorts get the whole file", async () => {
	const { coderSystem } = await import("../src/agent/video/coder.ts");
	for (const system of [writerSystem, coderSystem]) {
		assert.doesNotMatch(system("full"), /# Shorts only: this video is a vertical short/);
		assert.match(system("short"), /# Shorts only: this video is a vertical short/);
	}
});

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
const w = (n: number, cue = "A") => `{${cue}} ${Array.from({ length: n }, (_, i) => `w${i}`).join(" ")}.`;
/** A submit_script payload of `scenes` × 4 segments × `per` words. */
const payload = (per: number, scenes: number, editedText?: string) => ({
	title: "Gradient descent, explained",
	check: "x1 = 1.8",
	claims: ["c1"],
	scenes: Array.from({ length: scenes }, (_, s) => ({
		name: `Scene${s + 1}_Part`, title: `Part ${s + 1}`, part: s === 0 ? "concepts" : "example",
		segments: Array.from({ length: 4 }, (_, g) => ({ key: `s${s + 1}_seg${g + 1}`, text: s === 0 && g === 0 && editedText ? editedText : w(per), on_screen: "a curve" })),
	})),
});

test("the prompts carry the skill's rules verbatim and the targets", () => {
	const sys = writerSystem("full");
	assert.match(sys, /Teach it the way 3Blue1Brown does\.\*\* Above everything else/);
	assert.match(sys, /Structure: simple to complex \(MANDATORY\)/);
	assert.doesNotMatch(sys, /Short format \(MANDATORY for every short\)/);
	assert.match(writerSystem("short"), /Short format \(MANDATORY for every short\)/);
	const p = writerPrompt({ settings: settings(), sources, target: 1896 });
	assert.match(p, /1896 words/);
	assert.match(p, /~12 min: 2 opening question → 5 epitome and elaborations → 4 fullest worked case → 1 synthesis/);
	assert.match(p, /\[c1\] Gradient: points uphill/);
	const short = writerPrompt({ settings: settings({ kind: "short", minutes: 1, concept: "step size" }), sources, target: 155 });
	assert.match(short, /55–59 s/);
	assert.match(short, /step size/);
	assert.match(short, new RegExp(`never more than ${SHORT_MAX_WORDS}`));
});

test("the owner's edited lines survive a rewrite word for word", () => {
	const previous: VideoScript = { title: "t", slug: "t", check: "", claims: [], scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [{ key: "s1_seg1", text: "My own words.", onScreen: "x", edited: true }, { key: "s1_seg2", text: "old", onScreen: "y" }] }] };
	const next: VideoScript = { ...previous, scenes: [{ ...previous.scenes[0]!, segments: [{ key: "s1_seg1", text: "The model's rewrite.", onScreen: "x2" }, { key: "s1_seg2", text: "new", onScreen: "y2" }] }] };
	const kept = keepEdits(next, previous);
	assert.deepEqual(kept.scenes[0]!.segments.map((s) => [s.text, s.edited ?? false]), [["My own words.", true], ["new", false]]);
});

test("a submit that breaks the rules is sent back; the corrected one is kept; feedback and edits reach the model", async () => {
	const seen: string[] = [];
	const engine = fauxEngine([
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage([fauxToolCall("run_python", { code: "print(3 - 0.1*12)" }, { id: "p1" })], { stopReason: "toolUse" });
		},
		fauxAssistantMessage([fauxToolCall("submit_script", payload(40, 3), { id: "s1" })], { stopReason: "toolUse" }),
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage([fauxToolCall("submit_script", payload(80, 6), { id: "s2" })], { stopReason: "toolUse" });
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
	assert.equal(script.scenes[0]!.segments[0]!.onScreen, "a curve");
});

test("the writer can say how hard words sound; respellings for words it never uses are dropped", async () => {
	const sys = writerSystem("full");
	assert.match(sys, /pronunciations/);
	const body = { ...payload(80, 6), pronunciations: [{ word: "w1", sounds_like: "double you one" }, { word: "Nakamura", sounds_like: "nah kah moo rah" }] };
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

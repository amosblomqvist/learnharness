import assert from "node:assert/strict";
import { test } from "node:test";
import { REVEAL, revealCut, revealStep } from "../components/reveal-text.tsx";

test("the reveal stops at word ends, never inside math", () => {
	const text = "Let $x_0 = 3$ and step $$\\eta = 0.1$$ now.";
	assert.equal(revealCut(text, 2), 3, "to the end of 'Let'");
	assert.equal(text.slice(0, revealCut(text, 6)), "Let $x_0 = 3$", "inline math shown whole");
	assert.equal(text.slice(0, revealCut(text, 25)), "Let $x_0 = 3$ and step $$\\eta = 0.1$$", "display math shown whole");
	assert.equal(revealCut(text, 999), text.length);
	assert.equal(revealCut("costs \\$5 and more", 7), 9, "an escaped dollar is not math");
	assert.equal(revealCut("broken $x + 1 forever", 9), "broken $x + 1 forever".length, "unclosed math: all of it");
});

test("pace: steady for short messages, capped total time for long ones", () => {
	const steady = (REVEAL.charsPerSecond * REVEAL.tickMs) / 1000;
	assert.equal(revealStep(200), Math.ceil(steady));
	const long = 20_000;
	assert.ok((long / revealStep(long)) * REVEAL.tickMs <= REVEAL.maxMs + REVEAL.tickMs);
});

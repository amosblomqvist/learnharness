import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkScene, dropBadMoves, problems, tidy } from "../src/core/story-scene.ts";
import { failureText, outcomeText, positionText } from "../src/core/story-script.ts";
import { droppedWords, estimateTimes, mapTimes, parseSay, spokenTokens } from "../src/core/story-speech.ts";
import type { PlayableScene, StoryScene } from "../src/core/story.ts";

const first = (): StoryScene =>
	({
		title: "A request",
		say: "A {client} asks the {server} for a page.",
		parts: [
			{
				id: "f",
				kind: "flow",
				nodes: [
					{ id: "client", text: "Client", icon: "user" },
					{ id: "server", text: "Server", icon: "nope" },
				],
				links: [["client", "server"]],
			},
			{ id: "t", kind: "table", name: "cache", columns: ["key", "val"], widest: [4, 4], rows: [["a", "1"]] },
		],
		moves: [
			["client", "send", "f.client", "f.server", "GET /"],
			["server", "change", "t.r0c1", "2"],
		],
	}) as StoryScene;

test("a good first scene has no problems and loses an unknown icon", () => {
	const scene = tidy(first());
	assert.deepEqual(problems(scene), []);
	assert.equal((scene.parts![0] as any).nodes[1].icon, undefined);
	assert.equal((scene.parts![0] as any).nodes[0].icon, "user");
});

test("problems name what cannot be drawn", () => {
	const noParts = { title: "x", say: "hi", moves: [] } as unknown as StoryScene;
	assert.match(problems(noParts).join(), /first scene needs at least one part/);
	const bad = tidy({
		...first(),
		moves: [
			["zz", "send", "f.client", "f.server"],
			["client", "send", "f.client", "t"],
			["server", "fly", "f.client"],
		],
	});
	const found = problems(bad).join("; ");
	assert.match(found, /no word is marked zz/);
	assert.match(found, /no arrow joins f.client and t/);
	assert.match(found, /no action fly/);
	const row = first();
	(row.parts![1] as any).rows = [["only"]];
	assert.match(problems(row).join(), /row 0 of t needs 2 cells/);
});

test("a number move on a count is limited to its total", () => {
	const scene: StoryScene = {
		title: "n",
		say: "Now {n}four.",
		parts: [{ id: "c", kind: "count", value: 1, label: "hits", of: 3 }],
		moves: [["n", "change", "c", 4]],
	};
	assert.match(problems(scene).join(), /needs a number up to 3/);
});

test("moves that cannot work are dropped, other problems are kept", () => {
	const scene = tidy({
		...first(),
		moves: [
			["client", "send", "f.client", "t"],
			["server", "show", "t"],
		],
	});
	dropBadMoves(scene);
	assert.deepEqual(scene.moves, [["server", "show", "t"]]);
	const { bad } = checkScene(JSON.stringify({ title: "t", say: "x" }));
	assert.ok(bad.length);
	assert.deepEqual(checkScene("not json").bad, ["it is not valid JSON"]);
});

test("tidy joins a mark to its word, clamps wait, and drops a repeated stage", () => {
	const stage = tidy(first());
	const next = tidy(
		{ title: "b", say: "The {key} row.", wait: 1, parts: JSON.parse(JSON.stringify(stage.parts)), hidden: ["nothing"], moves: [] },
		stage,
	);
	assert.equal(next.say, "The {key}row.");
	assert.equal(next.wait, 3);
	assert.equal(next.parts, undefined);
	assert.equal(next.hidden, undefined);
	assert.deepEqual(tidy({ ...first(), hidden: ["t", "t.r0", "ghost", "t.zz"] }).hidden, ["t", "t.r0"]);
});

test("a new chapter with the same part ids but other content keeps its stage; an identical stage is dropped", () => {
	const stage = tidy(first());
	const other = JSON.parse(JSON.stringify(stage.parts));
	other[0].nodes = [
		{ id: "client", text: "Browser" },
		{ id: "server", text: "Cache" },
	];
	other[1].rows = [["zz", "9"]];
	const chapter = tidy({ title: "c2", say: "A {x}browser.", parts: other, moves: [] }, stage);
	assert.ok(chapter.parts);
	assert.deepEqual(problems({ ...chapter, moves: [["x", "show", "t.r0"]] }, stage), []);
	const again = tidy({ title: "c3", say: "Same.", parts: JSON.parse(JSON.stringify(stage.parts)), moves: [] }, stage);
	assert.equal(again.parts, undefined);
});

test("a scene that would lose all its moves is sent to repair; one bad move among good ones is dropped", () => {
	const stage = tidy(first());
	const all = { title: "t", say: "The {m}x.", moves: [["m", "show", "t.nowhere"]] };
	assert.ok(checkScene(JSON.stringify(all), stage).bad.length);
	const some = {
		title: "t",
		say: "The {m}x and {n}y.",
		moves: [
			["m", "show", "t.nowhere"],
			["n", "show", "t"],
		],
	};
	const out = checkScene(JSON.stringify(some), stage);
	assert.deepEqual(out.bad, []);
	assert.equal(out.scene.moves.length, 1);
});

test("real output from the writer parses", () => {
	const root = "/home/mykha/code/learnharness/docs/research/2026-12-19-story-poc/.build";
	if (!fs.existsSync(root)) return;
	for (const f of fs.readdirSync(root).filter((n) => /^sol-.*\.raw\.txt$/.test(n))) {
		let stage: StoryScene | undefined;
		for (const line of fs.readFileSync(path.join(root, f), "utf8").split("\n")) {
			if (!line.trim() || /^\s*\{\s*"plan"/.test(line)) continue;
			const { scene, bad } = checkScene(line, stage);
			assert.ok(scene.title, f);
			if (!bad.length && scene.parts) stage = scene;
		}
		assert.ok(stage, `${f}: no stage was set`);
	}
});

test("speech spells numbers, joins one-word sentences and maps times back", () => {
	const words = parseSay("It takes {n}42 ms. Fast. Really? Yes. Mail me@x.io now.");
	assert.equal(words[2]!.speak, "forty two");
	assert.equal(words[2]!.mark, "n");
	// "Fast." is a sentence of one word: "ms." becomes "ms,"
	assert.equal(words[3]!.speak, "ms,");
	assert.equal(words.find((w) => w.text === "me@x.io")!.speak, "me at x dot io");
	const tokens = spokenTokens(words);
	const found = tokens.map((_, i) => ({ start: i, end: i + 0.5, confidence: 0.9 }));
	const mapped = mapTimes(words, found)!;
	assert.equal(mapped.length, words.length);
	assert.equal(mapped[2]!.start, 2);
	assert.equal(mapped[2]!.end, 3.5); // "forty two" spans two spoken words
	assert.equal(mapTimes(words, found.slice(1)), null);
	const guess = estimateTimes(words, 10);
	assert.equal(guess[0]!.start, 0);
	assert.ok(Math.abs(guess.at(-1)!.end - 10) < 1e-9);
});

test("dropped words are counted against the threshold", () => {
	const found = [
		{ start: 0, end: 1, confidence: -2.4 },
		{ start: 1, end: 2, confidence: -0.01 },
		{ start: 2, end: 3 },
	];
	assert.equal(droppedWords(found), 1);
	assert.equal(droppedWords(null), 0);
});

const scenes: PlayableScene[] = ["One", "Two", "Three"].map((title, i) => ({
	scene: { title, say: `Say {m}${i}.`, moves: [], ...(i === 1 ? { wait: 4 } : {}) } as StoryScene,
	words: [],
	length: 3,
}));

test("the tutor's texts carry the script up to the scene", () => {
	const at = positionText("Caches", scenes, 1);
	assert.match(at, /scene 2 of 3/);
	assert.match(at, /1\. One: Say 0\./);
	assert.match(at, /2\. Two: Say 1\. \(a pause/);
	assert.doesNotMatch(at, /Three/);
	assert.doesNotMatch(at, /\{m\}/);
	const closed = outcomeText("Caches", "closed", scenes, 0);
	assert.match(closed, /closed .* after scene 1 of 3/);
	assert.match(closed, /Scenes they did not see: Two; Three/);
	assert.match(outcomeText("Caches", "finished", scenes, 2), /to the end/);
	assert.match(outcomeText("Caches", "skipped", scenes, 0), /did not watch/);
	assert.match(failureText("Caches", "the model stopped"), /could not be made: the model stopped/);
});

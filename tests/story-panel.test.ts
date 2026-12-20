import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyWorkspace, settleStory, updateBoard, type BoardEvent, type Workspace } from "../components/exercise-workspace.ts";
import { feedStep, emptyFeed, parseStoryEvent } from "../lib/story-feed.ts";
import { createStage, type StageHost } from "../lib/story-stage.ts";
import type { StoryAction } from "../components/story-state.ts";
import type { PlayableScene } from "../src/core/story.ts";
import { problems } from "../src/core/story-scene.ts";

const head = { id: "s1", title: "Deadlocks", why: "Two transfers can wait for each other." };
const run = (events: BoardEvent[], from: Workspace = emptyWorkspace) => events.reduce((s, e) => updateBoard(s, e, "r"), from);
const story = (action: StoryAction, id?: string): BoardEvent => ({ type: "story", action, id });
const receive = (action: "open" | "suggest", outcome?: "finished") =>
	story({ type: "receive", record: { ...head, action, outcome } }, "call-" + action);

test("a story the learner asked for opens the panel on the story surface", () => {
	const s = run([receive("open")]);
	assert.deepEqual([s.open, s.storying, s.story?.auto, s.story?.offer], [true, true, true, false]);
});

test("a suggested story is only offered, and Skip tells the tutor once", () => {
	let s = run([receive("suggest")]);
	assert.deepEqual([s.open, s.storying, s.story?.offer], [false, undefined, true]);
	s = run([story({ type: "skip" }), story({ type: "skip" }), story({ type: "end", outcome: "closed" })], s);
	assert.deepEqual([s.story?.outcome, s.story?.offer, s.story?.posted], ["skipped", false, false]);
});

test("Play opens an offered story; finishing, then closing, counts only the first outcome", () => {
	let s = run([receive("suggest"), story({ type: "play", story: head })]);
	assert.deepEqual([s.open, s.storying, s.story?.offer], [true, true, false]);
	s = run([story({ type: "at", scene: 3 }), story({ type: "end", outcome: "finished" }), { type: "toggle" }], s);
	assert.deepEqual([s.story?.outcome, s.story?.scene, s.open, s.storying], ["finished", 3, false, false]);
});

test("closing the panel before the end is the outcome, with the scene it was left on", () => {
	const s = run([receive("open"), story({ type: "at", scene: 2 }), { type: "toggle" }]);
	assert.deepEqual([s.story?.outcome, s.story?.scene, s.open, s.storying], ["closed", 2, false, false]);
});

test("a replay of a story that is over keeps its outcome, so nothing is told twice", () => {
	let s = run([receive("open"), story({ type: "end", outcome: "finished" }), story({ type: "posted", id: "s1" })]);
	s = run([{ type: "toggle" }, story({ type: "play", story: head }), story({ type: "end", outcome: "closed" })], s);
	assert.deepEqual([s.open, s.storying, s.story?.outcome, s.story?.posted], [true, true, "finished", true]);
});

test("a story that was already over when the chat is opened again does not open", () => {
	const s = run([receive("open", "finished")]);
	assert.deepEqual([s.open, s.storying, s.story?.outcome, s.story?.posted], [false, undefined, "finished", true]);
	const saved = { ...run([receive("open"), story({ type: "end", outcome: "finished" })]), open: true };
	assert.deepEqual([settleStory(saved).open, settleStory(saved).storying], [false, false]);
	const live = run([receive("open")]);
	assert.equal(settleStory(live), live);
});

test("the same tool call is taken in once", () => {
	const once = run([receive("open")]);
	assert.equal(updateBoard(once, receive("open"), "r"), once);
});

test("the story has its own width, and another surface takes the panel over", () => {
	let s = run([receive("open"), { type: "resize", width: 700 }]);
	assert.deepEqual([s.storyWidth, s.width], [700, 520]);
	s = run([{ type: "surface", simulation: false }], s);
	assert.equal(s.storying, false);
});

const host = (): StageHost & { html: string[] } => ({
	html: [],
	insert(_into, html) {
		this.html.push(html);
	},
	el: () => null,
});
const scene: PlayableScene = {
	scene: {
		title: "Order",
		say: "A {go}sends it.",
		parts: [
			{
				id: "f",
				kind: "flow",
				nodes: [
					{ id: "a", text: "A" },
					{ id: "b", text: "B" },
				],
				links: [["a", "b"]],
			},
			{ id: "t", kind: "table", columns: ["x"], rows: [["1"]] },
		],
		moves: [["go", "focus", "f.b"]],
	},
	words: [
		{ text: "A", start: 0.1, end: 0.3 },
		{ text: "sends", mark: "go", start: 0.4, end: 0.7 },
		{ text: "it.", start: 0.8, end: 1 },
	],
	length: 2,
};
const lit = (stage: ReturnType<typeof createStage>, t: number, uid: string) => stage.state(t)[`${uid}s0.f.b.card`].f;

test("what the picture lights up follows the marked word, and a jump needs no easing", () => {
	const stage = createStage(host(), "u-");
	stage.add(scene);
	assert.equal(lit(stage, 0.2, "u-"), 0);
	assert.equal(lit(stage, 1, "u-"), 1);
	assert.ok(stage.state(0.4, false)["u-s0.f.b.card"].f < 1);
	assert.equal(stage.state(0.4, true)["u-s0.f.b.card"].f, 1);
});

test("two stages share nothing: their elements carry their own prefix", () => {
	const [a, b] = [host(), host()];
	createStage(a, "one-").add(scene);
	createStage(b, "two-").add(scene);
	const ids = (h: { html: string[] }) => [...h.html.join("").matchAll(/id="([^"]+)"/g)].map((m) => m[1]!);
	assert.ok(ids(a).every((id) => id.startsWith("one-")));
	assert.ok(ids(b).every((id) => id.startsWith("two-")));
	assert.equal(new Set([...ids(a), ...ids(b)]).size, ids(a).length * 2);
});

test("the caption shows one sentence, words turning from to come to said, and the guess line runs out", () => {
	const stage = createStage(host(), "c-");
	stage.add({ ...scene, scene: { ...scene.scene, wait: 1 } });
	assert.equal(stage.caption(0.05)?.states.join(), ",,");
	assert.equal(stage.caption(0.5)?.states.join(), "said,now,");
	assert.equal(stage.caption(1.5)?.states.join(), "said,said,said");
	assert.equal(stage.think(0.5), 0);
	assert.equal(stage.think(1.5), 0.5);
	assert.equal(stage.sceneAt(1.5), 0);
});

test("a scene added later continues where the last one ended", () => {
	const stage = createStage(host(), "d-");
	stage.add(scene);
	stage.add({ ...scene, scene: { ...scene.scene, parts: undefined, hidden: undefined, title: "Order, again" } });
	assert.equal(stage.duration, 4);
	assert.equal(stage.scenes[1]?.start, 2);
	assert.equal(stage.caption(2.5)?.index, 1);
});

test("a reconnect or a second connection does not repeat scenes", () => {
	const events = [{ type: "planned" }, { type: "scene", scene }, { type: "scene", scene }].map((e, i) =>
		parseStoryEvent(JSON.stringify(e), String(i))!,
	);
	assert.equal(parseStoryEvent("not json", "0"), undefined);
	let feed = [...events, ...events].reduce(feedStep, emptyFeed);
	assert.deepEqual([feed.phase, feed.scenes.length], ["ready", 2]);
	feed = feedStep(feed, { type: "failed", message: "No.", id: 3 });
	assert.deepEqual([feed.phase, feed.error, feed.scenes.length], ["failed", "No.", 2]);
});

test("drawing a later scene that only has moves works when stages and scenes don't line up", () => {
	const written = new Map<string, { opacity?: string; color?: string; display?: string }>();
	const el = (id: string) => {
		const style = written.get(id) ?? {};
		written.set(id, style);
		return { style: style as CSSStyleDeclaration, setAttribute() {}, firstElementChild: null };
	};
	const stage = createStage({ insert() {}, el }, "r-");
	const palette = {
		paper: [20, 20, 20],
		ink: [230, 230, 230],
		muted: [140, 140, 140],
		accent: [245, 158, 11],
		error: [239, 68, 68],
	} as const;
	const more = { ...scene, scene: { ...scene.scene, parts: undefined, title: "Next", moves: [] } };
	stage.add(scene);
	stage.add(more);
	stage.add({ ...scene, scene: { ...scene.scene, title: "A new stage" } });
	stage.render(1, { ...palette } as never);
	assert.equal(written.get("r-s0.all")?.opacity, "1");
	assert.equal(written.get("r-s2.all")?.display, "none");
	assert.match(written.get("r-s0.f.b.card")?.color ?? "", /^rgb\(245,158,11\)$/);
	// Again at the same moment: nothing is written twice.
	const before = JSON.stringify([...written]);
	stage.render(1, { ...palette } as never);
	assert.equal(JSON.stringify([...written]), before);
});

test("nothing a writer puts in a scene comes out as markup", () => {
	const evil = `"><img src=x onerror=alert(1)>`;
	const parts = [
		{
			id: "f",
			kind: "flow",
			nodes: [
				{ id: "a", text: "A", icon: "user" },
				{ id: "b", text: "B", icon: "server" },
			],
			links: [["a", "b"]],
		},
		{ id: "t", kind: "table", name: "rows", columns: ["k", "v"], widest: [4, 4], rows: [["a", "1"]] },
		{ id: "c", kind: "code", lines: ["let a"] },
		{
			id: "e",
			kind: "tree",
			levels: [
				{ id: "top", items: ["x", "y"], on: 0 },
				{ id: "low", items: ["z"], on: 0 },
			],
		},
		{ id: "n", kind: "count", value: 2, label: "hits", of: 9, ofLabel: "all" },
		{
			id: "b",
			kind: "bars",
			items: [
				{ label: "one", value: 3, unit: "ms" },
				{ label: "two", value: 4, unit: "ms" },
			],
		},
		{ id: "s", kind: "steps", items: ["first", "second"] },
		{ id: "p", kind: "pair", left: { title: "L", icon: "user", points: ["x"] }, right: { title: "R", icon: "lock", points: ["y"] } },
	];
	const moves: Record<string, unknown[][]> = {
		f: [["m", "send", "f.a", "f.b", "go"]],
		t: [["m", "change", "t.r0c1", "2"]],
		c: [["m", "change", "c.l0", "let b"]],
	};
	/** Every copy of `value` with one leaf replaced. */
	function* spoiled(value: any): Generator<any> {
		if (typeof value !== "object") return yield evil;
		for (const key of Object.keys(value))
			for (const leaf of spoiled(value[key]))
				yield Array.isArray(value) ? value.map((v, i) => (String(i) === key ? leaf : v)) : { ...value, [key]: leaf };
	}
	let drawn = 0;
	for (const part of parts) {
		const plain = { title: "T", say: "Look {m}here.", parts: [part], moves: moves[part.id] ?? [] } as any;
		assert.deepEqual(problems(plain), [], part.kind);
		for (const bad of spoiled(plain)) {
			if (problems(bad).length) continue;
			const on = host();
			try {
				createStage(on, "x-").add({
					scene: bad,
					words: [
						{ text: "Look", start: 0, end: 1 },
						{ text: "here.", start: 1, end: 2, marks: ["m"] },
					],
					length: 3,
				} as any);
			} catch {
				continue; // not drawn at all
			}
			drawn++;
			assert.doesNotMatch(on.html.join(""), /<img/, JSON.stringify(bad));
		}
	}
	assert.ok(drawn > 25, `${drawn} drawn`);
});

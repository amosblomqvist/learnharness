import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-story-"));
process.env.LH_DATA_DIR = path.join(dir, "data");
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { chatStore } = await import("../src/store/chats.ts");
const { storyStore } = await import("../src/store/stories.ts");
const { createStoryService } = await import("../src/server/stories.ts");
const { writeStory } = await import("../src/agent/story-writer.ts");
const { resolveStoryWriterSpec } = await import("../src/core/settings-resolution.ts");
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(fn: () => boolean) {
	const end = Date.now() + 5000;
	while (!fn()) {
		assert(Date.now() < end, "timed out");
		await delay(5);
	}
}
const plan = JSON.stringify({ plan: { idea: "x" } });
const stageParts = [
	{
		id: "f",
		kind: "flow",
		nodes: [
			{ id: "a", text: "A", icon: "user" },
			{ id: "b", text: "B", icon: "server" },
		],
		links: [["a", "b"]],
	},
];
const scene = (title: string, say: string, extra: object = {}) => JSON.stringify({ title, say, moves: [], ...extra });
const lines = [
	plan,
	scene("One", "A {a}client asks the server. It waits.", { parts: stageParts, moves: [["a", "send", "f.a", "f.b", "GET"]] }),
	scene("Two", "The {b}server {c}answers.", {
		moves: [
			["b", "show", "f.nowhere"],
			["c", "focus", "f.a"],
		],
	}), // the bad move is dropped
	scene("Three", "Done."),
];

function fakeVoice(log: string[] = [], fail?: (words: string[]) => boolean) {
	return {
		async speak(words: string[], file: string, signal?: AbortSignal) {
			if (signal?.aborted) throw new Error("stopped");
			log.push(words.join(" "));
			await delay(2);
			if (fail?.(words)) throw new Error("The voice failed");
			fs.writeFileSync(file, "RIFF-fake");
			return { seconds: words.length * 0.25, words: words.map((_, i) => ({ start: i * 0.25, end: i * 0.25 + 0.2, confidence: 0.9 })) };
		},
		close() {},
	};
}

function setup(opts: { writer?: any; voice?: ReturnType<typeof fakeVoice>; ready?: boolean } = {}) {
	const chat = chatStore.createChat("Story chat");
	const delivered: any[] = [];
	const service = createStoryService({
		store: storyStore,
		chats: chatStore,
		engineFor: async () => ({ model: createFauxCore({}).getModel(), streamFn: createFauxCore({}).streamSimple, level: "low" }) as any,
		voice: opts.voice ?? fakeVoice(),
		voiceReady: () => opts.ready ?? true,
		writer: opts.writer ?? {
			write: async (c: any) => {
				for (const l of lines) {
					const say = /"say":("(?:[^"\\]|\\.)*")/.exec(l)?.[1];
					if (say) c.onSay(JSON.parse(say));
					c.onLine(l);
				}
				c.onUsage({ input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { total: 0 } });
			},
			repair: async () => assert.fail("nothing to repair"),
		},
		deliver: (s: any) => delivered.push(s),
	});
	const input = { title: "Caches", topic: "why caches go stale", why: "you asked", learner: "knows HTTP", action: "open" as const };
	return { chat, delivered, service, input };
}

async function drain(res: Response): Promise<{ id: string; event: string; data: any }[]> {
	const text = await res.text();
	return text
		.split("\n\n")
		.filter((b) => b.includes("event:"))
		.map((b) => ({
			id: /id: (\d+)/.exec(b)![1]!,
			event: /event: (\w+)/.exec(b)![1]!,
			data: JSON.parse(/data: (.*)/.exec(b)![1]!),
		}));
}

test("a story is made scene by scene, stored and streamed in order", async () => {
	const spoken: string[] = [];
	const { chat, service, input } = setup({ voice: fakeVoice(spoken) });
	const id = service.start(chat.id, input);
	assert.equal(service.get(id)!.status, "making");
	await service.settled(id);
	const story = service.get(id)!;
	assert.equal(story.status, "ready");
	assert.equal(story.scenes.length, 3);
	assert.ok(story.firstReady !== undefined && story.allReady !== undefined);
	// Voice calls: the narration is spoken once per scene, with numbers and marks as spoken words.
	assert.equal(spoken.length, 3);
	assert.equal(spoken[0], "A client asks the server. It waits.".replace("It waits.", "It waits."));
	// Bad move dropped, stage carried by the first scene only.
	assert.deepEqual(story.scenes[1]!.scene.moves, [["c", "focus", "f.a"]]);
	assert.equal(story.scenes[1]!.scene.parts, undefined);
	assert.equal(story.scenes[0]!.words.length, 7);
	assert.ok(story.scenes[0]!.length > 0.35);
	// The stream alone is enough: planned, three scenes, done; ids are the index.
	const events = await drain(service.events(id, -1)!);
	assert.deepEqual(
		events.map((e) => e.event),
		["planned", "scene", "scene", "scene", "done"],
	);
	assert.deepEqual(
		events.map((e) => e.id),
		["0", "1", "2", "3", "4"],
	);
	const resumed = await drain(service.events(id, 2)!);
	assert.deepEqual(
		resumed.map((e) => e.event),
		["scene", "done"],
	);
	// Sound is served, with ranges, and only for scenes that exist.
	const whole = service.audio(id, "0", null);
	assert.equal(whole.status, 200);
	const part = service.audio(id, "0", "bytes=0-3");
	assert.equal(part.status, 206);
	assert.equal(await part.text(), "RIFF");
	assert.equal(service.audio(id, "3", null).status, 404);
	assert.equal(service.audio(id, "../x", null).status, 404);
	assert.equal(service.audio("../../etc", "0", null).status, 404);
	// Usage is counted on the chat.
	assert.equal(chatStore.getChat(chat.id)!.turns!.at(-1)!.steps[0]!.inputTokens, 10);
	// The story replays from disk after the live state is gone.
	assert.equal(storyStore.scenes(id).length, 3);
});

test("the narration starts speaking before its line is complete", async () => {
	const order: string[] = [];
	const { chat, service, input } = setup({
		voice: {
			...fakeVoice(),
			speak: async (_w: string[], f: string) => (order.push("speak"), fs.writeFileSync(f, "x"), { seconds: 1, words: null }),
		} as any,
		writer: {
			write: async (c: any) => {
				c.onLine(plan);
				c.onSay("Early words here.");
				await delay(20);
				order.push("line");
				c.onLine(scene("One", "Early words here.", { parts: stageParts }));
			},
			repair: async () => assert.fail("no repair"),
		},
	});
	const id = service.start(chat.id, input);
	await service.settled(id);
	assert.deepEqual(order, ["speak", "line"]);
	const s = service.get(id)!;
	// Timing failed (words null): the words are estimated.
	assert.equal(s.scenes[0]!.words.length, 3);
	assert.ok(s.scenes[0]!.words[2]!.end > s.scenes[0]!.words[0]!.start);
});

test("a scene that cannot be drawn is written again once; a scene that still fails is left out", async () => {
	const repaired: string[][] = [];
	const { chat, service, input } = setup({
		writer: {
			write: async (c: any) => {
				c.onLine(plan);
				c.onLine(scene("One", "First scene.", { parts: stageParts }));
				c.onLine(scene("Broken", "Second {m}scene.", { moves: [], parts: [{ id: "x", kind: "table" }] }));
				c.onLine(scene("Hopeless", "Third scene.", { parts: [{ id: "y", kind: "nothing" }] }));
				c.onLine(scene("Four", "Fourth scene."));
			},
			repair: async (c: any) => {
				repaired.push(c.bad);
				if (c.raw.includes("Hopeless")) throw new Error("still broken");
				return { title: "Fixed", say: c.raw.includes("Broken") ? "Second {m}scene." : "x", moves: [] };
			},
		},
	});
	const id = service.start(chat.id, input);
	await service.settled(id);
	const s = service.get(id)!;
	assert.equal(repaired.length, 2);
	assert.deepEqual(
		s.scenes.map((x) => x.scene.title),
		["One", "Fixed", "Four"],
	);
	assert.equal(s.status, "ready");
});

test("a scene whose voice fails is left out and its stage is carried by the next one", async () => {
	const { chat, service, input } = setup({
		voice: fakeVoice([], (w) => w.includes("boom")),
		writer: {
			write: async (c: any) => {
				c.onLine(plan);
				c.onLine(scene("One", "Boom goes the stage.".replace("Boom", "boom"), { parts: stageParts }));
				c.onLine(scene("Two", "Calm scene."));
			},
			repair: async () => assert.fail("no repair"),
		},
	});
	const id = service.start(chat.id, input);
	await service.settled(id);
	const s = service.get(id)!;
	assert.deepEqual(
		s.scenes.map((x) => x.scene.title),
		["Two"],
	);
	assert.equal((s.scenes[0]!.scene.parts as any[])[0].id, "f");
});

test("a writer that fails tells the tutor at once; a later outcome is recorded but not told again", async () => {
	const { chat, delivered, service, input } = setup({
		writer: {
			write: async (c: any) => {
				c.onLine(plan);
				c.onLine(scene("One", "One scene.", { parts: stageParts }));
				throw new Error("upstream 500");
			},
			repair: async () => assert.fail("no repair"),
		},
	});
	const id = service.start(chat.id, input);
	await service.settled(id);
	const s = service.get(id)!;
	assert.equal(s.status, "failed");
	assert.equal(s.error, "upstream 500");
	assert.equal(s.scenes.length, 1);
	assert.equal(delivered.length, 1);
	assert.match(delivered[0].content, /could not be made: upstream 500/);
	assert.equal(delivered[0].customType, "story-outcome");
	assert.equal(delivered[0].id, `steer_story_${id}`);
	assert.equal(delivered[0].details.chatId, chat.id);
	assert.deepEqual(
		(await drain(service.events(id, -1)!)).map((e) => e.event),
		["planned", "scene", "failed"],
	);
	assert.equal(service.outcome(id, { outcome: "closed", scene: 0 }).recorded, true);
	assert.equal(delivered.length, 1);
});

test("no scene at all fails the story; an unready voice fails it with a reason", async () => {
	const none = setup({ writer: { write: async (c: any) => c.onLine(plan), repair: async () => assert.fail("x") } });
	const a = none.service.start(none.chat.id, none.input);
	await none.service.settled(a);
	assert.equal(none.service.get(a)!.error, "No scene could be made");
	const cold = setup({ ready: false });
	const b = cold.service.start(cold.chat.id, cold.input);
	await cold.service.settled(b);
	assert.equal(cold.service.get(b)!.status, "failed");
	assert.match(cold.delivered[0].content, /voice is not downloaded/);
});

test("closing a story while it is made stops it and wakes the tutor once, with the script so far", async () => {
	let gate!: () => void;
	const held = new Promise<void>((r) => (gate = r));
	let aborted = false;
	const { chat, delivered, service, input } = setup({
		writer: {
			write: async (c: any) => {
				c.signal.addEventListener("abort", () => (aborted = true));
				c.onLine(plan);
				c.onLine(scene("One", "The first scene.", { parts: stageParts }));
				c.onLine(scene("Two", "The second scene."));
				await held;
			},
			repair: async () => assert.fail("no repair"),
		},
	});
	const id = service.start(chat.id, input);
	await until(() => service.get(id)!.scenes.length === 2);
	assert.deepEqual(service.outcome(id, { outcome: "closed", scene: 0 }), { status: 200, recorded: true });
	assert.equal(aborted, true);
	assert.deepEqual(service.outcome(id, { outcome: "finished", scene: 1 }), { status: 200, recorded: false });
	// Told while the writer winds down: what is saved last still says so.
	service.delivered(delivered[0]);
	gate();
	await service.settled(id);
	assert.deepEqual(service.pendingSteers(chat.id), []);
	const s = service.get(id)!;
	assert.equal(s.status, "stopped");
	assert.equal(s.outcome, "closed");
	assert.equal(delivered.length, 1);
	assert.match(delivered[0].content, /closed the story "Caches" after scene 1 of 2/);
	assert.match(delivered[0].content, /1\. One: The first scene\./);
	assert.match(delivered[0].content, /did not see: Two/);
	assert.deepEqual(
		(await drain(service.events(id, -1)!)).map((e) => e.event),
		["planned", "scene", "scene", "done"],
	);
	assert.equal(service.outcome("story_nope", { outcome: "closed", scene: 0 }).status, 404);
});

test("skipped and finished outcomes each wake the tutor", async () => {
	const a = setup();
	const x = a.service.start(a.chat.id, a.input);
	a.service.outcome(x, { outcome: "skipped", scene: 0 });
	assert.match(a.delivered[0].content, /skipped the story/);
	await a.service.settled(x);
	assert.equal(a.service.get(x)!.status, "stopped");
	const b = setup();
	const y = b.service.start(b.chat.id, b.input);
	await b.service.settled(y);
	b.service.outcome(y, { outcome: "finished", scene: 2 });
	assert.match(b.delivered[0].content, /to the end/);
	assert.match(b.delivered[0].content, /Continue with one question/);
	assert.equal(b.service.get(y)!.status, "ready");
});

test("a restart leaves stories stopped with their scenes; owed notes are found and acknowledged", async () => {
	const { chat, service } = setup();
	const id = "story_restart_1";
	storyStore.write({
		id,
		chatId: chat.id,
		title: "Old",
		why: "",
		action: "open",
		status: "making",
		createdAt: "now",
		planned: true,
		sound: "wav",
	});
	fs.writeFileSync(storyStore.soundPath(id, 0, "wav"), "x");
	storyStore.appendScene(id, { scene: { title: "One", say: "Hello.", moves: [] }, words: [], length: 1 });
	const s = service.get(id)!;
	assert.equal(s.status, "stopped");
	assert.equal(s.scenes.length, 1);
	assert.equal(storyStore.read(id)!.status, "stopped");
	assert.deepEqual(
		(await drain(service.events(id, -1)!)).map((e) => e.event),
		["planned", "scene", "done"],
	);
	assert.deepEqual(service.pendingSteers(chat.id), []);
	service.outcome(id, { outcome: "closed", scene: 0 });
	const owed = service.pendingSteers(chat.id);
	assert.equal(owed.length, 1);
	assert.match(owed[0]!.content, /closed the story "Old"/);
	service.delivered(owed[0]!);
	assert.deepEqual(service.pendingSteers(chat.id), []);
});

test("a position gives the script only for a story of that chat", async () => {
	const { chat, service, input } = setup();
	const id = service.start(chat.id, input);
	await service.settled(id);
	const ctx = service.contextFor(chat.id, { id, scene: 1 })!;
	assert.match(ctx.script, /scene 2 of 3/);
	assert.equal(service.contextFor("chat_other", { id, scene: 1 }), undefined);
	assert.equal(service.contextFor(chat.id, { id: "../x", scene: 0 }), undefined);
});

test("deleting a chat's stories removes their files and stops the making", async () => {
	let gate!: () => void;
	const held = new Promise<void>((r) => (gate = r));
	const { chat, service, input } = setup({
		writer: {
			write: async (c: any) => {
				c.onLine(plan);
				c.onLine(scene("One", "The first scene.", { parts: stageParts }));
				await held;
			},
			repair: async () => assert.fail("no repair"),
		},
	});
	const id = service.start(chat.id, input);
	await until(() => service.get(id)!.scenes.length === 1);
	service.deleteForChat(chat.id);
	gate();
	await service.settled(id);
	assert.equal(fs.existsSync(storyStore.folder(id)), false);
	assert.equal(service.get(id), null);
	assert.throws(() => storyStore.folder("../x"), /Invalid story id/);
});

test("the writer streams lines and hands over each narration as soon as it is whole", async () => {
	const faux = createFauxCore({ tokensPerSecond: 4000 });
	const text = [plan, scene("One", "Hello {a}there.", { parts: stageParts }), scene("Two", "Bye now.")].join("\n");
	faux.appendResponses([fauxAssistantMessage(text)]);
	const seen: string[] = [];
	const usage: unknown[] = [];
	await writeStory({
		engine: { model: faux.getModel(), streamFn: faux.streamSimple, level: "low" } as any,
		chatId: "chat_x",
		signal: new AbortController().signal,
		onUsage: (u) => usage.push(u),
		brief: { title: "T", topic: "topic", learner: "l", facts: "fact" },
		onSay: (say) => seen.push("say:" + say),
		onLine: (line) => seen.push("line:" + (JSON.parse(line).title ?? "plan")),
	});
	assert.equal(seen.filter((s) => s.startsWith("line:")).join(), "line:plan,line:One,line:Two");
	assert.ok(seen.indexOf("say:Hello {a}there.") < seen.indexOf("line:One"));
	assert.ok(seen.indexOf("say:Bye now.") < seen.indexOf("line:Two"));
	assert.equal(usage.length, 1);
});

test("the writer's model is the chat's, at low thinking, unless its own setting says otherwise", () => {
	const record = { models: { strong: { model: { provider: "p", id: "big" }, thinkingLevel: "high" } } } as any;
	assert.deepEqual(resolveStoryWriterSpec(undefined, record), { provider: "p", id: "big", thinkingLevel: "low" });
	assert.deepEqual(resolveStoryWriterSpec({ model: { provider: "q", id: "chat" } } as any, record), {
		provider: "q",
		id: "chat",
		thinkingLevel: "low",
	});
	const own = { ...record, agent: { models: { storyWriter: { model: { provider: "r", id: "w" }, thinkingLevel: "medium" } } } };
	assert.deepEqual(resolveStoryWriterSpec(undefined, own), { provider: "r", id: "w", thinkingLevel: "medium" });
	assert.equal(resolveStoryWriterSpec(undefined, null), null);
});

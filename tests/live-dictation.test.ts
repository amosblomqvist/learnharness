import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { forgetLive, isDictationRewrite, joinDictation, liveSession, settleLive, writeLive } from "../components/live-dictation.ts";
import type { LivePiece, LiveText } from "../src/core/local-stt.ts";

/** A draft, written to the way every text field in the app does it. */
function draft(value = "") {
	const field = { value, append: (text: string) => { field.value = joinDictation(field.value, text); } };
	return field;
}
afterEach(forgetLive);

describe("live text in a draft", () => {
	it("rewrites the unfinished sentence in place and keeps finished ones", () => {
		const box = draft("Note:");
		writeLive(box.append, "The mirror", 0);
		assert.equal(box.value, "Note: The mirror");
		writeLive(box.append, "The mirrored cat sat", 0);
		assert.equal(box.value, "Note: The mirrored cat sat");
		writeLive(box.append, "The mirrored cat sat down. Then", 26);
		writeLive(box.append, "The mirrored cat sat down. When it", 26);
		assert.equal(box.value, "Note: The mirrored cat sat down. When it");
		settleLive(box.append, "The mirrored cat sat down. When it woke, it left.");
		assert.equal(box.value, "Note: The mirrored cat sat down. When it woke, it left.");
		box.append("Next recording.");
		assert.equal(box.value, "Note: The mirrored cat sat down. When it woke, it left. Next recording.");
	});

	it("works around what the learner types before and after it", () => {
		const box = draft();
		writeLive(box.append, "one two", 0);
		box.value = `Typed first. ${box.value} (typed after)`;
		writeLive(box.append, "one two three.", 0);
		assert.equal(box.value, "Typed first. one two three. (typed after)");
	});

	it("leaves a sentence the learner is editing alone, and loses no later speech", () => {
		const box = draft();
		writeLive(box.append, "I like red", 0);
		box.value = "I like blue";
		writeLive(box.append, "I like red apples", 0);
		assert.equal(box.value, "I like blue", "no rewrite over an edit");
		writeLive(box.append, "I like red apples. And", 18);
		assert.equal(box.value, "I like blue I like red apples. And");
		settleLive(box.append, "I like red apples. And pears.");
		assert.equal(box.value, "I like blue I like red apples. And pears.");
	});

	it("continues after the draft was cleared, without a stray space", () => {
		const box = draft();
		writeLive(box.append, "First sentence.", 15);
		box.value = "";
		writeLive(box.append, "First sentence. Second", 15);
		assert.equal(box.value, "Second");
		settleLive(box.append, "First sentence. Second one.");
		assert.equal(box.value, "Second one.");
	});

	it("removes everything it wrote on cancel, and only that", () => {
		const box = draft("Mine.");
		writeLive(box.append, "Heard this. And", 11);
		settleLive(box.append, "");
		assert.equal(box.value.trimEnd(), "Mine.");
	});

	it("replaces the live text when the whole recording is transcribed again", () => {
		const box = draft("Mine.");
		writeLive(box.append, "Hurd this. And", 10);
		settleLive(box.append, "Heard this. And that.");
		assert.equal(box.value, "Mine. Heard this. And that.");
	});

	it("tells an editor which changes are rewrites, so undo treats the dictation as one step", () => {
		const box = draft("a");
		writeLive(box.append, "b", 0);
		assert.equal(isDictationRewrite("a", "a b"), false, "the first words are an ordinary append");
		writeLive(box.append, "bc", 0);
		assert.equal(isDictationRewrite("a b", "a bc"), true);
		assert.equal(isDictationRewrite("a b", "something else"), false);
	});
});

describe("live session", () => {
	const frame = (length: number) => new Int16Array(length).fill(1);
	const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
	function fixture() {
		const pieces: (LivePiece & { samples: number })[] = [];
		const answers: { resolve(text: LiveText): void; reject(error: Error): void }[] = [];
		const shown: LiveText[] = [];
		const whole = { frames: 0, finished: 0, cancelled: 0, answer: Promise.withResolvers<string>() };
		const session = liveSession((pcm, piece) => {
			pieces.push({ ...piece, samples: pcm.length });
			return new Promise((resolve, reject) => { answers.push({ resolve, reject }); });
		}, (text) => { shown.push(text); }, {
			result: whole.answer.promise, connect() {}, push() { whole.frames++; }, finish() { whole.finished++; }, cancel() { whole.cancelled++; },
		});
		return { session, pieces, answers, shown, whole };
	}

	it("sends one piece at a time, in order, and the rest on Stop", async () => {
		const { session, pieces, answers, shown, whole } = fixture();
		session.push(frame(2048)); session.push(frame(2048));
		assert.equal(pieces.length, 0, "too short to send yet");
		session.push(frame(2048));
		session.push(frame(6000)); session.push(frame(6000));
		assert.equal(pieces.length, 1, "waits for the answer");
		answers[0]!.resolve({ text: "a", settled: 0 }); await tick();
		session.push(frame(10));
		session.finish();
		answers[1]!.resolve({ text: "a b", settled: 0 }); await tick();
		answers[2]!.resolve({ text: "a b c.", settled: 6 });
		assert.equal(await session.result, "a b c.");
		assert.deepEqual(pieces.map(({ offset, samples, last }) => [offset, samples, last]), [[0, 6144, false], [6144, 12000, false], [18144, 10, true]]);
		assert.equal(new Set(pieces.map(({ id }) => id)).size, 1);
		assert.deepEqual(shown.map(({ text }) => text), ["a", "a b"]);
		assert.equal(whole.finished, 0);
	});

	it("transcribes the whole recording after Stop when the live run breaks", async () => {
		for (const during of ["speech", "stop"] as const) {
			const { session, pieces, answers, whole } = fixture();
			session.push(frame(6000));
			if (during === "speech") { answers[0]!.reject(new Error("crashed")); await tick(); session.push(frame(6000)); session.finish(); }
			else { session.finish(); answers[0]!.reject(new Error("crashed")); await tick(); }
			whole.answer.resolve("everything");
			assert.equal(await session.result, "everything");
			assert.equal(pieces.length, 1, "no more live pieces");
			assert.equal(whole.frames, during === "speech" ? 2 : 1, "it kept every frame");
			assert.equal(whole.finished, 1);
		}
	});

	it("cancel shows nothing more", async () => {
		const { session, answers, shown, whole } = fixture();
		session.push(frame(6000));
		session.cancel();
		answers[0]!.resolve({ text: "late", settled: 0 }); await tick();
		assert.equal(await session.result, "");
		assert.deepEqual(shown, []);
		assert.equal(whole.cancelled, 1);
	});
});

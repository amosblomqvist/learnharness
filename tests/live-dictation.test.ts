import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinDictation, liveDraft, liveDraftWriting, livePieces, type Dictated } from "../components/live-dictation.ts";
import type { LivePiece, LiveText } from "../src/core/local-stt.ts";

/** A draft, written to the way every text field in the app does it. */
function draft(value = "") {
	const box = { value, append: (text: Dictated) => { box.value = joinDictation(box.value, text); } };
	return Object.assign(box, { live: liveDraft(box.append) });
}

describe("live text in a draft", () => {
	it("rewrites the unfinished sentence in place and keeps finished ones", () => {
		const box = draft("Note:");
		box.live.write("The mirror", 0);
		assert.equal(box.value, "Note: The mirror");
		box.live.write("The mirrored cat sat", 0);
		assert.equal(box.value, "Note: The mirrored cat sat");
		box.live.write("The mirrored cat sat down. Then", 26);
		box.live.write("The mirrored cat sat down. When it", 26);
		assert.equal(box.value, "Note: The mirrored cat sat down. When it");
		const whole = "The mirrored cat sat down. When it woke, it left.";
		box.live.write(whole, whole.length);
		assert.equal(box.value, `Note: ${whole}`);
		box.append("Next recording.");
		assert.equal(box.value, `Note: ${whole} Next recording.`);
	});

	it("never touches typed words that look like the spoken ones", () => {
		const after = draft();
		after.live.write("at", 0);
		after.value = "at cat";
		after.live.write("atom", 0);
		assert.equal(after.value, "atom cat");
		const joined = draft();
		joined.live.write("at", 0);
		joined.value = "atcat";
		joined.live.write("atom", 0);
		assert.equal(joined.value, "atcat", "typed onto the word itself: theirs now");
		const before = draft();
		before.live.write("at", 0);
		before.value = "cat at";
		before.live.write("atom", 0);
		assert.equal(before.value, "cat atom");
	});

	it("leaves another append, such as a dropped file, next to the spoken words", () => {
		const box = draft();
		box.live.write("hello world", 0);
		box.append("`/tmp/notes.md`");
		assert.equal(box.value, "hello world `/tmp/notes.md`");
		box.live.write("Hello world, again.", 19);
		assert.equal(box.value, "Hello world, again. `/tmp/notes.md`");
	});

	it("follows edits on both sides, made while the learner is silent", () => {
		const box = draft();
		box.live.write("one two", 0);
		box.value = `Typed first. ${box.value}`;
		box.live.write("one two", 0);
		box.value = `${box.value} (typed after)`;
		box.live.write("one two three.", 0);
		assert.equal(box.value, "Typed first. one two three. (typed after)");
	});

	it("keeps the learner's version of an unfinished sentence, then adds what came after it", () => {
		const box = draft();
		box.live.write("I like red", 0);
		box.value = "I like blue";
		box.live.write("I like red apples", 0);
		assert.equal(box.value, "I like blue");
		box.live.write("I like red, apples. And", 19);
		assert.equal(box.value, "I like blue apples. And");
		box.live.write("I like red, apples. And pears.", 30);
		assert.equal(box.value, "I like blue apples. And pears.");
	});

	it("adds the whole sentence if the engine has since heard the changed words differently", () => {
		for (const [seen, said] of [["I like red", "I liked bread."], ["I like red", "I like redder ones."]] as const) {
			const box = draft();
			box.live.write(seen, 0);
			box.value = "Mine";
			box.live.write(said, said.length);
			assert.equal(box.value, `Mine ${said}`);
		}
	});

	it("continues after the draft was cleared, without a stray space or earlier speech", () => {
		const box = draft();
		box.live.write("First sentence.", 15);
		box.value = "";
		box.live.write("First sentence. Second", 15);
		assert.equal(box.value, "Second");
		box.live.write("First sentence. Second one.", 27);
		assert.equal(box.value, "Second one.");
	});

	it("does not repeat a finished sentence the learner corrected", () => {
		const box = draft();
		box.live.write("First sentnce. Second", 14);
		box.value = "First sentence. Second";
		box.live.write("First sentnce. Second one.", 26);
		assert.equal(box.value, "First sentence. Second one.");
	});

	it("cancel restores the draft exactly, whatever was finished, cleared or edited", () => {
		for (const before of ["Mine.", "Mine. ", "Mine.\n", ""]) {
			const box = draft(before);
			box.live.write("Heard this. And", 11);
			box.live.cancel();
			assert.equal(box.value, before);
			assert.equal(box.live.cancelled, true);
		}
		const cleared = draft();
		cleared.live.write("First sentence.", 15);
		cleared.value = "";
		cleared.live.write("First sentence. Second", 15);
		cleared.live.cancel();
		assert.equal(cleared.value, "");
		const edited = draft("Mine.");
		edited.live.write("One. Two", 4);
		edited.value = "Mine. Won. Two";
		edited.live.cancel();
		assert.equal(edited.value, "Mine. Won.", "the learner's correction is theirs");
	});

	it("settle keeps finished sentences and drops the guess", () => {
		const box = draft("Mine.");
		box.live.write("Heard this. And th", 11);
		box.live.settle();
		assert.equal(box.value, "Mine. Heard this.");
	});

	it("names itself to the editor during its own change only", () => {
		const seen: unknown[] = [];
		const live = liveDraft((text) => { seen.push(liveDraftWriting()); joinDictation("", text); });
		live.write("a", 0);
		assert.deepEqual([seen.length, seen[0] === live, liveDraftWriting()], [1, true, null]);
		const broken = liveDraft(() => { throw new Error("field gone"); });
		assert.throws(() => broken.write("a", 0), /field gone/);
		assert.equal(liveDraftWriting(), null);
	});
});

describe("live pieces", () => {
	const frame = (length: number) => new Int16Array(length).fill(1);
	const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
	function fixture() {
		const pieces: (LivePiece & { samples: number })[] = [];
		const answers: PromiseWithResolvers<LiveText>[] = [];
		const shown: string[] = [];
		const live = livePieces((pcm, piece) => {
			pieces.push({ ...piece, samples: pcm.length });
			answers.push(Promise.withResolvers());
			return answers.at(-1)!.promise;
		}, ({ text }) => { shown.push(text); });
		return { live, pieces, answers, shown };
	}

	it("sends one piece at a time, in order, and the rest on Stop", async () => {
		const { live, pieces, answers, shown } = fixture();
		live.push(frame(2048)); live.push(frame(2048));
		assert.equal(pieces.length, 0, "too short to send yet");
		live.push(frame(2048));
		live.push(frame(6000)); live.push(frame(6000));
		assert.equal(pieces.length, 1, "waits for the answer");
		answers[0]!.resolve({ text: "a", settled: 0, until: 0 }); await tick();
		live.push(frame(10));
		const finished = live.finish();
		answers[1]!.resolve({ text: "a b", settled: 0, until: 0 }); await tick();
		answers[2]!.resolve({ text: "a b c.", settled: 6, until: 18_000 });
		assert.deepEqual(await finished, { text: "a b c." });
		assert.deepEqual(pieces.map(({ offset, samples, last }) => [offset, samples, last]), [[0, 6144, false], [6144, 12000, false], [18144, 10, true]]);
		assert.equal(new Set(pieces.map(({ id }) => id)).size, 1);
		assert.deepEqual(shown, ["a", "a b"]);
	});

	it("when it breaks, returns the finished sentences and where they end", async () => {
		for (const during of ["speech", "stop"] as const) {
			const { live, pieces, answers } = fixture();
			live.push(frame(6000));
			answers[0]!.resolve({ text: "One. Tw", settled: 4, until: 3000 }); await tick();
			live.push(frame(6000));
			let finished;
			if (during === "stop") finished = live.finish();
			answers[1]!.reject(new Error("crashed")); await tick();
			live.push(frame(6000));
			finished ??= live.finish();
			assert.deepEqual(await finished, { text: "One.", from: 3000 });
			assert.equal(pieces.length, 2, "no more live pieces");
		}
	});
});

import type { LivePiece, LiveText } from "@/src/core";
import type { DictationSession } from "./dictation-engines";

/* Text that appears while the learner is still speaking. The engine rewrites
 * its unfinished sentence as it hears more, so the draft holds text that is
 * replaced in place, next to whatever the learner types meanwhile. */

type Append = (text: string) => void | Promise<void>;

// One recording runs at a time in a window; this is what it has written.
let written = "";
/** Everything before this index in `written` is final. */
let settled = 0;
let settling = false;
let rewrite: { from: string; to: string } | null = null;

/** Joins dictated text to a draft. During a live recording `text` replaces
 * the unfinished sentence, wherever it now is in the draft. */
export function joinDictation(current: string, text: string): string {
	if (!written) {
		rewrite = null;
		return current ? current.replace(/\s+$/, "") + " " + text : text;
	}
	// The space before the sentence belongs to the draft, which may have been
	// cleared since.
	const unfinished = written.slice(settled).trimStart();
	const at = unfinished ? current.lastIndexOf(unfinished) : current.length;
	if (unfinished || !current || /\s$/.test(current)) text = text.trimStart();
	// The learner edited that sentence: their version stays, and only speech
	// that has become final since is added. Repeating a few words beats losing them.
	const to = at < 0 ? (settling ? `${current} ${text}` : current) : current.slice(0, at) + text + current.slice(at + unfinished.length);
	rewrite = { from: current, to };
	return to;
}

/** A live rewrite is not an edit to undo on its own: undo removes the dictation. */
export function isDictationRewrite(from: string, to: string): boolean {
	return rewrite?.from === from && rewrite.to === to;
}

/** Shows the recording's text so far; the part before `final` no longer changes. */
export function writeLive(append: Append, text: string, final: number): void | Promise<void> {
	let result: void | Promise<void> = undefined;
	if (text !== written) {
		settling = final > settled;
		result = append(text.slice(settled));
	}
	written = text;
	settled = final;
	return result;
}

/** Ends the recording with its whole final text; "" removes what it wrote. */
export function settleLive(append: Append, text: string): void | Promise<void> {
	if (!written) return text ? append(text) : undefined;
	// A recording transcribed again after a live failure differs throughout.
	if (!text.startsWith(written.slice(0, settled))) settled = 0;
	const result = writeLive(append, text, text.length);
	forgetLive();
	return result;
}

/** Leaves the words in the draft as they are, as ordinary text. */
export function forgetLive(): void {
	written = "";
	settled = 0;
}

/** The engine works in steps of about a third of a second. */
const MIN_PIECE = 5_000;

/** Sends the recording while it is made, one request at a time, so a slow
 * machine gets fewer, longer pieces. `whole` keeps all of it and transcribes
 * it after Stop if the live run breaks. */
export function liveSession(send: (pcm: Int16Array, piece: LivePiece, signal: AbortSignal) => Promise<LiveText>,
	show: (text: LiveText) => void, whole: DictationSession): DictationSession {
	const id = crypto.randomUUID();
	const controller = new AbortController();
	let resolve!: (text: string) => void;
	let reject!: (error: unknown) => void;
	const result = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
	let waiting: Int16Array[] = [];
	let count = 0;
	let offset = 0;
	let state: "live" | "finishing" | "broken" = "live";
	let sending = false;

	function transcribeWhole() {
		whole.result.then(resolve, reject);
		whole.finish();
	}
	async function pump() {
		if (sending) return;
		sending = true;
		try {
			while (!controller.signal.aborted && (state === "finishing" || count >= MIN_PIECE)) {
				const last = state === "finishing";
				const pcm = new Int16Array(count);
				let at = 0;
				for (const frame of waiting) { pcm.set(frame, at); at += frame.length; }
				waiting = [];
				count = 0;
				const text = await send(pcm, { id, offset, last }, controller.signal);
				offset += pcm.length;
				if (last) { resolve(text.text); return; }
				if (!controller.signal.aborted) show(text);
			}
		} catch {
			if (controller.signal.aborted) return;
			const stopped = state === "finishing";
			state = "broken";
			waiting = [];
			if (stopped) transcribeWhole();
		} finally {
			sending = false;
		}
	}
	return {
		result,
		connect: whole.connect,
		push(frame) {
			if (state === "finishing") return;
			whole.push(frame);
			if (state === "broken") return;
			waiting.push(frame);
			count += frame.length;
			void pump();
		},
		finish() {
			if (state === "broken") { transcribeWhole(); return; }
			state = "finishing";
			void pump();
		},
		cancel() { controller.abort(); whole.cancel(); resolve(""); },
	};
}

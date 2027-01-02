import { flushSync } from "react-dom";
import type { LivePiece, LiveText } from "@/src/core";

/* Text that appears while the learner is still speaking. The engine rewrites
 * its unfinished sentence as it hears more, so a recording replaces its own
 * words in the draft, next to whatever the learner types meanwhile. */

/** Words to add at the end of a draft, or a recording's change to the draft. */
export type Dictated = string | ((draft: string) => string);

export function joinDictation(current: string, text: Dictated): string {
	if (typeof text === "function") return text(current);
	return current ? current.replace(/\s+$/, "") + " " + text : text;
}

type Span = { start: number; end: number };
export interface LiveDraft {
	/** Shows the recording's text so far; the part before `final` no longer changes. */
	write(text: string, final: number): void;
	/** Keeps the finished sentences only: the rest was a guess. */
	settle(): void;
	/** Takes back everything the recording wrote, except what the learner changed. */
	cancel(): void;
	readonly cancelled: boolean;
}

let writing: LiveDraft | null = null;
/** The recording whose change an editor is being given right now. */
export function liveDraftWriting(): LiveDraft | null { return writing; }

const WORD = /[\p{L}\p{N}]/u;
/** What `said` adds to the words the learner saw before changing them. If the
 * engine has since heard those differently it is all of `said`: repeating a few
 * words beats losing them. */
function saidSince(seen: string, said: string): string {
	let at = 0;
	for (const char of seen.toLowerCase()) {
		if (!WORD.test(char)) continue;
		while (at < said.length && !WORD.test(said[at]!)) at++;
		if (said[at]?.toLowerCase() !== char) return said;
		at++;
	}
	const rest = said.slice(at);
	return /^[\p{L}\p{N}\p{M}]/u.test(rest) ? said : rest.replace(/^[^\p{L}\p{N}]+/u, "");
}

/** One recording's text in one draft. It knows its words by position: each
 * change compares the draft with how this recording last left it. */
export function liveDraft(append: (text: Dictated) => void): LiveDraft {
	let draft = "";
	let finished: Span[] = [];
	let open: Span | null = null;
	/** The unfinished sentence as it was when the learner changed it. */
	let changed: string | null = null;
	let shown = "";
	let settled = 0;

	/** Where a span is now, or null once the learner has changed it. */
	function find({ start, end }: Span, current: string): Span | null {
		const next = current.charAt(end);
		// Letters typed straight onto its last word are a change to that word.
		if (current.startsWith(draft.slice(0, end))) return next === draft.charAt(end) || !/\S/.test(next) ? { start, end } : null;
		const moved = current.length - draft.length;
		return current.endsWith(draft.slice(start)) ? { start: start + moved, end: end + moved } : null;
	}
	function locate(current: string) {
		finished = finished.map((span) => find(span, current)).filter((span) => span !== null);
		const now = open && find(open, current);
		if (open && !now) changed = shown.slice(settled);
		open = now;
		draft = current;
	}
	function change(edit: () => void) {
		writing = live;
		// The editor must see each change while `writing` names this recording.
		try { flushSync(() => append((current) => { locate(current); edit(); return draft; })); }
		finally { writing = null; }
	}

	const live = {
		cancelled: false,
		write(text: string, final: number) {
			// The same text again still looks for edits, so they are found one at a time.
			if (!text && !shown) return;
			change(() => {
				let done = text.slice(settled, final);
				let rest = text.slice(final);
				if (changed !== null) {
					// Their version stays until the sentence is over.
					if (!done) { shown = text; return; }
					done = saidSince(changed, done);
					changed = null;
				}
				const { start, end } = open ?? { start: draft.length, end: draft.length };
				const before = draft.slice(0, start);
				if (!finished.some((span) => span.end === start)) {
					const spaced = (words: string) => words.trim() && (/\S$/.test(before) ? " " : "") + words.trimStart();
					if (done) done = spaced(done); else rest = spaced(rest);
				}
				const middle = start + done.length;
				if (done) finished.push({ start, end: middle });
				open = rest ? { start: middle, end: middle + rest.length } : null;
				draft = before + done + rest + draft.slice(end);
				shown = text;
				settled = final;
			});
		},
		settle() { live.write(shown.slice(0, settled), settled); },
		cancel() {
			if (!shown) return;
			live.cancelled = true;
			change(() => {
				for (const { start, end } of [...finished, ...(open ? [open] : [])].sort((a, b) => b.start - a.start)) draft = draft.slice(0, start) + draft.slice(end);
				finished = [];
				open = null;
			});
		},
	};
	return live;
}

/** The engine works in steps of about a third of a second. */
const MIN_PIECE = 5_000;

/** Sends a recording while it is made, one request at a time, so a slow
 * machine gets fewer, longer pieces. */
export function livePieces(send: (pcm: Int16Array, piece: LivePiece) => Promise<LiveText>, show: (text: LiveText) => void) {
	const id = crypto.randomUUID();
	let heard: LiveText = { text: "", settled: 0, until: 0 };
	let waiting: Int16Array[] = [];
	let count = 0;
	let offset = 0;
	let sending: Promise<void> | null = null;
	let finishing = false;
	let broken = false;

	async function piece(last: boolean) {
		const pcm = new Int16Array(count);
		let at = 0;
		for (const frame of waiting) { pcm.set(frame, at); at += frame.length; }
		waiting = [];
		count = 0;
		try {
			heard = await send(pcm, { id, offset, last });
			offset += pcm.length;
			if (!last) show(heard);
		} catch {
			broken = true;
			waiting = [];
		}
	}
	function pump() {
		if (sending || finishing || broken || count < MIN_PIECE) return;
		sending = piece(false).finally(() => { sending = null; pump(); });
	}
	return {
		push(frame: Int16Array) {
			if (broken) return;
			waiting.push(frame);
			count += frame.length;
			pump();
		},
		/** The whole text, or if the live run broke, its finished sentences and
		 * the sample `from` which the recording still has to be transcribed. */
		async finish(): Promise<{ text: string; from?: number }> {
			finishing = true;
			await sending;
			if (!broken) await piece(true);
			return broken ? { text: heard.text.slice(0, heard.settled), from: heard.until } : { text: heard.text };
		},
	};
}

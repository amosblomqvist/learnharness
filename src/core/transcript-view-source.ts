import type { LhMessage } from "./native-messages.ts";
import type { LhViewMessage, LhViewPart } from "./view.ts";

/** Private projection bookkeeping. It never follows projected objects across
 * a detached session view, a serialization boundary, or the plugin SDK. */
interface TranscriptViewSource {
	readonly message: LhMessage;
	readonly messageIndex: number;
	readonly contentIndex?: number;
}
const sources = new WeakMap<LhViewMessage | LhViewPart, TranscriptViewSource>();
const provisional = new WeakMap<LhMessage, number>();
let provisionalSerial = 0;

export function provisionalTranscriptSource(message: LhMessage): number {
	let generation = provisional.get(message);
	if (generation === undefined) {
		generation = ++provisionalSerial;
		provisional.set(message, generation);
	}
	return generation;
}

/** A start/end update replaces bytes, not the live occurrence. Only the
 * session model, which owns the wire slot, may carry its generation forward. */
export function continueTranscriptSource(previous: LhMessage, update: LhMessage) {
	provisional.set(update, provisionalTranscriptSource(previous));
}

export function transcriptViewSource(view: LhViewMessage | LhViewPart) {
	return sources.get(view);
}

export function withTranscriptViewSource<T extends LhViewMessage | LhViewPart>(view: T, message: LhMessage, messageIndex: number, contentIndex?: number): T {
	sources.set(view, { message, messageIndex, contentIndex });
	return view;
}

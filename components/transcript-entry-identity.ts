import { provisionalTranscriptSource, transcriptViewSource, type LhMessage, type LhViewMessage, type LhViewPart } from "@/src/core";

let viewGeneration = 0;

/** Built once per canonical base, not once per stream update or button. A
 * stable history ID addresses a native occurrence, never an assistant group,
 * provider call ID, rendered ordinal, or content fingerprint. */
export function transcriptEntryIdentity(canonical: readonly LhMessage[]) {
	const unique = new Map<string, boolean>();
	for (const { id } of canonical) if (id) unique.set(id, !unique.has(id));
	const generation = ++viewGeneration;
	return {
		entry(view: LhViewMessage | LhViewPart, facet: string): string | undefined {
			const source = transcriptViewSource(view);
			if (!source) return;
			const { message, messageIndex, contentIndex } = source;
			if (canonical[messageIndex] === message) {
				return unique.get(message.id) === true
					? JSON.stringify(["entry", message.id, contentIndex ?? null, facet])
					: JSON.stringify(["legacy", generation, messageIndex, contentIndex ?? null, facet]);
			}
			return JSON.stringify(["view", provisionalTranscriptSource(message), messageIndex, contentIndex ?? null, facet]);
		},
		group(view: LhViewMessage, index: number): string {
			const source = transcriptViewSource(view);
			const saved = source && canonical[source.messageIndex] === source.message && unique.get(source.message.id) === true;
			return JSON.stringify(["group", view.id, saved ? null : source?.messageIndex ?? index]);
		},
		part(view: LhViewPart): string | undefined {
			const source = transcriptViewSource(view);
			if (!source) return;
			const { message, messageIndex, contentIndex } = source;
			const saved = canonical[messageIndex] === message && unique.get(message.id) === true;
			return JSON.stringify([message.id, saved ? null : messageIndex, contentIndex ?? null]);
		},
	};
}

import { provisionalTranscriptSource, transcriptViewSource, type DemoResult, type LhMessage, type LhViewMessage, type LhViewPart, type SteerDetails } from "@/src/core";

let viewGeneration = 0;

export function isPlayableDemoSteer(message: LhMessage): boolean {
	if (message.role !== "custom" || message.customType !== "subagent-steer" || !message.id) return false;
	const details = message.details as Partial<SteerDetails> | undefined;
	const result = details?.result as DemoResult | undefined;
	return details?.kind === "demo" && typeof result?.title === "string" && typeof result.html === "string" && result.html.length > 0;
}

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
			// The server assigns a demo's marker ID before it reaches either the
			// stream or the record. Keep the React owner of its iframe across that
			// handoff without promoting provisional plugin actions to saved IDs.
			if (source && unique.get(source.message.id) !== false && isPlayableDemoSteer(source.message)) {
				return JSON.stringify(["demo", source.message.id]);
			}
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

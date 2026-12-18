import { Fragment, type ReactNode } from "react";
import { TranscriptRule } from "./transcript-entry";

export type TranscriptEntryKind = "prose" | "work" | "block" | "learner" | "cut" | "attached" | "transient" | "anchor";

type VisibleKind = Exclude<TranscriptEntryKind, "anchor" | "attached">;

export function isVisibleTranscriptEntry({ kind }: Pick<TranscriptEntry, "kind">) {
	return kind !== "anchor" && kind !== "attached";
}

export interface TranscriptEntry {
	key: string | number;
	kind: TranscriptEntryKind;
	node: ReactNode;
}

export interface TranscriptGroup {
	key: string;
	entries: readonly TranscriptEntry[];
	wrap?: (entries: ReactNode, visible: boolean) => ReactNode;
}

/** Own the seam between visible entries, regardless of provider steps or
 * message containers. A named cut supplies its own whole seam. Plain rules
 * end one run of tutor prose before the next kind of entry, never going into
 * tutor prose. Temporary working cues get space without committing a rule. */
export function renderTranscriptFlow(groups: readonly TranscriptGroup[]) {
	let previous: VisibleKind | undefined;
	let previousCommitted: Exclude<VisibleKind, "transient"> | undefined;
	return groups.map(({ key, entries, wrap }) => {
		let visible = false;
		const nodes = entries.map(({ key, kind, node }) => {
			let seam: ReactNode;
			if (kind !== "anchor" && kind !== "attached") {
				visible = true;
				if (previous && kind !== "cut" && previous !== "cut") {
					if (previousCommitted === "prose" && kind !== "prose" && kind !== "transient") seam = <TranscriptRule />;
					else {
						const sameRun = kind === previous || kind === "transient" || previous === "transient";
						seam = <div aria-hidden="true" className={`lh-transcript-space${sameRun ? "" : " lh-transcript-space-change"}`} />;
					}
				}
				previous = kind;
				if (kind !== "transient") previousCommitted = kind;
			}
			// Keep the row mounted when a live cue's first token commits a rule.
			return <Fragment key={key}>{seam}{node}</Fragment>;
		});
		return <Fragment key={key}>{wrap ? wrap(nodes, visible) : nodes}</Fragment>;
	});
}

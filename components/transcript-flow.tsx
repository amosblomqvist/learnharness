import { Fragment, type ReactNode } from "react";
import { Separator } from "./ui/separator";

export type TranscriptEntryKind = "prose" | "activity" | "boundary" | "attached" | "transient" | "anchor";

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

/** Read adjacent entries in display order, independent of provider steps and
 * message containers. A named cut or the learner's band already marks a seam.
 * An anchor, a side control attached to a passage, or a temporary working row
 * should not decide where a rule goes. */
export function renderTranscriptFlow(groups: readonly TranscriptGroup[]) {
	let previous: "prose" | "activity" | "boundary" | undefined;
	return groups.map(({ key, entries, wrap }) => {
		const nodes = entries.map(({ key, kind, node }) => {
			if (kind === "anchor" || kind === "attached" || kind === "transient") return <Fragment key={key}>{node}</Fragment>;
			const rule = (previous === "prose" && kind === "activity") || (previous === "activity" && kind === "prose");
			previous = kind;
			return <Fragment key={key}>
				{rule && <Separator data-testid="transcript-prose-rule" />}
				{node}
			</Fragment>;
		});
		return <Fragment key={key}>{wrap ? wrap(nodes, entries.some(({ kind }) => kind !== "anchor")) : nodes}</Fragment>;
	});
}

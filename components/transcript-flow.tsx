import { Fragment, type ReactNode } from "react";
import { TranscriptRule } from "./transcript-entry";
import { TranscriptEntryActions } from "./transcript-entry-actions";

export type TranscriptEntryKind = "prose" | "work" | "block" | "learner" | "cut" | "attached" | "transient" | "anchor";

type VisibleKind = Exclude<TranscriptEntryKind, "anchor" | "attached">;

function isVisibleKind(kind: TranscriptEntryKind): kind is VisibleKind {
	return kind !== "anchor" && kind !== "attached";
}

export interface TranscriptEntry {
	key: string | number;
	kind: TranscriptEntryKind;
	node: ReactNode;
	actions?: ReactNode;
}

export interface TranscriptGroup {
	key: string;
	entries: readonly TranscriptEntry[];
	/** Keep action-capable rows mounted when the segment's actions arrive. */
	actionRail?: boolean;
	wrap?: (entries: ReactNode, visible: boolean) => ReactNode;
}

/** Own the seam between visible entries, regardless of provider steps or
 * message containers. A named cut supplies its own whole seam. Plain rules
 * end one run of tutor prose before the next kind of entry, never going into
 * tutor prose. Temporary working cues get space without committing a rule. */
export function renderTranscriptFlow(groups: readonly TranscriptGroup[]) {
	// Look through temporary traces to find what can commit a seam. A live
	// plan trace ahead of a lasting sibling belongs *below* that prose rule;
	// dropping the trace on its ACK must not pull the rule out of position.
	const committed = groups.flatMap(({ entries }) => entries.map(({ kind }) => kind).filter(kind => isVisibleKind(kind) && kind !== "transient"));
	let nextCommitted = 0;
	let previous: VisibleKind | undefined;
	let proseSeamKey = "";
	return groups.map(({ key: groupKey, entries, actionRail, wrap }) => {
		let visible = false;
		const nodes: ReactNode[] = [];
		for (const { key, kind, node, actions } of entries) {
			let space: ReactNode;
			if (isVisibleKind(kind)) {
				visible = true;
				const lasting = committed[nextCommitted];
				if (previous && kind !== "cut" && previous !== "cut") {
					if (previous === "prose" && lasting !== undefined && lasting !== "prose" && lasting !== "cut") {
						// Key by the seam's prose, not its first visible sibling.
						nodes.push(<TranscriptRule key={proseSeamKey} />);
					} else {
						const sameRun = kind === previous || kind === "transient" || previous === "transient";
						space = <div aria-hidden="true" className={`lh-transcript-space${sameRun ? "" : " lh-transcript-space-change"}`} />;
					}
				}
				previous = kind;
				if (kind !== "transient") nextCommitted++;
				if (kind === "prose") proseSeamKey = `rule:${JSON.stringify([groupKey, key])}`;
			}
			// Keep the row mounted as its rule or actions change.
			const body = actionRail && (kind === "prose" || kind === "block")
				? <div className="lh-transcript-action-entry">{node}{actions && <TranscriptEntryActions>{actions}</TranscriptEntryActions>}</div>
				: node;
			nodes.push(<Fragment key={`row:${key}`}>{space}{body}</Fragment>);
		}
		return <Fragment key={groupKey}>{wrap ? wrap(nodes, visible) : nodes}</Fragment>;
	});
}

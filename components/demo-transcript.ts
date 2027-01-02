import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { LhMessage, LhViewMessage, PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import type { PanelIntent } from "./right-panel-layout";
import { isPlayableDemoSteer } from "./transcript-entry-identity";

const noSubscribe = () => () => {};
const noIntents: readonly PanelIntent[] = [];
const noSavedDemos = () => noIntents;

/** Remembered tabs resolve against the saved record only. Neither a
 * provisional demo nor an inline replay anchor is a restoration source. */
export function useRestoredDemoPanels(canonical: readonly LhMessage[], native: readonly LhMessage[], mayPrune: boolean, target?: PluginSurfaceTarget) {
	const boundary = findSurfaceBoundary(target);
	const panel = boundary?.rightPanel;
	const intents = useSyncExternalStore(panel?.subscribe ?? noSubscribe,
		panel ? () => panel.isLayoutReady() ? panel.getLayout().entries : noIntents : noSavedDemos, noSavedDemos);
	const saved = useMemo(() => {
		const candidates = new Map<string, boolean>();
		for (const message of canonical) candidates.set(message.id, !candidates.has(message.id) && isPlayableDemoSteer(message));
		return candidates;
	}, [canonical]);
	useLayoutEffect(() => {
		if (!panel || boundary.signal.aborted || !mayPrune || !intents.some(({ id }) => id[0] === "native-demo" && !saved.get(id[1]))) return;
		// An actual provisional steer may have an explicit opening intent even
		// though it is not yet a source for an automatic restore.
		const inView = new Set(native.filter(isPlayableDemoSteer).map(message => message.id));
		for (const { id } of intents) if (id[0] === "native-demo" && !saved.get(id[1]) && !inView.has(id[1])) panel.forgetIntent(id);
	}, [boundary, intents, mayPrune, native, panel, saved]);
	return new Set(intents.flatMap(({ id }) => id[0] === "native-demo" && saved.get(id[1]) ? [id[1]] : []));
}

interface DemoTranscriptRow {
	message: LhViewMessage;
	/** Only a genuine current transcript row can back entry actions. */
	index?: number;
	/** The live owner can be kept outside the normal history window. */
	liveDemo?: true;
	/** A running demo keeps this render anchor even when its source is replaying. */
	replayAnchor?: true;
}

/** A short-lived render anchor for running demos only. The session's projected
 * transcript (including what plugins see) never includes these anchors. */
export function useDemoTranscriptRows(messages: readonly LhViewMessage[], replayDemoIds: readonly string[], target?: PluginSurfaceTarget) {
	const previous = useRef<{ target: typeof target; messages: readonly LhViewMessage[] } | null>(null);
	const [open, setOpen] = useState<ReadonlyMap<string, PluginSurfaceTarget>>(() => new Map());
	const reportDemoOpen = useCallback((id: string, running: boolean) => {
		if (!target) return;
		setOpen(old => {
			if (running === (old.get(id) === target)) return old;
			const next = new Map(old);
			if (running) next.set(id, target);
			else next.delete(id);
			return next;
		});
	}, [target]);

	let rows: DemoTranscriptRow[] = messages.map((message, index) => ({
		message, index, liveDemo: target && open.get(message.id) === target ? true : undefined,
	}));
	const old = previous.current;
	if (target && old?.target === target && replayDemoIds.length && open.size) {
		const keep = new Set(replayDemoIds.filter(id => open.get(id) === target));
		const held = new Map<string, DemoTranscriptRow>();
		for (const row of rows) if (keep.has(row.message.id)) held.set(row.message.id, row);
		// Fix the anchor amongst its surviving neighbors until replay finishes,
		// even when the genuine event returns at the provisional tail. Reordering
		// a live inline iframe's ancestor with React's DOM insertion can reload it.
		const ordinary = rows.filter(row => !keep.has(row.message.id));
		const positions = new Map(ordinary.map((row, i) => [row.message.id, i]));
		const inserts = new Map<number, DemoTranscriptRow[]>();
		for (const [i, message] of old.messages.entries()) {
			if (!keep.has(message.id)) continue;
			let at: number | undefined;
			for (let j = i + 1; j < old.messages.length && at === undefined; j++) at = positions.get(old.messages[j]!.id);
			if (at === undefined) {
				for (let j = i - 1; j >= 0; j--) {
					const before = positions.get(old.messages[j]!.id);
					if (before !== undefined) { at = before + 1; break; }
				}
			}
			const slot = at ?? ordinary.length;
			const row: DemoTranscriptRow = { ...held.get(message.id) ?? { message }, replayAnchor: true };
			const group = inserts.get(slot);
			if (group) group.push(row);
			else inserts.set(slot, [row]);
			held.delete(message.id);
		}
		rows = [...ordinary.flatMap((row, i) => [...inserts.get(i) ?? [], row]), ...inserts.get(ordinary.length) ?? [], ...held.values()];
	}
	useLayoutEffect(() => {
		previous.current = { target, messages: rows.map(row => row.message) };
	});
	return { rows, reportDemoOpen };
}

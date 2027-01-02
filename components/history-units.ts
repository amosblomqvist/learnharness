import type { LhViewMessage } from "@/src/core";

/** A render boundary is not a new conversation message. Use canonical
 * message and part indexes for sources, phase cuts, side actions and keys. */
export interface HistoryUnit { index: number; start: number; end: number; weight: number }

export function historyUnits(messages: readonly LhViewMessage[], side: ReadonlyMap<string, ReadonlyMap<number, string>>) {
	const units: HistoryUnit[] = [];
	const offsets: number[] = [];
	messages.forEach((message, index) => {
		offsets.push(units.length);
		let start = 0;
		const add = (end: number) => {
			units.push({ index, start, end, weight: Math.max(1, end - start) });
			start = end;
		};
		// Native answer results begin a new interaction without a typed
		// learner row. These are also the seams at which the renderer
		// already flushes Thinking and attaches the preceding side action.
		// Never split a reasoning run or move a side action to another card.
		if (message.role === "assistant") {
			const boundaries = side.get(message.id);
			for (let point = 1; point < message.parts.length; point++) {
				if (message.parts[point]?.type !== "step-start") continue;
				// A fresh prose-led step also supersedes any earlier prose as
				// the preferred side-action host, without joining reasoning.
				const next = message.parts[point + 1];
				if (boundaries?.has(point) || (point - start >= 10 && next?.type === "text" && next.text?.trim())) add(point);
			}
		}
		add(message.parts.length);
	});
	offsets.push(units.length);
	return { units, offsets };
}

export function unitForPart(layout: ReturnType<typeof historyUnits>, index: number, part: number): number {
	const from = layout.offsets[index], end = layout.offsets[index + 1];
	if (from === undefined || end === undefined) return -1;
	for (let unit = from + 1; unit < end; unit++) if (layout.units[unit]!.start > part) return unit - 1;
	return end - 1;
}

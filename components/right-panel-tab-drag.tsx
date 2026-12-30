"use client";

import { useEffect, useState, type RefObject } from "react";
import type { RightPanelState } from "./right-panel-state";

interface Box { left: number; top: number; width: number; height: number }
interface Drop { box: Box; line: boolean; apply(): void }
/** How far the pointer moves before a press on a tab becomes a drag. */
const THRESHOLD = 5;

const within = (box: Box, x: number, y: number) => x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;

/** What dropping the tab there would do. On a panel's tabs it goes between them.
 * On the left or right of its content it opens a new panel on that side, and in
 * the middle it joins that panel, or switches places with it when it is alone in
 * its own. That is also what a side does where a new panel has no room or would
 * change nothing. The box stays within the panel under the pointer, though a new
 * panel can get wider than the half it covers. */
export function tabDropAt(region: HTMLElement, state: RightPanelState, id: string, x: number, y: number): Drop | null {
	const { columns } = state.getSnapshot();
	for (const column of columns) {
		const part = (name: string) => region.querySelector<HTMLElement>(`[data-${name}][data-right-panel-in="${column.id}"]`);
		const header = part("right-panel-header")?.getBoundingClientRect(), whole = part("lh-panel")?.getBoundingClientRect();
		if (!header || !whole || !within(whole, x, y)) continue;
		if (y < header.bottom) {
			const slots = [...part("right-panel-header")!.querySelectorAll<HTMLElement>("[data-right-panel-tab-slot]:not([hidden])")]
				.map(slot => ({ id: slot.dataset.rightPanelTabSlot!, rect: slot.getBoundingClientRect() }));
			const next = slots.find(({ rect }) => x < rect.left + rect.width / 2), last = slots.at(-1);
			if (!last) return null;
			const order = column.entries.map(entry => entry.id), at = next ? order.indexOf(next.id) : order.indexOf(last.id) + 1, from = order.indexOf(id);
			if (from >= 0 && (at === from || at === from + 1)) return null;
			const edge = next ? next.rect.left - 2 : last.rect.right + 2;
			return { line: true, box: { left: edge - 1, top: last.rect.top, width: 2, height: last.rect.height }, apply: () => state.moveTab(id, column.id, order[at] ?? null) };
		}
		const body = { left: whole.left, top: header.bottom, width: whole.width, height: whole.bottom - header.bottom };
		const third = whole.width / 3, side = x < whole.left + third ? "left" : x >= whole.right - third ? "right" : undefined;
		if (side && state.splitResult(id, column.id, side) === "opens") {
			const width = whole.width / 2;
			return { line: false, box: { ...body, left: side === "left" ? whole.left : whole.left + width, width }, apply: () => state.splitTab(id, column.id, side) };
		}
		const own = columns.find(item => item.entries.some(entry => entry.id === id));
		if (!own || own === column) return null;
		return { line: false, box: body, apply: () => own.entries.length > 1 ? state.moveTab(id, column.id, null) : state.switchPanels(id, column.id) };
	}
	return null;
}

/** Drags tabs within and between the panels, previewing where one would go. */
export function RightPanelTabDrag({ region: regionRef, state }: { region: RefObject<HTMLElement | null>; state: RightPanelState }) {
	const [shown, setShown] = useState<{ title: string; x: number; y: number; drop: Drop | null } | null>(null);
	useEffect(() => {
		const region = regionRef.current;
		if (!region) return;
		const doc = region.ownerDocument, win = doc.defaultView!;
		let press: { pointer: number; id: string; x: number; y: number; lifetime: AbortSignal | undefined } | null = null;
		let dragging = false, suppressClick = false;
		const live = () => press && press.lifetime === state.getPageLifetime() && !press.lifetime?.aborted && state.getSnapshot().visible &&
			state.getSnapshot().entries.find(entry => entry.id === press!.id);
		const stop = () => {
			if (dragging) {
				suppressClick = true;
				// The click, if any, comes right after. Later ones are real.
				setTimeout(() => { suppressClick = false; });
				if (region.hasPointerCapture?.(press!.pointer)) region.releasePointerCapture(press!.pointer);
				setShown(null);
			}
			press = null; dragging = false;
			win.removeEventListener("pointermove", move, true); win.removeEventListener("pointerup", up, true);
			win.removeEventListener("pointercancel", stop, true); win.removeEventListener("keydown", key, true); win.removeEventListener("blur", stop);
		};
		const move = (event: PointerEvent) => {
			if (event.pointerId !== press?.pointer) return;
			const entry = live();
			if (!entry) { stop(); return; }
			if (!dragging) {
				if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < THRESHOLD) return;
				dragging = true;
				// A frame in a panel would otherwise take the pointer.
				region.setPointerCapture?.(press.pointer);
			}
			event.preventDefault();
			setShown({ title: entry.title, x: event.clientX, y: event.clientY, drop: tabDropAt(region, state, press.id, event.clientX, event.clientY) });
		};
		const up = (event: PointerEvent) => {
			if (event.pointerId !== press?.pointer) return;
			const drop = dragging && live() ? tabDropAt(region, state, press.id, event.clientX, event.clientY) : null;
			stop();
			drop?.apply();
		};
		const key = (event: KeyboardEvent) => {
			if (!dragging || event.key !== "Escape") return;
			event.preventDefault(); event.stopImmediatePropagation();
			stop();
		};
		const down = (event: PointerEvent) => {
			suppressClick = false;
			const tab = (event.target as Element).closest<HTMLElement>("[data-right-panel-tab]");
			if (press || !tab || event.button !== 0 || !event.isPrimary) return;
			press = { pointer: event.pointerId, id: tab.dataset.rightPanelTab!, x: event.clientX, y: event.clientY, lifetime: state.getPageLifetime() };
			win.addEventListener("pointermove", move, true); win.addEventListener("pointerup", up, true);
			win.addEventListener("pointercancel", stop, true); win.addEventListener("keydown", key, true); win.addEventListener("blur", stop);
		};
		// Letting go after a drag is not a click on what is there.
		const click = (event: MouseEvent) => {
			if (!suppressClick) return;
			suppressClick = false;
			event.preventDefault(); event.stopPropagation();
		};
		region.addEventListener("pointerdown", down);
		region.addEventListener("click", click, true);
		return () => { stop(); region.removeEventListener("pointerdown", down); region.removeEventListener("click", click, true); };
	}, [regionRef, state]);
	if (!shown) return null;
	const { drop } = shown;
	return <div aria-hidden="true" data-right-panel-tab-drag="" className="pointer-events-none fixed inset-0 z-50">
		{drop && <div data-right-panel-drop={drop.line ? "between" : "area"} className={`absolute ${drop.line ? "rounded-full bg-primary" : "border border-primary/50 bg-primary/15"}`} style={drop.box} />}
		<div className="absolute max-w-48 truncate rounded-md border border-border bg-popover px-2 py-1.5 text-xs text-foreground shadow-lg" style={{ left: shown.x + 12, top: shown.y + 12 }}>{shown.title}</div>
	</div>;
}

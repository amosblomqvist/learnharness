import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export type PopupSide = "up" | "down";
export type PopupAlign = "left" | "right";
type AnchorRect = { top: number; bottom: number; left: number; right: number };
export interface PopupPlacement {
	side: PopupSide;
	style: Record<string, string | number>;
	maxHeight: number;
}
interface Anchor {
	getAnchorRect?: () => AnchorRect | null;
	anchorRef?: RefObject<HTMLElement | null>;
	anchorTestid?: string;
}

const EDGE = 8;
const CAP_VH = 0.6;

export function popupAnchorRect({ getAnchorRect, anchorRef, anchorTestid }: Anchor, doc: Pick<Document, "querySelector">): AnchorRect | null {
	const virtual = getAnchorRect?.();
	if (virtual) return virtual;
	const element = anchorRef ? anchorRef.current : anchorTestid !== undefined ? doc.querySelector(`[data-testid="${anchorTestid}"]`) : null;
	return element?.getBoundingClientRect() ?? null;
}

/** Menus keep their original edge alignment and 96px minimum cap. Freeform
 * popovers clamp to the real room on both axes, including narrow windows.
 * A measured menu width keeps a menu inside the window horizontally (fork). */
export function computePopupPlacement(rect: AnchorRect, viewport: { width: number; height: number }, contentHeight: number,
	preferredSide: PopupSide, align: PopupAlign, freeform?: { width: number; gap?: number }, menuWidth = 0): PopupPlacement {
	const gap = freeform?.gap ?? 4;
	const edgeY = freeform ? Math.min(EDGE, viewport.height / 2) : EDGE;
	const clampY = (y: number) => freeform ? Math.max(edgeY, Math.min(viewport.height - edgeY, y)) : y;
	const top = clampY(rect.bottom + gap);
	const bottom = clampY(viewport.height - rect.top + gap);
	const availDown = viewport.height - edgeY - top;
	const availUp = viewport.height - edgeY - bottom;
	const preferredAvail = preferredSide === "down" ? availDown : availUp;
	const otherAvail = preferredSide === "down" ? availUp : availDown;
	const side = contentHeight > 0 && contentHeight > preferredAvail && otherAvail > preferredAvail
		? preferredSide === "down" ? "up" : "down" : preferredSide;
	const maxHeight = Math.max(freeform ? 0 : 96, Math.min(CAP_VH * viewport.height, side === "down" ? availDown : availUp));
	let horizontal: Record<string, number> = align === "right" ? { right: viewport.width - rect.right } : { left: rect.left };
	if (freeform) {
		const edge = Math.min(EDGE, viewport.width / 2);
		const maxWidth = viewport.width - 2 * edge;
		const width = Math.min(freeform.width, maxWidth);
		const left = align === "right" ? rect.right - width : rect.left;
		horizontal = { left: Math.max(edge, Math.min(viewport.width - edge - width, left)), maxWidth };
	} else if (menuWidth > 0) {
		const preferredLeft = align === "right" ? rect.right - menuWidth : rect.left;
		const maxLeft = Math.max(EDGE, viewport.width - menuWidth - EDGE);
		horizontal = { left: Math.min(Math.max(preferredLeft, EDGE), maxLeft), maxWidth: Math.max(0, viewport.width - EDGE * 2) };
	}
	const vertical: Record<string, number> = side === "down" ? { top } : { bottom };
	return { side, style: { ...horizontal, ...vertical }, maxHeight };
}

/** One hidden measuring pass, then viewport-relative reanchoring. Only freeform
 * observes content size changes; legacy menu sites keep their event policy. */
export function useAnchoredPlacement({ root, content, anchorRef, anchorTestid, getAnchorRect, preferredSide, align, gap, portal, trackAnchor, suspended }: Anchor & {
	root: RefObject<HTMLDivElement | null>;
	content?: RefObject<HTMLElement | null>;
	preferredSide: PopupSide;
	align: PopupAlign;
	gap?: number;
	portal?: HTMLElement | null;
	/** Tracked popover anchors can move without any resize or scroll. */
	trackAnchor?: () => boolean;
	suspended?: boolean;
}) {
	const [placed, setPlaced] = useState<PopupPlacement | null>(null);
	const committedPlacement = useRef<PopupPlacement | null>(null);
	const rectReader = useRef(getAnchorRect);
	const admitProbe = useRef(trackAnchor);
	rectReader.current = getAnchorRect;
	admitProbe.current = trackAnchor;
	const tracking = !!trackAnchor;
	useLayoutEffect(() => {
		if (portal === null || suspended) return;
		const doc = root.current?.ownerDocument ?? document;
		const win = doc.defaultView ?? window;
		let raf = 0;
		let stopped = false;
		let dirty = false;
		let previous: { rect: AnchorRect; width: number; height: number } | undefined;
		const place = (force: boolean) => {
			if (tracking && !admitProbe.current?.()) { previous = undefined; return; }
			const rect = popupAnchorRect({ getAnchorRect: rectReader.current, anchorRef, anchorTestid }, doc);
			const element = root.current;
			if (!rect || !element) return;
			const { innerWidth: width, innerHeight: height } = win;
			if (!force && previous && previous.width === width && previous.height === height &&
				previous.rect.top === rect.top && previous.rect.bottom === rect.bottom && previous.rect.left === rect.left && previous.rect.right === rect.right) return;
			previous = { rect, width, height };
			const p = computePopupPlacement(rect, { width, height }, element.scrollHeight,
				preferredSide, align, content && { width: element.getBoundingClientRect().width, gap }, content ? 0 : element.offsetWidth);
			const old = committedPlacement.current;
			if (old && old.side === p.side && old.maxHeight === p.maxHeight &&
				Object.keys(p.style).every(key => p.style[key] === old.style[key])) return;
			committedPlacement.current = p;
			setPlaced(p);
		};
		const tick = () => {
			place(dirty); dirty = false;
			if (!stopped) raf = requestAnimationFrame(tick);
		};
		const rePlace = () => {
			if (tracking) { dirty = true; return; }
			cancelAnimationFrame(raf); raf = requestAnimationFrame(() => place(true));
		};
		place(true);
		if (tracking) raf = requestAnimationFrame(tick);
		const observer = content && typeof ResizeObserver !== "undefined" ? new ResizeObserver(rePlace) : undefined;
		if (content?.current) observer?.observe(content.current);
		const anchorElement = anchorRef?.current;
		if (observer && anchorElement) {
			observer.observe(anchorElement);
			// Companion reveal and page/chrome fitting can move a fixed-size
			// anchor without resizing the viewport or the anchor itself.
			const flow = anchorElement.closest("[data-top-bar-flow], [data-page-main-body], [data-right-panel]");
			const header = anchorElement.closest("header");
			if (flow && flow !== anchorElement) observer.observe(flow);
			if (header && header !== anchorElement) observer.observe(header);
		}
		win.addEventListener("scroll", rePlace, true);
		win.addEventListener("resize", rePlace);
		return () => {
			stopped = true;
			observer?.disconnect();
			cancelAnimationFrame(raf);
			win.removeEventListener("scroll", rePlace, true);
			win.removeEventListener("resize", rePlace);
		};
	}, [anchorRef, anchorTestid, preferredSide, align, root, content, gap, portal, tracking, suspended]);
	return placed;
}

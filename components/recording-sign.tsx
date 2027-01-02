"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Loader2Icon, MicIcon, SquareIcon } from "lucide-react";
import { useLiveRecording, type LiveRecording } from "@/components/dictation-state";
import { closestThroughShadow, containsThroughShadow } from "@/components/focus-origin";
import { panelOf } from "@/components/panel-focus";
import { isInteractionElementVisible, useOptionalInteractionLayers, type InteractionLayersController } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";

/** The mic is never on without a visible way to stop it: while a recording's
 * own Stop can't be seen, one other Stop shows. It goes in the page's top
 * bar, else at the top centre of the window, inside a dialog if one is open. */

/** Tabs, panels, views and plugin layout can all hide a button without saying. */
const CHECK_MS = 200;
/** A top bar narrower than this shows the button without its words. */
const NARROW_BAR_PX = 640;
/** A live region says only what changes after it is on the page. */
const SAY_MS = 100;
/** A top bar thinner than this, as a zoomed narrow window can leave one,
 * cannot hold the button. */
const BAR_ROOM_PX = 64;

const WORDS: Record<LiveRecording["kind"], { label: string; name: string; announcement: string }> = {
	composer: { label: "Stop", name: "Stop dictation", announcement: "Dictation is on" },
	"side-question": { label: "Stop side question", name: "Stop side question dictation", announcement: "Side question dictation is on" },
	plugin: { label: "Stop plugin mic", name: "Stop plugin mic dictation", announcement: "Plugin mic dictation is on" },
};

type Place = { kind: "bar"; bar: HTMLElement } | { kind: "dialog"; host: HTMLElement } | { kind: "float" };
/** The one sign on the page, if any. */
let sign: { recording: LiveRecording; place: Place } | null = null;
const listeners = new Set<() => void>();
const bars = new Set<HTMLElement>();

function setSign(next: typeof sign): void {
	const at = (place: Place | undefined) => place?.kind === "bar" ? place.bar : place?.kind === "dialog" ? place.host : place?.kind;
	if (sign?.recording === next?.recording && at(sign?.place) === at(next?.place)) return;
	sign = next;
	for (const listener of listeners) listener();
}
function useSign() {
	return useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	}, () => sign, () => null);
}

/** The Stop of the sign over a dialog. For a caller with a dialog open: any
 * sign is then in it, at the top or in the bar of a view it holds. The
 * dictation shortcut does the same, as Tab can't reach the button. */
export function dialogSignStop(): (() => void) | null {
	return sign?.recording.stop ?? null;
}

/** A narrow column runs its contents on under the next one, or off the window.
 * A menu, popover or floating window over a button does not move it out. */
function pushedOutOfColumn(button: HTMLElement): boolean {
	const column = panelOf(button);
	const page = button.ownerDocument;
	if (!column || !page.elementFromPoint) return false;
	const { left, top, width, height } = button.getBoundingClientRect();
	if (!width) return false;
	const x = left + width / 2, y = top + height / 2;
	const own = column.getBoundingClientRect();
	if (x >= own.left && x <= own.right && y >= own.top && y <= own.bottom) return false;
	const root = button.getRootNode() as Partial<DocumentOrShadowRoot>;
	const hit = root.elementFromPoint ? root.elementFromPoint(x, y) : page.elementFromPoint(x, y);
	return !hit || !containsThroughShadow(button, hit);
}

/** Hidden, in an unselected tab or closed panel, under a dialog, under a
 * full-page view or pushed out of its column counts as out of sight. A menu, popover or floating window
 * overlaps only for a moment or in part, and does not. */
function canBeSeen(control: HTMLElement, controller: InteractionLayersController | null): boolean {
	// The button is disabled while the recording stops, so ask what holds it.
	const box = control.parentElement;
	if (!isInteractionElementVisible(box)) return false;
	if (control.tagName === "BUTTON" && pushedOutOfColumn(control)) return false;
	if (!controller) return true;
	const modal = controller.getActiveModal();
	if (modal) {
		const owner = controller.ownerOf(box);
		if (!owner || !controller.belongsTo(owner.id, modal.id)) return false;
	}
	const view = controller.coverOf(box)?.rootRef.current;
	if (!view) return true;
	// A view held by a page's main body leaves the bar above that body uncovered.
	const body = closestThroughShadow(view, "[data-page-main-body]");
	const frame = body && closestThroughShadow(body, "[data-page-frame]");
	return !!frame && !containsThroughShadow(body, box) && containsThroughShadow(frame, box);
}

function hasRoom(marker: HTMLElement): boolean {
	const width = marker.closest("header")?.getBoundingClientRect?.().width;
	return !width || width >= BAR_ROOM_PX;
}

function placeFor(recording: LiveRecording, controller: InteractionLayersController | null): Place | null {
	if ([...recording.controls].some(control => canBeSeen(control, controller))) return null;
	const bar = [...bars].find(candidate => canBeSeen(candidate, controller) && hasRoom(candidate));
	if (bar) return { kind: "bar", bar };
	const modal = controller?.getActiveModal();
	const host = modal && (modal.portalRef?.current ?? modal.rootRef.current);
	return host ? { kind: "dialog", host } : { kind: "float" };
}

/** `compact` drops the words; left out, a narrow window drops them. */
function SignButton({ recording, compact, namesShortcut }: { recording: LiveRecording; compact?: boolean; namesShortcut: boolean }) {
	const words = WORDS[recording.kind];
	const full = compact === undefined ? "max-[30rem]:hidden" : compact ? "hidden" : "";
	const small = compact === undefined ? "hidden max-[30rem]:block" : compact ? "" : "hidden";
	return <>
		<Hint label={words.name} action={namesShortcut ? "toggle-dictation" : undefined} side="bottom">
			{/* A click leaves focus where the learner had it. */}
			<button type="button" data-testid="recording-sign" aria-label={words.name} disabled={recording.stopping}
				onMouseDown={event => event.preventDefault()} onClick={recording.stop}
				className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
				{recording.stopping ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <>
					<MicIcon aria-hidden className={`size-3.5 ${full}`} />
					<SquareIcon aria-hidden className={`size-3.5 ${small}`} fill="currentColor" />
				</>}
				<span className={full}>{words.label}</span>
			</button>
		</Hint>
		<span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" />
	</>;
}

/** Marks where in a top bar the sign goes. */
export function TopBarRecordingSign() {
	const current = useSign();
	const controller = useOptionalInteractionLayers();
	const [root, setRoot] = useState<HTMLElement | null>(null);
	const mark = useCallback((node: HTMLDivElement | null) => {
		if (!node) return;
		setRoot(node);
		bars.add(node);
		return () => { bars.delete(node); };
	}, []);
	const here = current?.place.kind === "bar" && current.place.bar === root ? current.recording : null;
	const shown = !!here;
	const [narrow, setNarrow] = useState(false);
	useLayoutEffect(() => {
		const bar = shown && root?.closest("header");
		if (!bar || typeof ResizeObserver === "undefined") return;
		const measure = () => setNarrow(bar.clientWidth < NARROW_BAR_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(bar);
		return () => observer.disconnect();
	}, [root, shown]);
	return <div ref={mark} className={here ? "flex shrink-0 items-center gap-1.5" : "contents"}>
		{/* Toggle dictation does not reach a plugin's own recorder. */}
		{here && <SignButton recording={here} compact={narrow} namesShortcut={here.kind !== "plugin" || !!controller?.getActiveModal()} />}
	</div>;
}

/** Keep the floating sign centred unless it would sit on one of the two
 * sidebar header controls. Their row reserves the space between them. */
function alignFloatingSign(holder: HTMLDivElement | null): void {
	if (!holder) return;
	const page = holder.ownerDocument;
	const header = page.querySelector<HTMLElement>("[data-lh-sidebar-top]");
	const home = header?.querySelector("a[href]"), close = header?.querySelector("button");
	let left = "";
	if (isInteractionElementVisible(header ?? null) && home && close) {
		const box = holder.getBoundingClientRect();
		const centre = (page.defaultView?.innerWidth ?? 0) / 2;
		const half = box.width / 2;
		const a = home.getBoundingClientRect(), b = close.getBoundingClientRect();
		const hits = (r: DOMRect) => r.top < box.bottom && r.bottom > box.top && r.left < centre + half && r.right > centre - half;
		const min = a.right + 4 + half, max = b.left - 4 - half;
		if (half && min <= max && (hits(a) || hits(b))) left = `${Math.max(min, Math.min(centre, max))}px`;
	}
	if (holder.style.left !== left) holder.style.left = left;
}

/** Mounted once: decides where the sign goes, announces it, and draws it
 * wherever no top bar can. */
export function RecordingSign() {
	const recording = useLiveRecording();
	const controller = useOptionalInteractionLayers();
	const current = useSign();
	const floating = useRef<HTMLDivElement>(null);
	const place = current?.place;
	useLayoutEffect(() => {
		if (place?.kind === "float") alignFloatingSign(floating.current);
	}, [place]);
	useEffect(() => {
		if (!recording) { setSign(null); return; }
		const check = () => {
			const place = placeFor(recording, controller);
			if (place?.kind === "float") alignFloatingSign(floating.current);
			setSign(place && { recording, place });
		};
		check();
		const timer = setInterval(check, CHECK_MS);
		return () => clearInterval(timer);
	}, [recording, controller]);
	useEffect(() => () => setSign(null), []);
	const [body, setBody] = useState<HTMLElement | null>(null);
	useEffect(() => setBody(document.body), []);
	// Said once a recording: the text stays while the sign comes and goes.
	const words = current && recording ? WORDS[recording.kind] : null;
	const [said, setSaid] = useState("");
	useEffect(() => {
		if (!recording) { setSaid(""); return; }
		if (!words) return;
		const timer = setTimeout(() => setSaid(words.announcement), SAY_MS);
		return () => clearTimeout(timer);
	}, [recording, words]);
	// Inside the open dialog, so it is within that dialog's focus and
	// screen reader boundary and a click is not a click on the backdrop.
	const target = place?.kind === "dialog" ? place.host : body;
	if (!target) return null;
	return createPortal(<>
		{recording && place && place.kind !== "bar" && <div data-testid="recording-sign-floating" ref={place.kind === "float" ? floating : undefined}
			className="lh-no-drag fixed left-1/2 top-2 z-[1000] flex -translate-x-1/2 items-center gap-1.5 rounded-lg border bg-card py-0.5 pr-2.5 pl-0.5 shadow-lg">
			<SignButton recording={recording} namesShortcut={place.kind === "dialog" || recording.kind !== "plugin"} />
		</div>}
		<span role="status" aria-live="polite" className="sr-only">{said}</span>
	</>, target);
}

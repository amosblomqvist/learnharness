"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon, SquareIcon } from "lucide-react";
import { useLiveRecording, type LiveRecording } from "@/components/dictation-state";
import { closestThroughShadow, containsThroughShadow } from "@/components/focus-origin";
import { isInteractionElementVisible, useOptionalInteractionLayers, type InteractionLayersController } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";

/** The mic is never on without a visible way to stop it: while a recording's
 * own Stop can't be seen, the page shows another one. */

/** Tabs, panels, views and plugin layout can all hide a button without saying. */
const CHECK_MS = 200;
/** A top bar narrower than this shows the button without its words. */
const NARROW_BAR_PX = 640;

const WORDS: Record<LiveRecording["kind"], { label: string; name: string; announcement: string }> = {
	composer: { label: "Stop", name: "Stop dictation", announcement: "Dictation is on" },
	"side-question": { label: "Stop side question", name: "Stop side question dictation", announcement: "Side question dictation is on" },
	plugin: { label: "Stop plugin mic", name: "Stop plugin mic dictation", announcement: "Plugin mic dictation is on" },
};

/** Hidden, in an unselected tab or closed panel, under a dialog or under a
 * full-page view counts as out of sight. A menu, popover or floating window
 * overlaps only for a moment or in part, and does not. */
function canBeSeen(control: HTMLElement, controller: InteractionLayersController | null): boolean {
	// The button is disabled while the recording stops, so ask what holds it.
	const box = control.parentElement;
	if (!isInteractionElementVisible(box)) return false;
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

/** The recording under way, and whether all its own Stop buttons are out of sight. */
function useRecordingOutOfSight() {
	const recording = useLiveRecording();
	const controller = useOptionalInteractionLayers();
	const [outOfSight, setOutOfSight] = useState(false);
	useEffect(() => {
		if (!recording) { setOutOfSight(false); return; }
		const check = () => setOutOfSight(![...recording.controls].some(control => canBeSeen(control, controller)));
		check();
		const timer = setInterval(check, CHECK_MS);
		return () => clearInterval(timer);
	}, [recording, controller]);
	return { recording, outOfSight: !!recording && outOfSight };
}

export function TopBarRecordingSign() {
	const { recording, outOfSight } = useRecordingOutOfSight();
	const root = useRef<HTMLDivElement>(null);
	const [narrow, setNarrow] = useState(false);
	useLayoutEffect(() => {
		const bar = root.current?.closest("header");
		if (!bar || typeof ResizeObserver === "undefined") return;
		const measure = () => setNarrow(bar.clientWidth < NARROW_BAR_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(bar);
		return () => observer.disconnect();
	}, []);
	const words = outOfSight ? WORDS[recording!.kind] : null;
	// Said once a recording: the text stays while the sign comes and goes.
	const [said, setSaid] = useState("");
	useEffect(() => {
		if (!recording) setSaid("");
		else if (words) setSaid(words.announcement);
	}, [recording, words]);
	return <div ref={root} className={words ? "flex shrink-0 items-center gap-1.5" : "contents"}>
		{words && <>
			<Hint label={words.name} side="bottom">
				{/* A click leaves focus where the learner had it. */}
				<button type="button" data-testid="recording-sign" aria-label={words.name} disabled={recording!.stopping}
					onMouseDown={event => event.preventDefault()} onClick={recording!.stop}
					className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
					{recording!.stopping ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
						: narrow ? <SquareIcon aria-hidden className="size-3.5" fill="currentColor" />
							: <MicIcon aria-hidden className="size-3.5" />}
					{!narrow && <span>{words.label}</span>}
				</button>
			</Hint>
			<span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" />
		</>}
		<span role="status" className="sr-only">{said}</span>
	</div>;
}

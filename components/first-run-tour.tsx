"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep } from "driver.js";
import { bindingForAction, formatBinding } from "@/src/core";

/** The welcome tour (driver.js): once, on home, right after the models are
 *  set up. Finishing, skipping or Esc all count as seen; ⌘K → "Show the
 *  tour" replays it (home with ?tour=1). */

export const TOUR_QUERY = "tour";

const visible = (el: Element | null): el is HTMLElement => !!el && (el as HTMLElement).getClientRects().length > 0;

const keyFor = (action: Parameters<typeof bindingForAction>[0], fallback: string) => {
	const b = bindingForAction(action);
	return b ? formatBinding(b) : fallback;
};

/** The steps, aimed at whatever is on screen now: the sidebar or its
 *  open button, the graph preview or the graph door. A step with no
 *  target shows as a centered card. Exported for tests. */
export function tourSteps(doc: Document = document): DriveStep[] {
	const palette = keyFor("command-palette", "⌘K");
	const sidebarKey = keyFor("toggle-sidebar", "⌘\\");
	const settings = keyFor("open-settings", "⌘,");
	const pick = (...selectors: string[]) => {
		for (const s of selectors) {
			const el = doc.querySelector(s);
			if (visible(el)) return el;
		}
		return undefined;
	};
	const doors = doc.querySelector('[data-testid="nav-practice"]')?.parentElement ?? null;
	const sidebar = visible(doors) ? doors : pick('button[aria-label="Open sidebar"]');
	const steps: DriveStep[] = [
		{
			element: pick('[data-testid="home-start"]'),
			popover: { title: "Start here", description: "Type what you want to understand. <b>Learn</b> starts a lesson; <b>Practice</b> makes a quiz or exam on it.", side: "bottom", align: "start" },
		},
		{
			element: sidebar,
			popover: { title: "Your lessons and quizzes", description: `Everything you start lives in the sidebar. ${sidebar === doors ? "Hide" : "Open"} it with <kbd>${sidebarKey}</kbd>.`, side: "right", align: "start" },
		},
		{
			popover: { title: `${palette} for anything`, description: "Start something, jump to a lesson or quiz, or open a setting, without leaving the keyboard." },
		},
		{
			element: pick('[data-testid="home-knowledge"]', '[data-testid="nav-graph"]'),
			popover: { title: "Your knowledge graph", description: "Each idea you learn becomes a claim, filed by field. Open a field to zoom in, or a claim to practice it.", side: "left", align: "start" },
		},
		{
			element: pick('[data-testid="model-control"]'),
			popover: { title: "The model teaching you", description: `Change it here. <b>Settings → Models</b> (<kbd>${settings}</kbd>) sets a model for each job.`, side: "top", align: "end" },
		},
	];
	return steps.map((s) => (s.element ? s : { popover: s.popover }));
}

export function startTour(onDone?: () => void) {
	const tour = driver({
		steps: tourSteps(),
		showProgress: true,
		progressText: "{{current}} of {{total}}",
		nextBtnText: "Next",
		prevBtnText: "Back",
		doneBtnText: "Done",
		allowClose: true,
		allowKeyboardControl: true,
		overlayColor: "rgb(0, 0, 0)",
		overlayOpacity: 0.55,
		stagePadding: 6,
		stageRadius: 6,
		popoverClass: "jlt-tour",
		onDestroyed: () => onDone?.(),
	});
	tour.drive();
	return tour;
}

/** Mounted on home. `ready`: models are set up and no setup dialog is open. */
export function FirstRunTour({ ready }: { ready: boolean }) {
	const started = useRef(false);
	useEffect(() => {
		if (!ready || started.current) return;
		const location = window.location as Location | undefined; // absent in some test windows
		if (!location) return;
		const replay = new URLSearchParams(location.search).has(TOUR_QUERY);
		let timer: number | undefined;
		let cancelled = false;
		const begin = () => {
			if (cancelled || started.current) return;
			started.current = true;
			// Let home settle (fonts, the graph preview) so the highlights land.
			timer = window.setTimeout(() => {
				startTour(() => { void fetch("/api/onboarding", { method: "PUT" }).catch(() => {}); });
			}, 500);
		};
		if (replay) {
			window.history.replaceState(null, "", location.pathname);
			begin();
		} else {
			fetch("/api/onboarding", { cache: "no-store" })
				.then((r) => r.json() as Promise<{ tourSeen?: boolean }>)
				.then((d) => { if (d.tourSeen === false) begin(); })
				.catch(() => {});
		}
		return () => { cancelled = true; if (timer) window.clearTimeout(timer); };
	}, [ready]);
	return null;
}

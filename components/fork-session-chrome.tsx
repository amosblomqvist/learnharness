"use client";

import { useEffect, useState, type MutableRefObject, type RefObject } from "react";
import type { LhViewMessage, TutorPin } from "@/src/core";
import { lessonTrackerRoom, useLessonTrackerShown } from "@/components/lesson-tracker";
import { usePinnedVisual } from "@/components/pinned-visual";
import { PlanMarginalia } from "@/components/plan-window";

/**
 * Coordinates the fork's session-area right-rail chrome: pinned visual pane,
 * lesson-tracker card visibility/overlap rules, plan marginalia placement,
 * and transcript column room reservation.
 */
export function useForkSessionChrome({
	messages,
	tutorPin,
	areaRef,
	bottomReserve,
	getScroller,
	pinEscRef,
	sideTutorOpen,
	hasTracking,
	hasPlan,
}: {
	messages: readonly LhViewMessage[];
	tutorPin: TutorPin | null;
	areaRef: RefObject<HTMLDivElement | null>;
	bottomReserve: number;
	getScroller: () => HTMLElement | null;
	pinEscRef: MutableRefObject<ReturnType<typeof usePinnedVisual> | null>;
	sideTutorOpen: boolean;
	hasTracking: boolean;
	hasPlan: boolean;
}) {
	const trackerCard = useLessonTrackerShown();
	const pinned = usePinnedVisual({ messages, tutorPin, areaRef, bottomReserve, getScroller });
	pinEscRef.current = pinned;

	const [progressOverPin, setProgressOverPin] = useState(false);
	const pinnedJob = pinned.target?.jobId ?? null;
	useEffect(() => setProgressOverPin(false), [pinnedJob]);

	const drawerOpen = pinned.escState.drawer === "open";
	const [progressOverTutor, setProgressOverTutor] = useState(false);
	useEffect(() => setProgressOverTutor(false), [sideTutorOpen]);

	const trackerShown = pinned.docked
		? progressOverPin
		: !drawerOpen && (sideTutorOpen ? progressOverTutor : trackerCard.shown);

	const [planInCard, setPlanInCard] = useState(false);
	const planDiagram =
		hasPlan && !(pinned.docked && !progressOverPin) ? <PlanMarginalia messages={messages} /> : undefined;

	const toggleTracker = pinned.docked
		? () => setProgressOverPin((v) => !v)
		: drawerOpen
			? () => {
					pinned.toggleDrawer();
					if (sideTutorOpen) setProgressOverTutor(true);
					else if (!trackerCard.shown) trackerCard.toggle();
				}
			: sideTutorOpen
				? () => setProgressOverTutor((v) => !v)
				: trackerCard.toggle;

	const [trackerCramped, setTrackerCramped] = useState(false);
	const [progressOverCheck, setProgressOverCheck] = useState(false);
	useEffect(() => {
		if (!trackerShown) setProgressOverCheck(false);
	}, [trackerShown]);

	const toggleTrackerChip =
		trackerShown && (!trackerCramped || progressOverCheck)
			? toggleTracker
			: () => {
					setProgressOverCheck(true);
					if (!trackerShown) toggleTracker();
				};

	const trackerRoom = lessonTrackerRoom(
		hasTracking && (sideTutorOpen ? progressOverTutor : trackerCard.shown) && !pinned.docked,
	);

	return {
		pinned,
		trackerShown,
		trackerCramped,
		setTrackerCramped,
		progressOverCheck,
		planInCard,
		setPlanInCard,
		planDiagram,
		toggleTrackerChip,
		trackerRoom,
	};
}

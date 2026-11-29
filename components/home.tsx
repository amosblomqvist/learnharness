"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary } from "./plugin-surfaces";
import { CornerDownLeftIcon } from "lucide-react";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { TopBar } from "@/components/top-bar";
import { ContinueList } from "@/components/home-continue";
import { HomeKnowledge } from "@/components/home-knowledge";
import { StatsBar } from "@/components/stats-bar";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { SessionStarter } from "@/components/start-session";
import type { TurnUsage } from "@/src/core";
import { seedPractice } from "@/components/practice/practice-seed";
import { FirstRunTour } from "@/components/first-run-tour";

/**
 * Home (Just Learn Things, option C): "What do you want to understand?",
 * the start box and the Continue list on the left; what you know so far on
 * the right, opening the full graph at /graph.
 */
export function Home({
	initialConfigured,
}: {
	initialConfigured: boolean;
	/** Accepted for older callers; the graph now lives at /graph. */
	rendering?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const router = useRouter();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/", viewKey: "/", bodyRef });
	const [topic, setTopic] = useState("");
	/** Learn starts a lesson; Practice opens the quiz/exam form with the topic filled in. */
	const [mode, setMode] = useState<"learn" | "practice">("learn");
	/* The topic MIRROR ("nothing gets lost" round, 2026-10-01 — same
	 * mechanics as the chat composer, owner's consistency ruling): a
	 * dictation flush lands via setState, invisible to a closure that
	 * waited through `await finish()`. Kept current at every write. */
	const topicRef = useRef("");
	// First-run gate (model-slots wave, owner 2026-09-20): chats cannot
	// start until the user has picked all three slots — no defaults for
	// 33 providers. The dock shows the CTA while unconfigured; submitting
	// a topic opens the setup dialog WITH THE DRAFT PRESERVED (Save
	// stores slots only; the learner sends the message themselves).
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of the
	// topic draft; the strip lives in the stats bar's middle slot.
	const dictation = useDictation({
		// Ref-first: the join reads the mirror so the send resuming after
		// `await finish()` sees the dictated tail.
		append: (t) => {
			const v = joinDictation(topicRef.current, t);
			topicRef.current = v;
			setTopic(v);
		},
	});
	const [busy, setBusy] = useState(false);
	const startingRef = useRef(false);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	/* Run end focuses the topic input (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop. Falling edge only; this surface's only
	 * dictation target IS this textarea, so no case-split is needed. */
	const topicInputRef = useRef<HTMLDivElement>(null);
	// Tab navigates INTO the topic composer (owner, keyboard round
	// 2026-10-06): the only text field on this surface — and home's
	// composer is its OWN textarea, not the shared Composer component,
	// so the chain is the ref itself (the smoke caught a selector that
	// matched nothing here).
	const cycleTopicField = useCallback(
		(): readonly HTMLElement[] => (topicInputRef.current ? [topicInputRef.current] : []),
		[],
	);
	useFieldCycle(cycleTopicField);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(topicInputRef.current, controller)) topicInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

	/* PRACTICE MODE (owner, 2026-10-04): the graph composer's teach |
	 *  practice switch — practice creates a kind:"practice" session and
	 *  may carry proposition picks from the chain table (the chip above
	 *  the composer opens the picker; the picks seed the opening prompt).
	 *  Not enforcing any input format — the picks are a convenience. */

	/* FINISH DICTATION FIRST (owner, 2026-10-01): Enter may arrive while a
	 * run is live with the topic still deferred in the run's buffer — stop
	 * the run, let the last finals land, THEN read the REF mirror (not the
	 * state closure) and run. Applies before the setup/key guards too, so
	 * an intercepted draft is the complete one. */
	const start = () => {
		if (!dictation.active) {
			void begin();
			return;
		}
		void dictation.finish().then(() => begin());
	};
	const begin = async () => {
		const t = topicRef.current.trim();
		if (!t || startingRef.current) return;
		if (mode === "practice") {
			seedPractice({ topics: t.split(/\s*[,;\n]\s*/).filter(Boolean).slice(0, 12).map((label) => ({ label, claimIds: [] })) });
			router.push("/practice/new");
			return;
		}
		// Unconfigured: the send INTERCEPTS into the setup flow (the draft
		// stays in the textarea; the learner sends it after Save).
		if (!configured) {
			setSetupOpen(true);
			return;
		}
		// The pre-send KEY guards (owner interlude, no-orphan-chats): the
		// models case guards BEFORE creation; the key cases must too — a
		// refused first send would otherwise leave an orphan error-shell
		// chat in the sidebar (the 503 lands only after POST /api/chats
		// already created the record). Zero providers opens connection setup;
		// an unavailable selection with another provider opens its ordinary
		// picker. The server's admission gate remains the belt.
		if (zeroKeys) {
			setSetupOpen(true);
			return;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			openModelPicker();
			return; // Preserve the draft and never create an orphan session.
		}
		startingRef.current = true;
		setBusy(true);
		setStartError(false);
		try {
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			const target = await starterRef.current.start({ title: t }, fetch, JSON.stringify(catalog?.slots.strong));
			router.push(target);
		} catch {
			startingRef.current = false;
			setBusy(false);
			setStartError(true);
		}
	};

	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<span className="font-ui text-sm text-jlt-mute">Home</span>
			</TopBar>
			<div ref={bodyRef} className="relative min-h-0 flex-1 overflow-auto">
				<main className="mx-auto flex w-full max-w-6xl gap-10 px-14 pt-12 pb-10">
					<div className="min-w-0 max-w-[36rem] flex-1">
						<h1 className="mb-5 font-ui text-[32px] font-normal leading-10 tracking-[-0.8px] text-foreground">
							What do you want to <span className="font-title text-[38px] italic">understand?</span>
						</h1>
						{(zeroKeys || !configured) && (
							<div className="mb-2 flex justify-start">
								{zeroKeys ? (
									<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
								) : (
									<button
										type="button"
										data-testid="setup-cta"
										onClick={() => setSetupOpen(true)}
										className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors duration-100 hover:bg-jlt-hover"
									>
										Set up your models
									</button>
								)}
							</div>
						)}
						{startError && <p role="alert" className="mb-2 text-sm text-bad">{OPENING_PROMPT_FAILURE}</p>}
						<form
							data-attachment-composer=""
							data-testid="home-start"
							className="rounded-md border border-border bg-card px-3.5 pt-3 pb-2.5 transition-colors focus-within:border-jlt-mute"
							onSubmit={(e) => {
								e.preventDefault();
								void start();
							}}
						>
							<PathInput
								ref={topicInputRef}
								value={topic}
								onValueChange={(value) => {
									topicRef.current = value;
									setTopic(value);
								}}
								defaultDropTarget
								onKeyDown={(e) => {
									if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
									if (e.key === "Escape" && dictation.active) {
										controller?.claimEscape(e);
										e.preventDefault();
										e.stopPropagation();
										dictation.cancel();
										return;
									}
									if (e.key === "Enter" && !e.shiftKey) {
										e.preventDefault();
										void start();
									}
								}}
								placeholder={mode === "practice" ? "e.g. eigenvalues, diagonalization" : "e.g. why stochastic gradient descent converges"}
								autoFocus
								className="field-sizing-content lh-input jlt-ui-input mb-3 max-h-48 min-h-7 w-full resize-none bg-transparent text-[17px] outline-none placeholder:text-jlt-mute"
							/>
							<div className="flex items-center gap-2">
								<div role="radiogroup" aria-label="Learn or practice" className="inline-flex rounded-sm border border-border bg-jlt-sunk p-0.5">
									{(["learn", "practice"] as const).map((m) => (
										<button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`home-mode-${m}`} onClick={() => setMode(m)}
											className={`rounded-[2px] px-2.5 py-0.5 font-ui text-xs transition-colors ${mode === m ? "bg-jlt-active text-foreground" : "text-jlt-mute hover:text-foreground"}`}>
											{m === "learn" ? "Learn" : "Practice"}
										</button>
									))}
								</div>
								<AttachFilesButton editorRef={topicInputRef} />
								<div className="w-32 min-w-0"><DictationBar dictation={dictation} /></div>
								<button
									type="submit"
									aria-label="Start"
									disabled={(!topic.trim() && !dictation.active) || busy}
									className="ml-auto flex h-8 items-center gap-1.5 rounded-sm bg-foreground px-3 font-ui text-sm font-medium text-background transition-colors duration-100 hover:bg-foreground/90 disabled:bg-jlt-active disabled:text-jlt-faint"
								>
									Start
									<CornerDownLeftIcon className="size-3.5" />
								</button>
							</div>
						</form>
						<ContinueList />
					</div>
					<div className="hidden min-w-0 flex-1 lg:block">
						<HomeKnowledge />
					</div>
				</main>
				<SurfaceRegion target={surfaceTarget} />
			</div>
			<StatsBar turns={[] as TurnUsage[]} />
			<FirstRunTour ready={configured && !zeroKeys && !setupOpen} />
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves: the draft waits in the start box.
				}}
			/>
		</div>
	);
}

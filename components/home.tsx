"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { Clock3Icon, CornerDownLeftIcon, DumbbellIcon } from "lucide-react";
import { GraphView } from "@/components/graph-view";
import { MinimalHome } from "@/components/minimal-home";
import { SetupDialog } from "@/components/setup-dialog";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SidebarToggle } from "@/components/sidebar";
import { StatsBar } from "@/components/stats-bar";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { ChosenDocumentsList } from "@/components/session-documents";
import { cn } from "@/lib/utils";
import { SessionStarter } from "@/components/start-session";
import type { TurnUsage } from "@/src/core";
import { STYLE_GONE_MESSAGE, TeachingStylePicker, useTeachingStyles } from "@/components/teaching-style-picker";
import { StudyTimeOverlay } from "@/components/study-time-overlay";

/**
 * Home — the knowledge graph is the main view, full-bleed edge to edge
 * (owner, graph-view round 1): the canvas owns the whole column, running
 * under the header and the new-session dock, both of which float over it
 * with no gradient scrims. Sessions live in the toggleable sidebar.
 */
export function Home({
	initialConfigured,
	rendering = true,
}: {
	initialConfigured: boolean;
	/** GRAPH RENDERING off (owner, 2026-10-06): the home's main view is
	 * the chains view, not the canvas. Read server-side per navigation —
	 * changing the setting applies on the next visit home. */
	rendering?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const router = useRouter();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/", viewKey: "/", bodyRef, frameRef, panelRef, panelView: ["home"] });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	const [topic, setTopic] = useState("");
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
	const [studyTimeOpen, setStudyTimeOpen] = useState(false);
	const startingRef = useRef(false);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	const [styleGone, setStyleGone] = useState(false);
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
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	const teachingStyles = useTeachingStyles(mode === "teach");
	const styleId = teachingStyles.styleId;
	const [documents, setDocuments] = useState<File[]>([]);
	const documentsRef = useRef<File[]>([]);
	const applyDocuments = (next: File[]) => { documentsRef.current = next; setDocuments(next); };
	const [practiceProps, setPracticeProps] = useState<{ id: string; name: string; statement: string }[]>([]);
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	// The chain table is CONTROLLED off this id set (the lifted pick).
	const pickedIds = useMemo(() => new Set(practiceProps.map((p) => p.id)), [practiceProps]);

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
		// The recorder displays its error; do not start a session with a partial draft.
		void dictation.finish().then(() => begin(), () => {});
	};
	const begin = async () => {
		const t = topicRef.current.trim();
		if (!t || startingRef.current) return;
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
		setStyleGone(false);
		try {
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			const target = await starterRef.current.start({
				title: t,
				...(mode === "practice" ? { kind: "practice" } : styleId ? { styleId } : {}),
				...(practiceProps.length > 0 ? { graphContext: { propositions: practiceProps } } : {}),
			}, fetch, JSON.stringify(catalog?.slots.strong), mode === "teach" ? documentsRef.current : []);
			router.push(target);
		} catch {
			startingRef.current = false;
			setBusy(false);
			if (mode === "teach" && styleId && !(await teachingStyles.reload()).some((style) => style.id === styleId)) {
				setStyleGone(true);
				return;
			}
			setStartError(true);
		}
	};

	return (
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div className="relative min-w-0 flex-1">
			{/* Window-drag strip (merged chrome, owner 2026-09-17): a dedicated
			    mask element, deliberately FIRST in the DOM. Electron's app-region
			    mask resolves by DOM order — a no-drag element subtracts only drag
			    regions that came EARLIER in the tree — not by z-index, so the
			    header's old inline drag region (after <main>) re-added itself over
			    the graph chrome row's carve-out and the buttons dragged the window.
			    Placed first, every carved control (chrome row, node detail card,
			    the toggle) comes later and subtracts correctly. Pure mask: it
			    never needs to receive events — the mask routes the pixels. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />

			{/* The main view — full-bleed (owner, graph-view round 1): no
			    padding on any side; it runs from the sidebar to the right edge
			    and from the bottom to the top, under everything else. With
			    rendering OFF (graph.rendering, owner 2026-10-06) it is the
			    MINIMAL HOME — a quiet knowledge-base summary + the graph
			    chrome's survivors; data, extraction, and the pick flow are
			    untouched, and the chain table stays behind its button. */}
			<div ref={bodyRef} data-page-main-body="" className="absolute inset-0 flex">
			<div className="relative min-w-0 flex-1">
			<main className="absolute inset-0">
				{rendering ? (
					<GraphView
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
					/>
				) : (
					<MinimalHome
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
					/>
				)}
			</main>


			{/* New session — same floating blob as the chat composer, docked
			    OVER the graph (no gradient: the graph runs clean under it to the
			    bottom edge). Matches chat.tsx's DOCK geometry (max-w-[46rem]
			    px-4) so nothing shifts when a session starts (owner). */}
			<div className="pointer-events-none absolute inset-x-0 bottom-0 pb-5">
				<div className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4">
					{/* The pick bar (owner vision, 2026-10-04): the chain
					    table's selection is PERSISTENT — picked
					    propositions show here as a count + Clear in EITHER
					    mode (it survives mode switches; only a practice
					    send consumes it). Practice mode with nothing picked
					    shows the pick HINT so the affordance is discoverable;
					    teaching mode with nothing picked renders nothing. */}
					<ComposerActions
						picker={
							<div className="flex flex-wrap items-center gap-2">
								{(practiceProps.length > 0 || mode === "practice") && (
									<NodePickerControl count={practiceProps.length} onOpen={() => setChainSelectOpen(true)} onClear={() => setPracticeProps([])} />
								)}
								{mode === "teach" && <ChosenDocumentsList documents={documents} onRemove={(file) => applyDocuments(documents.filter((f) => f !== file))} />}
								<button type="button" data-testid="study-time-button" data-icon="start" data-glass="control" onClick={() => setStudyTimeOpen(true)} className="lh-pill flex cursor-pointer items-center gap-1.5 border border-border bg-card font-ui text-xs text-foreground transition-colors hover:bg-accent">
									<Clock3Icon aria-hidden="true" className="text-muted-foreground" />Study time
								</button>
							</div>
						}
						setup={zeroKeys ? (
							<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
						) : (
							!configured && (
											<button
									type="button"
									data-testid="setup-cta"
									onClick={() => setSetupOpen(true)}
									data-glass="control" className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
								>
									Set up your models
								</button>
							)
						)}
					/>
					{startError && <p role="alert" className="mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
					{styleGone && <p role="alert" data-testid="teaching-style-gone" className="mb-2 text-sm text-destructive">{STYLE_GONE_MESSAGE}</p>}
					{mode === "teach" && <TeachingStylePicker styles={teachingStyles.styles} hiddenBuiltins={teachingStyles.hiddenBuiltins} loaded={teachingStyles.loaded} selectedId={styleId} onSelect={teachingStyles.select} reload={teachingStyles.reload} />}
					<form
						data-attachment-composer=""
						data-glass="panel"
						className="flex items-end gap-1.5 rounded-2xl border bg-card p-1.5 shadow-lg"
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
							// Esc ends dictation (the dictate decisions: click-again or
							// Esc) — stopPropagation claims it (keyboard wave A) so
							// the window chain doesn't also abort a turn.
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
						placeholder={mode === "practice" ? "What do you want to practice?" : "What do you want to learn?"}
						autoFocus
						className="field-sizing-content lh-input max-h-48 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
					/>
					<AttachFilesButton
						editorRef={topicInputRef}
						sourceDocuments={mode === "teach" ? { documents, onFiles: applyDocuments } : undefined}
					/>
					{/* No tooltip on the start square — the ↵ glyph is the
					    affordance (owner, subtlety round 2026-09-25). */}
					<button
						type="submit"
						aria-label="Start session"
						data-glass="primary"
						disabled={(!topic.trim() && !dictation.active) || busy}
						className="flex size-10 shrink-0 items-center justify-center rounded-(--lh-radius-2xl-in6) bg-primary text-primary-foreground transition-colors hover:opacity-90 disabled:opacity-40"
					>
						<CornerDownLeftIcon className="size-5" />
					</button>
					</form>
					{/* Same as the chat view's under-composer stats bar (owner) — no
					    session yet, so the LEFT side renders nothing (wave 7 sweep)
					    while the RIGHT keeps the strong-slot control (fix wave: the
					    pills write /api/settings/models). */}
					<StatsBar
						dictationSlot={<DictationBar dictation={dictation} />}
						turns={[] as TurnUsage[]}
						leadingSlot={
							<div className="flex h-7 items-center rounded-full border border-border lh-surface-floating p-0.5 shadow-xs" role="radiogroup" aria-label="Session type" data-testid="home-mode-switch">
								{(["teach", "practice"] as const).map((m) => {
									const selected = mode === m;
									return <button key={m} type="button" role="radio" aria-checked={selected} data-testid={`home-mode-${m}`} data-icon={m === "practice" ? "start" : undefined} onClick={() => { setMode(m); if (m === "practice") applyDocuments([]); }} className={cn("lh-pill flex [--bw:0px] [--pill:1.375rem] items-center justify-center gap-1.5 text-xs font-medium transition-[background-color,color,box-shadow,scale] duration-(--lh-duration) ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none", selected ? "bg-accent text-foreground font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground hover:bg-muted/30")}>
										{m === "practice" ? <DumbbellIcon aria-hidden="true" /> : null}<span>{m === "teach" ? "Teach" : "Practice"}</span>
									</button>;
								})}
							</div>
						}
					/>
				</div>
			</div>

			</div>
			<SurfaceRegion target={surfaceTarget} />
			</div>
			{/* Floating host chrome stays outside page-content coverage, after
			    the region at the same owned-surface rank. The drag mask remains
			    first so later controls retain their Electron no-drag carve-outs. */}
			<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>
			</div>
			<RightPanelRegion regionRef={panelRef} />

			{/* First-run setup (unconfigured): the CTA's target and the send
			    interception's landing surface — stage 1 is the self-contained
			    first-key screen (zero-keys wave); Save never sends — the
			    draft stays for the learner to send (owner 2026-10-09). */}
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves: the draft waits in the composer.
				}}
				/>
			<StudyTimeOverlay open={studyTimeOpen} onClose={() => setStudyTimeOpen(false)} />
		</div>
	);
}

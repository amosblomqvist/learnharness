"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { ChevronDownIcon, DumbbellIcon } from "lucide-react";
import { GraphView } from "@/components/graph-view";
import { MinimalHome } from "@/components/minimal-home";
import { SetupDialog } from "@/components/setup-dialog";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useInteractionLayers, useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SidebarToggle, SidebarToggleSpacer } from "@/components/sidebar";
import { StatsBar } from "@/components/stats-bar";
import { TopBar } from "@/components/top-bar";
import { TopBarRecordingSign } from "@/components/recording-sign";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { Composer } from "@/components/composer";
import { SessionStarter } from "@/components/start-session";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import type { ChatKind, TurnUsage } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { PluginMountPoint, usePlugins } from "@/components/plugins";
import { SessionKindIcon } from "@/components/session-kind-icon";
import { GRAPH_RECORD_ID, kindCatalog, kindsForRecord, type HomeRecord } from "@/components/session-kind-catalog";

/** Home's shown record, persisted client-side (stage C, owner C2). */
const HOME_RECORD_KEY = "lh:home-record";
const noHomeRecordSubscription = () => () => {};
const homeRecordOnServer = () => undefined;
function readHomeRecord(): string {
	try { return window.localStorage?.getItem(HOME_RECORD_KEY) || GRAPH_RECORD_ID; }
	catch { return GRAPH_RECORD_ID; }
}

const RECORD_SLOT = "min-w-0 max-w-[min(16rem,35%)] shrink-0";
const RECORD_TRIGGER = "flex h-7 max-w-full items-center gap-1 rounded-md border border-border/60 px-2 text-xs";

function RecordSwitcherLabel({ label }: { label: string }) {
	return <>
		<span className="min-w-0 truncate">{label}</span>
		<ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
	</>;
}

/**
 * The record switcher (stage C, owner C2/J1): a compact dropdown in the home
 * header next to the sidebar toggle. Rendered by Home only when a plugin
 * record view exists besides the graph — never a one-entry dropdown.
 */
function RecordSwitcher({ records, current, onPick, refocus }: { records: readonly HomeRecord[]; current: HomeRecord; onPick: (id: string) => void;
	/** The record just picked. Its bar can hold another switcher, which takes the focus. */
	refocus: RefObject<string | null> }) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (refocus.current === current.id) triggerRef.current?.focus();
	}, [refocus, current.id]);
	const interactions = useInteractionLayers();
	useEffect(() => {
		if (!open) return;
		const dismissOutside = (event: PointerEvent) => {
			const menu = document.querySelector<HTMLElement>('[data-testid="home-record-menu"]');
			if (!interactions.isElementEligible(menu)) return;
			if (!(event.target instanceof Node) || menu?.contains(event.target) || triggerRef.current?.contains(event.target)) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", dismissOutside);
		return () => document.removeEventListener("pointerdown", dismissOutside);
	}, [open, interactions]);
	return <>
		<button
			ref={triggerRef}
			type="button"
			data-testid="home-record-switcher"
			aria-controls={open ? "home-record-options" : undefined}
			aria-expanded={open}
			aria-label={`Shown record: ${current.label}`}
			onClick={() => setOpen((value) => !value)}
			className={`${RECORD_TRIGGER} lh-no-drag bg-background/80 text-muted-foreground transition-colors hover:text-foreground`}
		>
			<RecordSwitcherLabel label={current.label} />
		</button>
		{open && <MenuShell
			anchorRef={triggerRef}
			testid="home-record-menu"
			preferredSide="down"
			align="left"
			onClose={(reason) => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}
			menuClass="flex w-56 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
		>
			<div id="home-record-options" role="group" aria-label="Shown record" className="contents">
			{records.map((record) => (
				<button
					key={record.id}
					type="button"
					aria-pressed={record.id === current.id}
					data-testid={`home-record-${record.id}`}
					onClick={() => { if (record.id !== current.id) refocus.current = record.id; onPick(record.id); setOpen(false); triggerRef.current?.focus(); }}
					className={"flex items-center rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-accent " + (record.id === current.id ? "bg-accent text-foreground" : "text-foreground")}
				>
					<span className="min-w-0 truncate">{record.label}</span>
				</button>
			))}
			</div>
		</MenuShell>}
	</>;
}

/** Publishes the composer dock's height to its siblings, so the record view can
 *  leave room for it (`.lh-home-record-scroll`). */
function publishDockHeight(dock: HTMLDivElement | null) {
	const home = dock?.parentElement;
	if (!dock || !home || typeof ResizeObserver === "undefined") return;
	// Reports once on observing, before the first paint.
	const observer = new ResizeObserver(() => home.style.setProperty("--lh-home-dock-height", `${dock.offsetHeight}px`));
	observer.observe(dock);
	return () => { observer.disconnect(); home.style.removeProperty("--lh-home-dock-height"); };
}

/** Moves the record view's tail to the end of content that overflows the
 *  plugin's mount. The mount's layout is the plugin's, so nothing is added
 *  inside it. Overflow has no event of its own, and a small one stays under the
 *  composer without making the view scroll, so any change inside the mount
 *  measures again, at most once a frame. */
function followRecordEnd(scroller: HTMLDivElement | null) {
	const mount = scroller?.querySelector<HTMLElement>(":scope > [data-plugin-mount]"), tail = scroller?.lastElementChild as HTMLElement | null;
	if (!scroller || !mount || !tail || typeof ResizeObserver === "undefined") return;
	let frame = 0;
	const update = () => {
		cancelAnimationFrame(frame);
		frame = 0;
		const spills = getComputedStyle(mount).overflowY === "visible";
		tail.style.top = `${spills ? Math.max(0, mount.scrollHeight - mount.clientHeight) : 0}px`;
	};
	const soon = () => { frame ||= requestAnimationFrame(update); };
	const sizes = new ResizeObserver(update);
	// The mount holds the element the plugin draws in, which keeps the mount's
	// size whatever it contains. So its children are watched too.
	const watch = () => { sizes.disconnect(); for (const element of [mount, ...mount.querySelectorAll(":scope > *, :scope > * > *")]) sizes.observe(element); };
	const changes = new MutationObserver((records) => {
		if (records.some((record) => record.type === "childList" && (record.target === mount || record.target.parentNode === mount))) watch();
		soon();
	});
	changes.observe(mount, { subtree: true, childList: true, characterData: true, attributes: true });
	// Growth that changes no markup: images, typing, and the end of animations.
	const late = ["load", "input", "transitionend", "animationend"];
	for (const type of late) mount.addEventListener(type, soon, true);
	scroller.addEventListener("scroll", update, { passive: true });
	watch();
	return () => {
		cancelAnimationFrame(frame);
		sizes.disconnect();
		changes.disconnect();
		for (const type of late) mount.removeEventListener(type, soon, true);
		scroller.removeEventListener("scroll", update);
	};
}

const TOP_ROW = "pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2";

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
	const [folderFilterSlot, setFolderFilterSlot] = useState<HTMLElement | null>(null);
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
	const startingRef = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => startingRef.current?.abort(), []);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	/* Run end focuses the topic input (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop. Falling edge only; this surface's only
	 * dictation target IS this textarea, so no case-split is needed. */
	const topicInputRef = useRef<HTMLDivElement>(null);
	// Tab navigates INTO the topic composer (owner, keyboard round
	// 2026-10-06): the only text field on this surface.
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
	const [chosenMode, setMode] = useState<ChatKind>("teach");
	/* ONE RECORD AT A TIME (stage C, owner C2): the graph, or an active
	 * plugin record that registered a view. The choice persists; a record
	 * that disappears falls back to the graph (kept in storage for when its
	 * plugin returns). The mode switch lists the kinds writing into it. */
	const { snapshot } = usePlugins();
	const kindsCatalog = useMemo(() => kindCatalog(snapshot), [snapshot]);
	// The saved Home choice is browser-local. Defer only the record body and
	// composer on a hard load; a client-only navigation reads it immediately.
	const [readInitialRecord] = useState(() => {
		let initial: string | undefined;
		return () => initial ??= readHomeRecord();
	});
	const initialRecord = useSyncExternalStore(noHomeRecordSubscription, readInitialRecord, homeRecordOnServer);
	const [pickedRecord, setPickedRecord] = useState<string>();
	const storedRecord = pickedRecord ?? initialRecord;
	const pickRecord = useCallback((id: string) => {
		setPickedRecord(id);
		try { window.localStorage?.setItem(HOME_RECORD_KEY, id); } catch { /* in-memory only */ }
	}, []);
	const homeRecords = kindsCatalog.homeRecords;
	const selected = homeRecords.find((entry) => entry.id === storedRecord);
	const record = selected ?? homeRecords[0]!;
	// A catalog entry is not a mounted view. Only its own frontend can resolve
	// the choice; a settled miss falls back without rewriting the preference.
	const listed = !selected && kindsCatalog.recordKinds.find((entry) => entry.id === storedRecord);
	const ownerLoading = !!listed && snapshot.plugins.some((plugin) => plugin.info.id === listed.pluginId && plugin.phase === "loading");
	const recordPending = storedRecord === undefined || (!selected && (!kindsCatalog.ready || ownerLoading));
	const onGraph = record.id === GRAPH_RECORD_ID;
	const refocusSwitcher = useRef<string | null>(null);
	// Runs after the switcher's own effect. A pick moves the focus in its own
	// commit or not at all, even when that commit has no switcher.
	useLayoutEffect(() => { refocusSwitcher.current = null; });
	const recordBar = !recordPending && "mountTopBar" in record ? record : undefined;
	const kinds = useMemo(() => kindsForRecord(kindsCatalog, record.id), [kindsCatalog, record.id]);
	const mode: ChatKind = kinds.some((kind) => kind.id === chosenMode) ? chosenMode : kinds[0]?.id ?? "teach";
	const shape = kinds.find((kind) => kind.id === mode)?.shape;
	const practiceShaped = shape === "practice";
	const [practiceProps, setPracticeProps] = useState<{ id: string; name: string; statement: string }[]>([]);
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	// The chain table is CONTROLLED off this id set (the lifted pick).
	const pickedIds = useMemo(() => new Set(practiceProps.map((p) => p.id)), [practiceProps]);

	/* FINISH DICTATION FIRST (owner, 2026-10-01): Enter may arrive while a
	 * run is live with the topic still deferred in the run's buffer — stop
	 * the run, let the last finals land, THEN read the REF mirror (not the
	 * state closure) and run. Applies before the setup/key guards too, so
	 * an intercepted draft is the complete one. */
	const start = (captureImages?: CaptureClipboardSubmission) => {
		if (!dictation.active) {
			void begin(captureImages);
			return;
		}
		// The recorder displays its error; do not start a session with a partial draft.
		void dictation.finish().then(() => begin(captureImages), () => {});
	};
	const begin = async (captureImages?: CaptureClipboardSubmission) => {
		if (startingRef.current || recordPending || kinds.length === 0) return;
		const t = topicRef.current.trim();
		const files = captureImages?.().files ?? [];
		if (!t && !files.length) return;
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
		const start = new AbortController();
		startingRef.current = start;
		setBusy(true);
		setStartError(false);
		try {
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			// Picks are graph-only (stage C, C2): a plugin record's
			// sessions start from the learner's words alone.
			const target = await starterRef.current.start({
				title: t,
				...(mode !== "teach" ? { kind: mode } : {}),
				...(onGraph && practiceProps.length > 0 ? { graphContext: { propositions: practiceProps } } : {}),
			}, fetch, JSON.stringify(catalog?.slots.strong), files, start.signal);
			start.signal.throwIfAborted();
			router.push(target);
		} catch {
			startingRef.current = null;
			setBusy(false);
			if (!start.signal.aborted) setStartError(true);
		}
	};

	return (
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div data-lh-panel="main" className="relative min-w-0 flex-1">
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
			<div ref={bodyRef} data-page-main-body="" className={recordBar ? "absolute inset-x-0 top-15 bottom-0 flex" : "absolute inset-0 flex"}>
			<div className="relative min-w-0 flex-1">
			{/* A plugin record's view (stage C, owner C1): the body is the
			    plugin's; the host frames it below the header, scrolling
			    clear of the floating composer. */}
			{recordPending ? null : !onGraph && "mount" in record ? (
				<main className={`absolute inset-0 flex flex-col ${recordBar ? "" : "pt-13"}`} data-testid="home-record-view">
					<div key={record.id} ref={followRecordEnd} data-plugin-view-scroll="" className="lh-home-record-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
						<PluginMountPoint pluginId={record.pluginId} mount={record.mount} label={record.label} />
						<div className="lh-home-record-tail" aria-hidden="true" />
					</div>
				</main>
			) : (
			<main className="absolute inset-0">
				{rendering ? (
					<GraphView
						folderFilterSlot={folderFilterSlot}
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
			)}

			{/* New session — same floating blob as the chat composer, docked
			    OVER the graph (no gradient: the graph runs clean under it to the
			    bottom edge). Matches chat.tsx's DOCK geometry (max-w-[46rem]
			    px-4) so nothing shifts when a session starts (owner). */}
			{kinds.length > 0 && !recordPending && <div ref={publishDockHeight} data-testid="home-dock" className="pointer-events-none absolute inset-x-0 bottom-0 pb-5">
				<div className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4">
					{/* The pick bar (owner vision, 2026-10-04): the chain
					    table's selection is PERSISTENT — picked
					    propositions show here as a count + Clear in EITHER
					    mode (it survives mode switches; only a practice
					    send consumes it). Practice mode with nothing picked
					    shows the pick HINT so the affordance is discoverable;
					    teaching mode with nothing picked renders nothing. */}
					<ComposerActions
						picker={onGraph && (practiceProps.length > 0 || practiceShaped) && (
							<NodePickerControl
								count={practiceProps.length}
								onOpen={() => setChainSelectOpen(true)}
								onClear={() => setPracticeProps([])}
							/>
						)}
						setup={zeroKeys ? (
							<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
						) : (
							!configured && (
								<button
									type="button"
									data-testid="setup-cta"
									onClick={() => setSetupOpen(true)}
									className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
								>
									Set up your models
								</button>
							)
						)}
					/>
					{startError && <p role="alert" className="mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
					<div data-attachment-composer="" className="rounded-2xl border bg-card shadow-lg">
						<Composer
							inputRef={topicInputRef}
							value={topic}
							onChange={(value) => {
								topicRef.current = value;
								setTopic(value);
							}}
							onSend={start}
							onStop={() => {}}
							busy={false}
							starting={busy}
							canSend={!!topic.trim() || dictation.active}
							sendLabel="Start session"
							onEscape={dictation.active ? dictation.cancel : undefined}
							placeholder={shape === "free" ? "Ask anything…" : practiceShaped ? "What do you want to practice?" : "What do you want to learn?"}
							autoFocus
						/>
					</div>
					{/* Same as the chat view's under-composer stats bar (owner) — no
					    session yet, so the LEFT side renders nothing (wave 7 sweep)
					    while the RIGHT keeps the strong-slot control (fix wave: the
					    pills write /api/settings/models). */}
					<StatsBar
						dictationSlot={<DictationBar dictation={dictation} disabled={busy} />}
						turns={[] as TurnUsage[]}
						leadingSlot={kinds.length > 1 ? (
							<div className="flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5" data-testid="home-mode-switch">
								{kinds.map((kind) => (
									<button
										key={kind.id}
										type="button"
										data-testid={`home-mode-${kind.id}`}
										aria-pressed={mode === kind.id}
										onClick={() => setMode(kind.id)}
										className={
											"flex min-w-0 items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] uppercase tracking-wider transition-colors " +
											(mode === kind.id
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground")
										}
									>
										{kind.id === "practice" ? <DumbbellIcon aria-hidden="true" className="size-3" />
											: kind.icon ? <SessionKindIcon icon={kind.icon} className="size-3" /> : null}
										<span className="min-w-0 truncate">{kind.label}</span>
									</button>
								))}
							</div>
						) : undefined}
					/>
				</div>
			</div>}

			{/* Match the header's geometry and paint order over the composer,
			    without raising the trigger above native graph overlays. */}
			{rendering && onGraph && (
				<div className={TOP_ROW}>
					<SidebarToggleSpacer />
					{/* The switcher paints in host chrome. Reserve the same width
					    here so the graph's filter remains in its own body layer. */}
					{homeRecords.length > 1 && <div aria-hidden="true" className={`${RECORD_SLOT} invisible`}>
						<div className={RECORD_TRIGGER}><RecordSwitcherLabel label={record.label} /></div>
					</div>}
					<div ref={setFolderFilterSlot} data-testid="graph-folder-filter-slot" className="pointer-events-auto empty:hidden" />
				</div>
			)}
			</div>
			<SurfaceRegion target={surfaceTarget} />
			</div>
			{/* Floating host chrome stays outside page-content coverage, after
			    the region at the same owned-surface rank. The drag mask remains
			    first so later controls retain their Electron no-drag carve-outs. */}
			{recordBar?.mountTopBar ? (
				<div className="absolute inset-x-0 top-0">
					<TopBar companionReveal={<RightPanelRevealButton target={surfaceTarget} />}>
						{/* -ml-1: the bar's wider gap would move the switcher sideways
						    from where the floating header has it. */}
						<div className={`${RECORD_SLOT} -ml-1`}>
							<RecordSwitcher records={homeRecords} current={record} onPick={pickRecord} refocus={refocusSwitcher} />
						</div>
						<div key={record.id} data-testid="home-record-top-bar" className="flex min-w-0 flex-1 items-center gap-3 [&>[role=alert]]:truncate">
							<PluginMountPoint pluginId={recordBar.pluginId} mount={recordBar.mountTopBar} label={`${record.label} controls`} />
						</div>
						<TopBarRecordingSign />
					</TopBar>
				</div>
			) : <header style={chromeStyle} className={TOP_ROW}>
				<div className="pointer-events-auto contents">
					<SidebarToggle />
				</div>
				{homeRecords.length > 1 && (
					<div className={`${RECORD_SLOT} pointer-events-auto`}>
						<RecordSwitcher records={homeRecords} current={record} onPick={pickRecord} refocus={refocusSwitcher} />
					</div>
				)}
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>}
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
		</div>
	);
}

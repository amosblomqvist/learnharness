"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useActivity } from "@/components/activity-dock";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { useSettingsSaved } from "@/components/settings-signal";
import { formatTokens } from "@/components/usage-format";
import { Hint } from "@/components/ui/hint";
import { timeAgo } from "@/components/sidebar";
import { resolveSettings } from "@/src/core";

/**
 * The extraction-coverage surfaces (extraction-UX redesign, owner-locked
 * dispatch 2026-09-24): the ring meter in the chat top bar and the coverage
 * block in the sidebar's session context menu — the two replacements for
 * the graph view's coverage panel (components/graph-coverage.tsx, retired
 * with this wave). Coverage is the SAME derivation, scoped to one session:
 * GET /api/chats/[id] now carries `coverage` (Platform's eed4b4e).
 *
 * The ring fills with uncoveredTokens / extractionChunkTokens — the chunk
 * budget the threshold setting (Graph ▸ extractionChunkTokens) pins: the
 * meter is "how close this session is to firing its next extraction run".
 * It DRAINS as a run folds (coverage re-derives per request), pulses while
 * a run is in flight, and vanishes entirely when the graph is off (the
 * master kill-switch means no extraction, so no meter).
 *
 * The manual affordance stays POST /api/graph/coverage/extract {chatId}
 * (409 = already running, BENIGN — the trigger raced us; the dock's
 * start-site nudge seam refreshes either way), behind both surfaces: the
 * menu block's Extract and the ring popover's Extract now (owner,
 * 2026-12-01). Both stand down at the coverage read right after the POST,
 * and both say "Extraction couldn't start" when an accepted run never
 * registered (owner, 2026-12-02).
 */

/** Client-safe mirror of the server's SessionCoverage (src/server/chats.ts
 *  — the GET /api/chats/[id] `coverage` block). */
export interface SessionCoverage {
	/** Coverable (teacher-prose) messages: coveredCount + uncoveredCount. */
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	running: boolean;
	lastFoldedAt: string | null;
}

/** One session's coverage read — null on transport/404 (callers render
 *  nothing rather than a fake zero; the honest-render doctrine). */
async function fetchCoverage(chatId: string): Promise<SessionCoverage | null> {
	try {
		const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`);
		if (!res.ok) return null;
		const body = (await res.json()) as { coverage?: SessionCoverage | null };
		return body.coverage ?? null;
	} catch {
		return null;
	}
}

/** The ring's denominator + visibility, resolved through the SAME core
 *  resolver the server's effective settings use (fix, 2026-10-02): the
 *  meter denominates at exactly the number the extraction trigger waits
 *  for, factory default included. (The old hand-rolled `?? 4096` fallback
 *  had drifted from the then-factory 8192 and filled the ring at half the
 *  truth; the factory is 4096 again since 2026-10-13.) Null on fetch
 *  failure → no ring. */
export interface GraphRead {
	enabled: boolean;
	chunkTokens: number;
}

/** Exported for the render pin (the ringFill precedent): resolves the
 *  raw settings delta to the factory-true graph section. */
export async function fetchGraphRead(): Promise<GraphRead | null> {
	try {
		const res = await fetch("/api/settings");
		if (!res.ok) return null;
		const body = (await res.json()) as { settings?: Parameters<typeof resolveSettings>[0] };
		const graph = resolveSettings(body.settings ?? null).graph;
		return { enabled: graph.enabled, chunkTokens: graph.extractionChunkTokens };
	} catch {
		return null;
	}
}

/** The manual-extract seam, shared by both surfaces. 409 is BENIGN (the
 *  run is already in flight) — "running", not an error. An accepted (202)
 *  run the route found unregistered as it answered (`registered: false`:
 *  refused before any batch, or nothing to do) is "unregistered". "failed"
 *  only on a real failure (transport, 4xx/5xx), where the caller reverts. */
async function requestExtract(chatId: string): Promise<"started" | "unregistered" | "running" | "failed"> {
	try {
		const res = await fetch("/api/graph/coverage/extract", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ chatId }),
		});
		if (res.status === 409) return "running";
		if (!res.ok) return "failed";
		const body = (await res.json().catch(() => null)) as { registered?: unknown } | null;
		return body?.registered === false ? "unregistered" : "started";
	} catch {
		return "failed";
	}
}

/** Nothing left to extract: the surfaces' resting state. */
function fullyCovered(coverage: SessionCoverage): boolean {
	return coverage.uncoveredTokens === 0 && coverage.uncoveredCount === 0;
}

/** Extract, as both surfaces run it (the stand-down rule, owner
 *  2026-12-02): the POST, the dock nudge once the run is registered, then
 *  ONE coverage read — the truth the optimistic "Running" stands down at.
 *  The pipeline registers a run before its first await, so the POST
 *  answers with it registered (a 409 means one already is), and that read
 *  shows it running, or a run already over. `refused`: the route reported
 *  the accepted run unregistered (refuseIfStagesUnready in
 *  src/agent/subagents/extraction.ts — the route only logs the reason) and
 *  the read still finds something uncovered with nothing running — the
 *  surfaces say "Extraction couldn't start". A run that registered and
 *  then failed did start: no line. `coverage` is null when the read failed
 *  (callers keep what they show; no line either). */
async function extractAndRead(
	chatId: string,
	refreshActivity: () => void,
): Promise<{ coverage: SessionCoverage | null; refused: boolean }> {
	const outcome = await requestExtract(chatId);
	refreshActivity();
	const coverage = await fetchCoverage(chatId);
	const refused = outcome === "unregistered" && coverage !== null && !coverage.running && !fullyCovered(coverage);
	return { coverage, refused };
}

/** The refused-run line, shared by both surfaces (owner, 2026-12-02). */
const EXTRACTION_REFUSED_TEXT = "Extraction couldn't start";

// ─── The sidebar context menu's coverage block ──────────────────────────────

/**
 * The info block at the bottom of the session context menu (owner-locked
 * redesign): what the extractor hasn't covered yet, plus the manual Extract
 * affordance — visually separated from Rename/Delete below (those stay the
 * two session-management actions). Fetched ON MENU OPEN (the block mounts
 * with the menu — on-demand, never eagerly), polled at 2s while a run is
 * in flight so the numbers settle live. No coverage (fetch failed, 404):
 * the whole block renders nothing — no fake zeros. Extract follows the
 * ring's stand-down rule (extractAndRead, owner 2026-12-02): "Running"
 * ends at the coverage read right after the POST answers, and a refused
 * run says so until the next click, or the menu closes or retargets (no
 * other read lands meanwhile: the poll runs only while a run is in
 * flight).
 */
export function CoverageMenuBlock({ chatId }: { chatId: string }) {
	const refreshActivity = useActivity().refresh;
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const [extracting, setExtracting] = useState(false); // optimistic until the read after the POST
	const [refused, setRefused] = useState(false);
	// The menu retargets another session in place (sidebar.tsx mounts the
	// block without a key) while a click may be pending: that click's answer
	// must not land on the new one (the retarget effect below resets it).
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;

	const load = useCallback(async () => {
		const next = await fetchCoverage(chatId);
		if (next !== null) setCoverage(next);
	}, [chatId]);

	// On MENU OPEN (the block mounts with the menu — on-demand, never
	// eagerly): one read, then the 2s poll below takes over while running.
	useEffect(() => {
		setExtracting(false);
		setRefused(false);
		void load();
	}, [load]);

	// While a run is in flight the block polls at 2s (the old panel's
	// open-only cadence, bounded to the running state) — the numbers
	// settle live and the block ends in "fully extracted".
	// ACCEPTED BY DESIGN (owner, 2026-10-02): the ring drains per fold,
	// and the events channel is per phase — that granularity gap is why
	// this bounded, run-scoped poll stays.
	useEffect(() => {
		if (coverage?.running !== true) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [load, coverage?.running]);

	if (coverage === null) return null;

	const onExtract = async () => {
		setRefused(false);
		setExtracting(true);
		const read = await extractAndRead(chatId, refreshActivity);
		if (chatIdRef.current !== chatId) return;
		if (read.coverage !== null) setCoverage(read.coverage);
		setRefused(read.refused);
		setExtracting(false);
	};
	return (
		<CoverageMenuBody
			coverage={coverage}
			extracting={extracting}
			refused={refused}
			onExtract={() => void onExtract()}
		/>
	);
}

/** The block's presentational core (exported for static-render tests):
 *  the numbers, the running pulse, the refused-run line, and the Extract
 *  affordance with its optimistic "Running" state. */
export function CoverageMenuBody({
	coverage,
	extracting,
	refused = false,
	onExtract,
}: {
	coverage: SessionCoverage;
	/** Click-pending (optimistic) until the coverage read after the POST. */
	extracting: boolean;
	/** The last Extract was accepted but the run never registered. */
	refused?: boolean;
	onExtract: () => void;
}) {
	const busy = coverage.running || extracting;
	const complete = fullyCovered(coverage);
	return (
		<div data-testid="ctx-coverage" className="flex flex-col gap-1 px-2.5 pt-1 pb-2">
			{busy ? (
				<span className="flex items-center gap-1.5 text-muted-foreground" data-testid="ctx-coverage-running">
					<span className="size-1.5 animate-pulse rounded-full bg-foreground/70" aria-hidden />
					extracting…
				</span>
			) : complete ? (
				<span className="text-muted-foreground">fully extracted</span>
			) : (
				<span className="flex flex-col">
					<span className="tabular-nums text-foreground">
						{formatTokens(coverage.uncoveredTokens)} tok uncovered
					</span>
					<span className="tabular-nums text-muted-foreground">
						{coverage.uncoveredCount} message{coverage.uncoveredCount === 1 ? "" : "s"} unextracted
					</span>
				</span>
			)}
			{refused && !busy && !complete && (
				<span role="alert" data-testid="ctx-coverage-refused" className="text-destructive">
					{EXTRACTION_REFUSED_TEXT}
				</span>
			)}
			<button
				type="button"
				data-testid="ctx-extract"
				onClick={onExtract}
				disabled={busy || complete}
				className="flex items-center justify-center rounded-lg border px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
			>
				{busy ? "Running" : "Extract"}
			</button>
		</div>
	);
}

// ─── The chat top bar's ring meter ──────────────────────────────────────────

/** The donut's geometry (pure, exported for tests): the fill fraction
 *  uncovered/chunk, clamped to [0,1] — at 1 the next run fires. */
export function ringFill(uncoveredTokens: number, chunkTokens: number): number {
	if (!(chunkTokens > 0)) return 0;
	return Math.min(1, Math.max(0, uncoveredTokens / chunkTokens));
}

/**
 * The ring meter (owner-locked: "a donut next to the PhaseChip"): how
 * close this session is to its next extraction run. Click → the exact
 * numbers (covered/uncovered tokens, messages, the threshold, the last
 * fold) and Extract now, which runs the pipeline whatever the threshold
 * (owner, 2026-12-01: a short lesson never reaches it on its own). Vanishes
 * entirely while the graph is disabled or before the first successful
 * read. While a run is in flight the ring PULSES (the implementer's visual
 * call per the dispatch — motion is the honest state signal in this app's
 * quiet register; no new chrome).
 *
 * Refresh chains: mount + `refreshKey` (the chat view bumps it at turn
 * settle, riding the existing refetch chains) + a 2s poll while running
 * (resets as the fold drains coverage) + the settings signal (the
 * threshold/kill-switch re-read live) + one read each time the popover
 * opens.
 */
export function CoverageRing({ chatId, refreshKey = 0 }: { chatId: string; refreshKey?: number }) {
	const refreshActivity = useActivity().refresh;
	const [graph, setGraph] = useState<GraphRead | null>(null);
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const [open, setOpen] = useState(false);
	const [extracting, setExtracting] = useState(false); // optimistic until the read after the POST
	// The last Extract now was refused; cleared by the next click, a read
	// that finds a run in flight, and closing the popover (the menu block's
	// state dies with the menu). Not by opening it: a refusal that lands
	// while the popover is closed shows when it reopens.
	const [refused, setRefused] = useState(false);
	const [nonce, setNonce] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const close = () => {
		setOpen(false);
		setRefused(false);
	};
	const popupLayer = usePopoverDismiss(rootRef, open && graph !== null && graph.enabled && coverage !== null, close, { layerRootRef: panelRef });

	// The activity/refresh chain (the dispatch's seam): runs can fire from
	// OTHER surfaces (the sidebar menu's Extract, the turn pipeline, another
	// tab) — no turn-settle bump announces those to this page. The dock's
	// feed knows; a run for THIS session appearing or settling in it
	// re-reads coverage (same runs-empty-transition the graph view rides).
	const feed = useActivity().feed;
	const runHere = feed.extractions.some((run) => run.chatId === chatId);

	useSettingsSaved((section) => {
		if (section === "graph") setNonce((n) => n + 1);
	});

	useEffect(() => {
		let alive = true;
		void fetchGraphRead().then((g) => alive && setGraph(g));
		return () => {
			alive = false;
		};
	}, [nonce]);

	useEffect(() => {
		let alive = true;
		void fetchCoverage(chatId).then((c) => alive && setCoverage(c));
		return () => {
			alive = false;
		};
	}, [chatId, refreshKey, nonce, runHere]);

	// While a run is in flight: poll at 2s so the ring DRAINS as folds land
	// and settles at zero when the run completes (the "resets on
	// completion" requirement — coverage re-derives per request).
	// ACCEPTED BY DESIGN (owner, 2026-10-02): the ring drains per fold,
	// and the events channel is per phase — that granularity gap is why
	// this bounded, run-scoped poll stays.
	useEffect(() => {
		if (coverage?.running !== true) return;
		const timer = setInterval(() => {
			void fetchCoverage(chatId).then((c) => {
				if (c !== null) setCoverage(c);
			});
		}, 2000);
		return () => clearInterval(timer);
	}, [chatId, coverage?.running]);

	// A run seen in flight (from any surface) makes "couldn't start" stale.
	useEffect(() => {
		if (coverage?.running) setRefused(false);
	}, [coverage?.running]);

	// Popover open: one fresh read, so the numbers are not the last turn
	// settle's. A failed read keeps the numbers on screen (the poll's rule).
	useEffect(() => {
		if (!open) return;
		let alive = true;
		void fetchCoverage(chatId).then((c) => {
			if (alive && c !== null) setCoverage(c);
		});
		return () => {
			alive = false;
		};
	}, [chatId, open]);

	// Vanishes entirely when the graph is off, or before the first honest
	// read (no fake zeros — the doctrine).
	if (graph === null || !graph.enabled || coverage === null) return null;

	// Extract now: the context-menu block's seam, optimistic "Running" and
	// stand-down rule (extractAndRead): the optimistic state ends at the
	// read right after the POST. The ring outlives the popover, so it must
	// not wait for a change that may never come.
	const onExtract = async () => {
		setRefused(false);
		setExtracting(true);
		const read = await extractAndRead(chatId, refreshActivity);
		if (read.coverage !== null) setCoverage(read.coverage);
		setRefused(read.refused);
		setExtracting(false);
	};
	const fill = ringFill(coverage.uncoveredTokens, graph.chunkTokens);
	return (
		<div ref={rootRef} className="lh-no-drag relative shrink-0">
			<Hint
				// Trimmed (owner, subtlety round 2026-09-25).
				label="How much of this session isn't mapped yet"
				side="bottom"
			>
				<button
					type="button"
					data-testid="coverage-ring"
					onClick={() => (open ? close() : setOpen(true))}
					aria-expanded={open}
					className="relative flex size-5 cursor-pointer items-center justify-center transition-opacity hover:opacity-80"
				>
					{/* The donut: track + fill. The whole ring pulses while a run
					    is in flight (motion = the working-state signal). */}
					<CoverageRingGlyph fill={fill} running={coverage.running} />
				</button>
			</Hint>
			{open && (
				<div
					ref={panelRef}
					data-testid="coverage-ring-popover"
					style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
					className="absolute top-full right-0 mt-1.5 w-64 rounded-xl border bg-card p-3 text-xs shadow-xl"
				>
					<CoverageRingDetail
						coverage={coverage}
						chunkTokens={graph.chunkTokens}
						extracting={extracting}
						refused={refused}
						onExtract={() => void onExtract()}
					/>
				</div>
			)}
		</div>
	);
}

/** The donut itself (exported for static-render tests): a hairline track
 *  plus the fill arc — uncovered/chunk of the circumference, starting at
 *  12 o'clock. The whole ring pulses while a run is in flight. */
export function CoverageRingGlyph({ fill, running }: { fill: number; running: boolean }) {
	const C = 2 * Math.PI * 6; // r=6 in the 16px viewBox
	return (
		<svg
			viewBox="0 0 16 16"
			className={running ? "size-full animate-pulse" : "size-full"}
			aria-hidden="true"
		>
			<circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-border" />
			<circle
				cx="8"
				cy="8"
				r="6"
				fill="none"
				strokeWidth="2.5"
				className="stroke-foreground/70"
				strokeDasharray={`${fill * C} ${C}`}
				strokeLinecap="round"
				transform="rotate(-90 8 8)"
			/>
		</svg>
	);
}

/** The popover body (exported for static-render tests): the exact numbers —
 *  covered/uncovered tokens, message coverage, the threshold, the last
 *  fold's age — and Extract now, with the context-menu block's states:
 *  "Running" while busy, resting when nothing is uncovered, and the
 *  refused-run line. */
export function CoverageRingDetail({
	coverage,
	chunkTokens,
	extracting,
	refused = false,
	onExtract,
}: {
	coverage: SessionCoverage;
	chunkTokens: number;
	/** Click-pending (optimistic) until the coverage read after the POST. */
	extracting: boolean;
	/** The last Extract now was accepted but the run never registered. */
	refused?: boolean;
	onExtract: () => void;
}) {
	const busy = coverage.running || extracting;
	const complete = fullyCovered(coverage);
	return (
		<>
			<div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Extraction coverage
			</div>
			<div className="flex flex-col gap-1 text-muted-foreground">
				<div className="flex justify-between gap-2">
					<span>Uncovered</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(coverage.uncoveredTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Covered</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(coverage.coveredTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Messages</span>
					<span className="tabular-nums text-card-foreground">
						{coverage.coveredCount} / {coverage.totalMessages}
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Chunk threshold</span>
					<span className="tabular-nums text-card-foreground">
						{formatTokens(chunkTokens)} tokens
					</span>
				</div>
				<div className="flex justify-between gap-2">
					<span>Last extraction</span>
					<span className="tabular-nums text-card-foreground">
						{coverage.lastFoldedAt ? timeAgo(coverage.lastFoldedAt) : "—"}
					</span>
				</div>
				{busy && (
					<div className="flex justify-between gap-2" data-testid="coverage-ring-running">
						<span>Status</span>
						<span className="text-card-foreground">extracting…</span>
					</div>
				)}
			</div>
			{refused && !busy && !complete && (
				<p role="alert" data-testid="coverage-ring-refused" className="mt-2 text-destructive">
					{EXTRACTION_REFUSED_TEXT}
				</p>
			)}
			<button
				type="button"
				data-testid="coverage-ring-extract"
				onClick={onExtract}
				disabled={busy || complete}
				className="mt-3 flex w-full items-center justify-center rounded-lg border px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
			>
				{busy ? "Running" : "Extract now"}
			</button>
		</>
	);
}
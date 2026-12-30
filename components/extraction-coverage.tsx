"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useActivity } from "@/components/activity-dock";
import { AnchoredPopover } from "./anchored-popover";
import { useSettingsSaved } from "@/components/settings-signal";
import { useServerEvent, useServerResync } from "@/components/server-events";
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
 * start-site nudge seam refreshes either way).
 */

/** Client-safe mirror of the server's SessionCoverage (src/server/chats.ts
 *  — the GET /api/chats/[id] `coverage` block). */
export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	running: boolean;
	lastFoldedAt: string | null;
	lastError?: string | null;
	setupHint?: string;
	/** Plugin session kinds only: the record the session extracts into. */
	record?: { id: string | null; label: string | null; chunkTokens: number | null; available: boolean; extraction?: boolean };
}

/** What the ring measures against (stage C, owner C4): a plugin record's own
 *  chunk budget and switch, or the graph's. "unavailable" = the record's
 *  plugin is disabled or missing (q65) — the ring stays, inert. Null = no
 *  ring (switch off, or no honest read yet). */
export type RingBasis = { status: "ready"; chunkTokens: number } | { status: "unavailable" } | null;
export function ringBasis(coverage: SessionCoverage | null, graph: GraphRead | null): RingBasis {
	if (coverage === null) return null;
	const record = coverage.record;
	if (record && !record.available) return { status: "unavailable" };
	if (record && record.chunkTokens !== null) return record.extraction === false ? null : { status: "ready", chunkTokens: record.chunkTokens };
	if (graph === null || !graph.enabled) return null;
	return { status: "ready", chunkTokens: graph.chunkTokens };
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
 *  for — the old hand-rolled `?? 4096` fallback drifted from the factory
 *  default (8192) and the ring filled at half the truth. Null on fetch
 *  failure → no ring. */
export interface GraphRead {
	enabled: boolean;
	/** graph.rendering — also read by the sidebar logo's label (#1076). */
	rendering: boolean;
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
		return { enabled: graph.enabled, rendering: graph.rendering, chunkTokens: graph.extractionChunkTokens };
	} catch {
		return null;
	}
}

export type RequestExtractResult =
	| { ok: true; started: boolean; running: boolean }
	| { ok: false; error: string };

/** The manual-extract seam, shared by surfaces and unit tests.
 *  202 started → { ok: true, started: true, running: true }
 *  200 nothing uncovered → { ok: true, started: false, running: false }
 *  409 already running (benign) → { ok: true, started: false, running: true }
 *  4xx/5xx/network → { ok: false, error } */
export async function requestExtract(chatId: string): Promise<RequestExtractResult> {
	try {
		const res = await fetch("/api/graph/coverage/extract", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ chatId }),
		});
		if (res.status === 409) {
			return { ok: true, started: false, running: true };
		}
		let body: { started?: unknown; error?: unknown } | null = null;
		try {
			body = (await res.json()) as { started?: unknown; error?: unknown };
		} catch {
			body = null;
		}
		if (res.ok) {
			const started = body?.started === true || res.status === 202;
			return { ok: true, started, running: started };
		}
		const message =
			typeof body?.error === "string" && body.error.trim().length > 0
				? body.error
				: "Could not start extraction.";
		return { ok: false, error: message };
	} catch {
		return { ok: false, error: "Could not reach the server to start extraction." };
	}
}

/** Serialize reads and coalesce any triggers that arrive during a read into
 * one trailing read. In particular, a POST reconciliation must use a read
 * started AFTER the POST, not share a pre-POST snapshot. A slow read still
 * publishes its result even when another poll or activity refresh is due. */
function useCoverageLoader(
	chatId: string,
	apply: (next: SessionCoverage | null, readGeneration: number) => void,
	generation?: { current: number },
) {
	type Read = Promise<void>;
	const sessionRef = useRef<{ active: Read | null; queued: Read | null } | null>(null);
	useEffect(() => {
		const session = { active: null, queued: null };
		sessionRef.current = session;
		return () => { sessionRef.current = null; };
	}, [chatId]);
	return useCallback(() => {
		const session = sessionRef.current;
		if (!session) return Promise.resolve();
		const read = async () => {
			if (sessionRef.current !== session) return;
			session.queued = null;
			const readGeneration = generation?.current ?? 0;
			const next = await fetchCoverage(chatId);
			if (sessionRef.current === session) apply(next, readGeneration);
		};
		if (session.queued) return session.queued;
		const start = () => {
			const active = read().finally(() => {
				if (session.active === active) session.active = null;
			});
			session.active = active;
			return active;
		};
		if (!session.active) return start();
		session.queued = session.active.then(start);
		return session.queued;
	}, [chatId, apply, generation]);
}

// ─── The sidebar context menu's coverage block ──────────────────────────────

/**
 * The info block at the bottom of the session context menu (owner-locked
 * redesign): what the extractor hasn't covered yet, plus the manual Extract
 * affordance — visually separated from Rename/Delete below (those stay the
 * two session-management actions). Fetched on menu open and on activity
 * refresh while mounted, polled at 2s while a run is in flight. No coverage (fetch failed, 404):
 * the whole block renders nothing — no fake zeros.
 */
export function CoverageMenuBlock({ chatId }: { chatId: string }) {
	return <SessionCoverageMenu key={chatId} chatId={chatId} />;
}

function SessionCoverageMenu({ chatId }: { chatId: string }) {
	const { feed, refresh: refreshActivity } = useActivity();
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const lastCoverageRef = useRef<SessionCoverage | null>(null);
	const [extracting, setExtracting] = useState(false); // optimistic until the server responds
	const [actionError, setActionError] = useState<string | null>(null);
	const [statusReadFailed, setStatusReadFailed] = useState(false);
	const submittingRef = useRef(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => { mountedRef.current = false; };
	}, []);

	const applyCoverage = useCallback((next: SessionCoverage | null) => {
		if (next === null) {
			setStatusReadFailed(true);
			return;
		}
		const prev = lastCoverageRef.current;
		// Clear a previous click error only when the server reports new
		// extraction activity or a changed outcome, not on a stale error read.
		if (next.running || (prev && (prev.lastError !== next.lastError || prev.lastFoldedAt !== next.lastFoldedAt))) {
			setActionError(null);
		}
		lastCoverageRef.current = next;
		setStatusReadFailed(false);
		setCoverage(next);
	}, []);
	const load = useCoverageLoader(chatId, applyCoverage);

	// On menu open and on the existing debounced activity refresh, including
	// failures/completions too fast for a running row to appear in the feed.
	useEffect(() => {
		void load();
	}, [load, feed]);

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
	// A plugin record that is unavailable or switched off cannot extract:
	// no Extract affordance that would only be refused (stage C, C4).
	if (coverage.record && (!coverage.record.available || coverage.record.extraction === false)) return null;

	const onExtract = async () => {
		if (submittingRef.current) return;
		submittingRef.current = true;
		setActionError(null);
		setStatusReadFailed(false);
		setExtracting(true);
		try {
			const result = await requestExtract(chatId);
			if (result.ok && result.running) refreshActivity();
			if (!mountedRef.current) return;
			// Reconcile against authoritative coverage, including fast failures.
			// Apply the POST refusal AFTER the read so an older server error
			// cannot replace the current action's more useful error.
			await load();
			if (!mountedRef.current) return;
			if (!result.ok) setActionError(result.error);
		} finally {
			submittingRef.current = false;
			if (mountedRef.current) setExtracting(false);
		}
	};
	return (
		<CoverageMenuBody
			coverage={coverage}
			extracting={extracting}
			error={actionError ?? (statusReadFailed ? "Could not refresh extraction status." : null)}
			onExtract={() => void onExtract()}
		/>
	);
}

/** The block's presentational core (exported for static-render tests):
 *  the numbers, the running pulse, and the Extract affordance with its
 *  optimistic "Running" state. */
export function CoverageMenuBody({
	coverage,
	extracting,
	error,
	onExtract,
}: {
	coverage: SessionCoverage;
	/** Click-pending (optimistic) until the server says running. */
	extracting: boolean;
	error?: string | null;
	onExtract: () => void;
}) {
	const busy = coverage.running || extracting;
	const complete = coverage.uncoveredTokens === 0 && coverage.uncoveredCount === 0;
	const visibleError = !busy ? (error ?? coverage.lastError ?? null) : null;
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
			{visibleError && (
				<span
					data-testid="ctx-coverage-error"
					className="text-[11px] leading-snug text-destructive break-words"
				>
					{visibleError}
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

function fullRingSetupHint(coverage: SessionCoverage, fill: number): string | undefined {
	return !coverage.running && fill === 1 ? coverage.setupHint : undefined;
}

/**
 * The top-bar ring meter shows how close this session is to its next
 * extraction run. Click for the exact numbers (covered/uncovered tokens,
 * messages, the threshold, the last fold). Vanishes while the graph is
 * disabled or before the first successful read. The ring pulses while
 * a run is in flight.
 *
 * Refresh chains: mount + `refreshKey` (the chat view bumps it at turn
 * settle, riding the existing refetch chains) + a 2s poll while running
 * (resets as the fold drains coverage) + the settings signal (threshold,
 * kill-switch, and model/key setup re-read live).
 */
export function CoverageRing({ chatId, refreshKey = 0 }: { chatId: string; refreshKey?: number }) {
	return <SessionCoverageRing key={chatId} chatId={chatId} refreshKey={refreshKey} />;
}

function SessionCoverageRing({ chatId, refreshKey }: { chatId: string; refreshKey: number }) {
	const [graph, setGraph] = useState<GraphRead | null>(null);
	const [coverage, setCoverage] = useState<SessionCoverage | null>(null);
	const [open, setOpen] = useState(false);
	const [nonce, setNonce] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	const anchorRef = useRef<HTMLButtonElement>(null);
	const basis = ringBasis(coverage, graph);
	const ready = basis?.status === "ready";
	useEffect(() => { if (!ready) setOpen(false); }, [ready]);

	// The dock's debounced activity refresh also observes fast runs and
	// preflight failures that never appear as a running row in a feed read.
	const feed = useActivity().feed;
	const setupGeneration = useRef(0);
	const applyCoverage = useCallback((next: SessionCoverage | null, readGeneration: number) => {
		if (next === null) return;
		setCoverage(readGeneration === setupGeneration.current ? next : { ...next, setupHint: undefined });
	}, []);
	const load = useCoverageLoader(chatId, applyCoverage, setupGeneration);

	const refreshRecord = useCallback(() => setNonce((n) => n + 1), []);
	useSettingsSaved((section) => {
		if (section === "graph" || section === "records") refreshRecord();
		else if (section === "models" || section === "agent" || section === "keys") {
			// Setup was saved, but the result is unknown until a fresh read.
			// Keep the numbers and run history, even if that read fails.
			setupGeneration.current++;
			setCoverage((current) => current?.setupHint ? { ...current, setupHint: undefined } : current);
			void load();
		}
	});
	useServerEvent("plugins-changed", refreshRecord);
	useServerResync(refreshRecord);

	useEffect(() => {
		let alive = true;
		void fetchGraphRead().then((g) => alive && setGraph(g));
		return () => {
			alive = false;
		};
	}, [nonce]);

	useEffect(() => {
		void load();
	}, [load, refreshKey, nonce, feed]);

	// While a run is in flight: poll at 2s so the ring DRAINS as folds land
	// and settles at zero when the run completes (the "resets on
	// completion" requirement — coverage re-derives per request).
	// ACCEPTED BY DESIGN (owner, 2026-10-02): the ring drains per fold,
	// and the events channel is per phase — that granularity gap is why
	// this bounded, run-scoped poll stays.
	useEffect(() => {
		if (coverage?.running !== true) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [load, coverage?.running]);

	// Vanishes entirely when the record's extraction is off, or before the
	// first honest read (no fake zeros — the doctrine).
	if (basis === null || coverage === null) return null;
	if (basis.status === "unavailable") {
		return (
			<div className="lh-no-drag relative shrink-0">
				<Hint label="Extraction is paused: this session's record plugin is disabled or not installed" side="bottom">
					<span data-testid="coverage-ring-unavailable" className="relative flex size-5 items-center justify-center opacity-40">
						<CoverageRingGlyph fill={0} running={false} />
					</span>
				</Hint>
			</div>
		);
	}

	const fill = ringFill(coverage.uncoveredTokens, basis.chunkTokens);
	const setupHint = fullRingSetupHint(coverage, fill);
	const label = setupHint ? `Extraction coverage: ${setupHint}` : "How much of this session isn't mapped yet";
	return (
		<div ref={rootRef} className="lh-no-drag relative shrink-0">
			<Hint label={label} side="bottom">
				<button
					ref={anchorRef}
					type="button"
					data-testid="coverage-ring"
					aria-label={label}
					onClick={() => setOpen((o) => !o)}
					aria-expanded={open}
					className="relative flex size-5 cursor-pointer items-center justify-center transition-opacity hover:opacity-80"
				>
					{/* The donut: track + fill. The whole ring pulses while a run
					    is in flight (motion = the working-state signal). */}
					<CoverageRingGlyph fill={fill} running={coverage.running} />
					{setupHint && (
						<span aria-hidden data-testid="coverage-ring-setup" className="pointer-events-none absolute inset-0 grid place-items-center text-[10px] leading-none font-semibold text-muted-foreground">!</span>
					)}
				</button>
			</Hint>
			{open && (
				<AnchoredPopover anchorRef={anchorRef} insideRef={rootRef} title="Extraction coverage" role="region"
					followAnchor focus="none" gap={6} testid="coverage-ring-popover" onClose={() => { setOpen(false); return "closed"; }}
					className="w-64 rounded-xl border bg-card p-3 text-xs shadow-xl">
					<CoverageRingDetail coverage={coverage} chunkTokens={basis.chunkTokens} />
				</AnchoredPopover>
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
 *  fold's age. */
export function CoverageRingDetail({ coverage, chunkTokens }: { coverage: SessionCoverage; chunkTokens: number }) {
	const setupHint = fullRingSetupHint(coverage, ringFill(coverage.uncoveredTokens, chunkTokens));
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
						{coverage.coveredCount} / {coverage.coveredCount + coverage.uncoveredCount}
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
				{coverage.running && (
					<div className="flex justify-between gap-2" data-testid="coverage-ring-running">
						<span>Status</span>
						<span className="text-card-foreground">extracting…</span>
					</div>
				)}
				{setupHint && (
					<div data-testid="coverage-ring-setup-hint" className="mt-1 border-t pt-1.5 text-[11px] leading-snug break-words">
						{setupHint}
					</div>
				)}
				{!coverage.running && coverage.lastError && (
					<div
						data-testid="coverage-ring-error"
						className="mt-1 border-t pt-1.5 text-[11px] leading-snug text-destructive break-words"
					>
						{coverage.lastError}
					</div>
				)}
			</div>
		</>
	);
}
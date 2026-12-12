"use client";

/**
 * Inline widgets (plan D3/D5/D8/D10): a ```widget-spec fence in an assistant
 * message renders as the widget the server built from it. Identity is
 * widgetId(chatId, message timestamp, message-wide fence index, spec text);
 * the record arrives with the page (ChatWidgetsContext) or via
 * GET /api/chats/:id/widgets/:widgetId, refetched on `widget-changed`.
 *
 * The built HTML runs in a sandbox="allow-scripts" iframe (never
 * allow-same-origin) with the app theme resolved into fixed tokens and the
 * frame bridge (resize + runtime errors) injected by the host. Runtime
 * errors go to the builder ("Fix it" → repair), never to the chat.
 */

import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MaximizeIcon, RotateCcwIcon, WrenchIcon, XIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostDialog } from "@/components/host-dialog";
import { useOptionalServerEvent } from "@/components/server-events";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import {
	buildFrameSrcDoc,
	clampHeight,
	INITIAL_FRAME_BRIDGE_STATE,
	reduceFrameBridgeState,
	type FrameBridgeState,
	type HeightBounds,
} from "@/components/artifacts/frame-bridge";
import { MAX_WIDGET_ERROR_LENGTH, MAX_WIDGET_RETRIES, parseWidgetSegments, parseWidgetSpec, widgetFenceIndex, widgetId, type WidgetFence, type WidgetId, type WidgetRecord, type WidgetSource } from "@/src/core";

export const WIDGET_HEIGHT_BOUNDS: HeightBounds = { min: 180, max: 4000 };

/** The chat page's widget records, seeded from the chat record and kept
 *  current by each widget (a remount reads the latest one, no refetch). */
export interface ChatWidgets {
	chatId: string;
	records: Map<string, WidgetRecord>;
}
export const ChatWidgetsContext = createContext<ChatWidgets | null>(null);

/** The assistant text part being rendered: its text and its widgetSource. */
export const WidgetSourceContext = createContext<(WidgetSource & { text: string }) | null>(null);

// ─── fence resolution + theme (pure) ─────────────────────────────────────────

/** The parsed widget fence a rendered code block is, found by the ordinal in
 *  its meta (numberWidgetFences), or null when the parser does not read it as
 *  one (the block then stays a plain code block). */
export function resolveWidgetFence(text: string, meta: string): WidgetFence | null {
	const index = widgetFenceIndex(meta);
	if (index === null) return null;
	const fences = parseWidgetSegments(text).filter((segment): segment is WidgetFence => segment.kind === "widget");
	return fences[index] ?? null;
}

/** App theme token → widget token (the builder's theme contract). */
const WIDGET_TOKENS: ReadonlyArray<readonly [widget: string, app: string]> = [
	["--bg", "--background"],
	["--surface", "--card"],
	["--text", "--foreground"],
	["--text-muted", "--muted-foreground"],
	["--accent", "--lh-accent"],
	["--border", "--border"],
	["--success", "--lh-success"],
	["--error", "--lh-error"],
	["--warning", "--lh-warning"],
	["--font-sans", "--font-prose"],
	["--font-mono", "--font-mono"],
];

/** The `:root{…}` rule injected into a widget, from resolved app values (the
 *  iframe cannot see the parent's variables). Characters that could end the
 *  declaration or the style element are dropped. */
export function widgetThemeCss(read: (property: string) => string): string {
	const clean = (value: string) => value.replace(/[<>{};]/g, "").trim();
	const declarations = WIDGET_TOKENS.map(([widget, app]) => `${widget}:${clean(read(app))}`);
	const scheme = clean(read("color-scheme"));
	if (scheme && scheme !== "normal") declarations.push(`color-scheme:${scheme}`);
	return `:root{${declarations.join(";")}}`;
}

function readWidgetThemeCss(): string {
	if (typeof document === "undefined") return widgetThemeCss(() => "");
	const style = getComputedStyle(document.documentElement);
	return widgetThemeCss((property) => style.getPropertyValue(property));
}

/** The live theme tokens. Appearance applies themes as inline custom
 *  properties/classes on <html> with no event, so watch those attributes;
 *  an unchanged result keeps the same string (no iframe reload). */
function useWidgetThemeCss(): string {
	const [css, setCss] = useState(readWidgetThemeCss);
	useEffect(() => {
		const update = () => setCss(readWidgetThemeCss());
		const observer = new MutationObserver(update);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		media.addEventListener("change", update);
		update();
		return () => {
			observer.disconnect();
			media.removeEventListener("change", update);
		};
	}, []);
	return css;
}

/** The spec's title, also from a partial (streaming) spec. */
function specTitle(specText: string): string | undefined {
	const parsed = parseWidgetSpec(specText);
	if (parsed.ok) return parsed.spec.title;
	const raw = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(specText)?.[1];
	if (!raw) return undefined;
	try {
		const title: unknown = JSON.parse(raw);
		return typeof title === "string" && title.trim() ? title : undefined;
	} catch {
		return undefined;
	}
}

// ─── the live widget ─────────────────────────────────────────────────────────

type WidgetLoad = { kind: "pending" } | { kind: "unknown" } | { kind: "record"; record: WidgetRecord } | { kind: "error"; error: string };

async function widgetRequest(url: string, init?: RequestInit): Promise<{ ok: true; record: WidgetRecord } | { ok: false; status: number; error: string }> {
	try {
		const res = await fetch(url, { cache: "no-store", ...init });
		const body: unknown = await res.json().catch(() => null);
		if (res.ok) return { ok: true, record: body as WidgetRecord };
		const error = typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : `Request failed (${res.status})`;
		return { ok: false, status: res.status, error };
	} catch (err) {
		return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
	}
}

/** One fence → its widget. `fence.index` is per-text; `fenceOffset` (from
 *  the view) makes it message-wide, the server's index. */
export function InlineWidget({ chat, source, fence, fallback }: {
	chat: ChatWidgets;
	source: WidgetSource;
	fence: WidgetFence;
	/** Rendered when the server knows no such widget: a 404 for a fence that
	 *  was already closed when this mounted. */
	fallback: ReactNode;
}) {
	const { chatId, records } = chat;
	const [id, setId] = useState<WidgetId | null>(null);
	const [load, setLoad] = useState<WidgetLoad>({ kind: "pending" });
	/** Why the last retry/repair was refused; the record it left is still shown. */
	const [actionError, setActionError] = useState<string | null>(null);
	const [retriesExhausted, setRetriesExhausted] = useState(false);
	const themeCss = useWidgetThemeCss();
	// A fence that closes while mounted is still being picked up by the server.
	const [closedAtMount] = useState(fence.closed);
	/** Only the response to the latest request (read or action) applies. */
	const latestRequest = useRef(0);
	const index = source.fenceOffset + fence.index;

	useEffect(() => {
		if (!fence.closed) return;
		let live = true;
		widgetId({ chatId, messageTimestamp: source.messageTimestamp, index, specText: fence.specText }).then(
			(next) => { if (live) setId(next); },
			(err: unknown) => { if (live) setLoad({ kind: "error", error: err instanceof Error ? err.message : String(err) }); },
		);
		return () => { live = false; };
	}, [chatId, source.messageTimestamp, index, fence.closed, fence.specText]);

	const accept = useCallback((record: WidgetRecord) => {
		records.set(record.id, record);
		setActionError(null);
		setLoad({ kind: "record", record });
	}, [records]);

	const refetch = useCallback(async (target: WidgetId) => {
		const request = ++latestRequest.current;
		const result = await widgetRequest(`/api/chats/${encodeURIComponent(chatId)}/widgets/${target}`);
		if (request !== latestRequest.current) return;
		if (result.ok) accept(result.record);
		else if (result.status === 404 && closedAtMount) setLoad((current) => (current.kind === "record" ? current : { kind: "unknown" }));
	}, [chatId, accept, closedAtMount]);

	useEffect(() => {
		if (!id) return;
		const known = records.get(id);
		if (known) setLoad({ kind: "record", record: known });
		// A building record may have finished since the page was loaded.
		if (!known || known.status === "building") void refetch(id);
	}, [id, records, refetch]);

	useOptionalServerEvent("widget-changed", (payload) => {
		if (id && payload.chatId === chatId && payload.widgetId === id) void refetch(id);
	});

	const act = async (action: "retry" | "repair", error?: string) => {
		if (!id) return;
		const previous = load.kind === "record" ? load.record : null;
		setActionError(null);
		if (previous) setLoad({ kind: "record", record: { id, specText: previous.specText, status: "building", attempt: 1, startedAt: new Date().toISOString() } });
		const request = ++latestRequest.current;
		const result = await widgetRequest(`/api/chats/${encodeURIComponent(chatId)}/widgets/${id}/${action}`, {
			method: "POST",
			...(error !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ error: error.slice(0, MAX_WIDGET_ERROR_LENGTH) }) } : {}),
		});
		// A newer read (the action's own widget-changed event) supersedes this.
		if (request !== latestRequest.current) return;
		if (result.ok) return accept(result.record);
		// A 429 from retry means the cap (a busy queue answers with a record).
		if (action === "retry" && result.status === 429) setRetriesExhausted(true);
		if (!previous) return setLoad({ kind: "error", error: result.error });
		setLoad({ kind: "record", record: previous });
		setActionError(result.error);
	};

	if (load.kind === "unknown") return fallback;
	const title = specTitle(fence.specText);
	const state: WidgetCardState =
		!fence.closed || load.kind === "pending" ? { kind: "building", title }
		: load.kind === "error" ? { kind: "failed", title, error: load.error, specText: fence.specText }
		: load.record.status === "building" ? { kind: "building", title }
		: load.record.status === "failed" ? { kind: "failed", title, error: load.record.error, specText: load.record.specText, invalidSpec: load.record.kind === "invalid_spec" }
		: { kind: "ready", title: title ?? "Visualization", html: load.record.html };
	const failed = load.kind === "record" && load.record.status === "failed" ? load.record : null;
	// Retry is offered only when the server would act on it.
	const retryable = !retriesExhausted && failed?.kind !== "invalid_spec" && (failed?.retries ?? 0) < MAX_WIDGET_RETRIES;
	return (
		<WidgetCard
			// A new build (retry/repair) is a new document: reset the bridge state.
			key={load.kind === "record" && load.record.status === "ready" ? load.record.builtAt : "pending"}
			state={state}
			themeCss={themeCss}
			actionError={actionError ?? undefined}
			onRetry={id && retryable ? () => void act("retry") : undefined}
			onRepair={id ? (error) => void act("repair", error) : undefined}
		/>
	);
}

// ─── the card (presentational) ───────────────────────────────────────────────

export type WidgetCardState =
	| { kind: "building"; title?: string }
	| { kind: "ready"; title: string; html: string }
	| { kind: "failed"; title?: string; error: string; specText: string; invalidSpec?: boolean };

const iconButton = "flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground";

export function WidgetCard({ state, themeCss, actionError, onRetry, onRepair }: {
	state: WidgetCardState;
	themeCss: string;
	/** A refused retry/repair, shown without replacing the widget. */
	actionError?: string;
	onRetry?: () => void;
	onRepair?: (error: string) => void;
}) {
	const [showSpec, setShowSpec] = useState(false);
	const [fullScreen, setFullScreen] = useState(false);
	const [runtimeError, setRuntimeError] = useState<string | null>(null);
	const srcDoc = useMemo(() => (state.kind === "ready" ? buildFrameSrcDoc(state.html, themeCss) : ""), [state, themeCss]);

	const actionNotice = actionError && (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" role="status" data-testid="widget-action-error">
			<span className="shrink-0 font-medium">Couldn’t rebuild this visualization</span>
			<span className="min-w-0 flex-1 truncate font-mono" title={actionError}>{actionError}</span>
		</div>
	);

	if (state.kind === "building") {
		return (
			<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-building" aria-busy="true">
				<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
					<BrailleSpinner label="Building visualization" />
					{state.title && <span className="truncate text-foreground">{state.title}</span>}
				</div>
				<div className="mt-1 text-sm text-muted-foreground">Building visualization…</div>
			</div>
		);
	}

	if (state.kind === "failed") {
		return (
			<div className="my-4 rounded-xl border bg-card p-4 text-card-foreground" data-testid="widget-failed">
				<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
					<span className="shrink-0">Visualization failed</span>
					{state.title && <span className="truncate text-foreground">{state.title}</span>}
				</div>
				<p className="mt-1 text-sm break-words text-error" data-testid="widget-error">{state.error}</p>
				{state.invalidSpec && (
					<p className="mt-1 text-sm text-muted-foreground" data-testid="widget-invalid-spec">This visualization can’t be rebuilt.</p>
				)}
				{actionNotice}
				<div className="mt-3 flex flex-wrap items-center gap-2">
					{onRetry && (
						<button type="button" className="lh-pill border text-xs [--pill:1.5rem] hover:bg-accent" data-icon="start" data-testid="widget-retry" onClick={(e) => { blurAfterPointerClick(e); onRetry(); }}>
							<RotateCcwIcon aria-hidden="true" />
							Retry
						</button>
					)}
					<button type="button" className="lh-pill border text-xs text-muted-foreground [--pill:1.5rem] hover:bg-accent hover:text-foreground" aria-expanded={showSpec} data-testid="widget-spec-toggle" onClick={() => setShowSpec((v) => !v)}>
						{showSpec ? "Hide spec" : "Show spec"}
					</button>
				</div>
				{showSpec && (
					<pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-background p-3 font-mono text-xs whitespace-pre-wrap break-words" data-testid="widget-spec">{state.specText}</pre>
				)}
			</div>
		);
	}

	return (
		<div className="group/widget relative my-4 min-w-0" data-testid="widget">
			<button type="button" aria-label="Open visualization full-screen" title="Full screen" data-testid="widget-fullscreen" className={`${iconButton} absolute top-0 right-0 z-10 opacity-0 transition-opacity group-hover/widget:opacity-100 focus-visible:opacity-100`} onClick={(e) => { blurAfterPointerClick(e); setFullScreen(true); }}>
				<MaximizeIcon className="size-3.5" />
			</button>
			{actionNotice}
			{runtimeError && (
				<div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-error" data-testid="widget-runtime-error">
					<span className="shrink-0 font-medium">This visualization hit an error</span>
					<span className="min-w-0 flex-1 truncate font-mono" title={runtimeError}>{runtimeError}</span>
					{onRepair && (
						<button type="button" className="lh-pill border border-error/40 font-medium [--pill:1.5rem] hover:bg-error/15" data-icon="start" data-testid="widget-fix" onClick={(e) => { blurAfterPointerClick(e); onRepair(runtimeError); }}>
							<WrenchIcon aria-hidden="true" />
							Fix it
						</button>
					)}
				</div>
			)}
			<WidgetFrame title={state.title} srcDoc={srcDoc} onError={setRuntimeError} />
			<HostDialog
				open={fullScreen}
				onClose={() => { setFullScreen(false); return "closed"; }}
				aria-label={state.title}
				backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
				frame={<div className="flex h-[90vh] supports-[height:1dvh]:h-[90dvh] w-[calc(100vw-2rem)] max-w-6xl flex-col rounded-xl border lh-surface-raised p-4 shadow-lg" onClick={(e) => e.stopPropagation()} />}
			>
				<div className="mb-2 flex items-center justify-between gap-2">
					<span className="truncate text-xs font-medium text-muted-foreground">{state.title}</span>
					<button type="button" aria-label="Close full-screen visualization" title="Close" data-testid="widget-fullscreen-close" className={iconButton} onClick={() => setFullScreen(false)}>
						<XIcon aria-hidden="true" className="size-3.5" />
					</button>
				</div>
				<WidgetFrame title={state.title} srcDoc={srcDoc} fill />
			</HostDialog>
		</div>
	);
}

/** The sandboxed document. Inline it sizes to its content within the
 *  bounds (taller content scrolls inside); `fill` takes its container. */
function WidgetFrame({ title, srcDoc, fill = false, onError }: {
	title: string;
	srcDoc: string;
	fill?: boolean;
	onError?: (message: string) => void;
}) {
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [bridge, setBridge] = useState<FrameBridgeState>(INITIAL_FRAME_BRIDGE_STATE);
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			setBridge((prev) => reduceFrameBridgeState(prev, event.data, WIDGET_HEIGHT_BOUNDS));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);
	useEffect(() => {
		if (bridge.error) onError?.(bridge.error);
	}, [bridge.error, onError]);
	return (
		<iframe
			ref={iframeRef}
			title={title}
			// allow-scripts ONLY — never allow-same-origin: the widget runs code
			// but cannot reach the app's storage, cookies or DOM.
			sandbox="allow-scripts"
			srcDoc={srcDoc}
			className={fill ? "min-h-0 w-full flex-1 bg-transparent" : "block w-full bg-transparent"}
			scrolling={fill ? undefined : "no"}
			style={fill ? undefined : { height: bridge.height ?? clampHeight(360, WIDGET_HEIGHT_BOUNDS) }}
			data-testid="widget-iframe"
		/>
	);
}

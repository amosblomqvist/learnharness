"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon, Maximize2Icon, Minimize2Icon } from "lucide-react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { Toggle } from "@/components/settings/controls";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { ChatActionsContext } from "@/components/chat";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import {
	composeDemoDocument,
	DEMO_INITIAL_HEIGHT,
	DEMO_MAX_HEIGHT,
	DEMO_MIN_HEIGHT,
	demoOwnsMath,
	injectBeforeBodyEnd,
	loadDemoMathRuntime,
	loadedDemoMathRuntime,
} from "@/lib/demo-document";
import type { ArtifactPartProps, DemoResult } from "@/src/core";

/**
 * Demo artifact card (W6): while the part is input-available, a job activity
 * card (the chat view's jobs feed — the job-card idiom); when output-available, the demo
 * runs in a SANDBOXED iframe (sandbox="allow-scripts", no allow-same-origin →
 * no access to app storage/cookies/DOM).
 *
 * The bridge script (contracts.ts "Demo iframe bridge") is auto-injected into
 * every demo by buildDemoSrcDoc — never the model's job: ResizeObserver →
 * postMessage {type:"demo-resize",height} (parent sizes the iframe) and
 * window.onerror → {type:"demo-error",message} (error chip on the card, with
 * a "Send to teacher" button that feeds the error back into the lesson — the
 * fix loop).
 *
 * Formulas (plan §5): the offline KaTeX runtime (lib/demo-document.ts) joins
 * the document at display time, ahead of the bridge — skipped when the demo
 * loads its own typesetter. The stored html is never rewritten.
 *
 * Bridge message handling is a pure function (reduceDemoBridgeState) so
 * tests cover it without a DOM.
 */

// ─── bridge injection + message handling (pure, testable) ───────────────────

export const DEMO_BRIDGE_SCRIPT = `<script>(function(){
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var post=function(){
var b=document.body;
if(!b){send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){new ResizeObserver(post).observe(document.documentElement)}
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){send({type:"demo-error",message:e.message||String(e)})});
window.addEventListener("keydown",function(e){if(e.key==="Escape")send({type:"demo-escape"})});
setTimeout(post,50);
setTimeout(post,400);
})();</script>`;

/** Inject the formula runtime (when given) and then the bridge before the
 *  last </body> (or at the end of a body-less document). */
export function buildDemoSrcDoc(html: string, mathRuntime: string | null = null): string {
	return injectBeforeBodyEnd(composeDemoDocument(html, mathRuntime), DEMO_BRIDGE_SCRIPT);
}

export interface DemoBridgeState {
	height: number | null;
	error: string | null;
}

export const INITIAL_DEMO_BRIDGE_STATE: DemoBridgeState = { height: null, error: null };

/** Pure reducer over incoming postMessage data (contracts.ts DemoBridgeMessage). */
export function reduceDemoBridgeState(state: DemoBridgeState, data: unknown): DemoBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = Math.min(Math.max(Math.round(message.height), DEMO_MIN_HEIGHT), DEMO_MAX_HEIGHT);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-error") {
		const text = typeof message.message === "string" && message.message.trim() ? message.message : "unknown error";
		return text === state.error ? state : { ...state, error: text };
	}
	return state;
}

// ─── the expanded view (pure, testable) ─────────────────────────────────────

/** The smallest an expanded demo is drawn; a taller one scrolls instead. */
export const DEMO_MIN_SCALE = 0.5;

/**
 * How an expanded demo fits its stage (the window minus the card's chrome):
 * drawn at full size when it fits, else scaled down so its whole height
 * shows. The frame is laid out `1 / scale` times wider than the stage, so
 * the scaled demo still spans the full width. The iframe's 1px border on
 * each edge stays outside the reported content height.
 */
export function expandedDemoFit(stage: { width: number; height: number }, contentHeight: number, previousScale = 1) {
	const target = Math.min(1, Math.max(DEMO_MIN_SCALE, (stage.height - 2) / contentHeight));
	// Only ever shrink at one stage size: a wider frame can rewrap the demo
	// shorter, and growing back would oscillate between the two layouts.
	const scale = target < previousScale - 0.005 ? target : previousScale;
	return { scale, frameWidth: Math.max(Math.floor((stage.width - 2) / scale), 0) };
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// ─── the demo card ──────────────────────────────────────────────────────────

/** The demo tool-call box: the part's output is the dispatch ack — the box
 * is the DispatchCard (live status via the chat view's jobs feed). The demo
 * itself renders from the steer message via DemoOutputCard. */
export function DemoCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="demo" />;
}

/** The demo artifact — exported: the steer card renders the delivered
 *  result. `messageId` + `initialInverted` carry the PERSISTED invert
 *  switch (details.ui.inverted via the artifact-ui route, owner 2026-10-07). */
export function DemoOutputCard({
	output,
	messageId,
	initialInverted = false,
}: {
	output: unknown;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const result = output as DemoResult | undefined;
	if (!result || typeof result.html !== "string" || typeof result.title !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Demo completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.html.length === 0;
	if (failed) {
		return (
			<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="demo-card-failed">
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Interactive demo
					<span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>
				</div>
				<p className="mt-2 text-sm text-muted-foreground">{result.notes ?? "The demo could not be built."}</p>
			</div>
		);
	}
	return (
		<DemoFrame title={result.title} html={result.html} messageId={messageId} initialInverted={initialInverted} />
	);
}

function DemoFrame({
	title,
	html,
	messageId,
	initialInverted = false,
}: {
	title: string;
	html: string;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const actions = useContext(ChatActionsContext);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [state, setState] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);
	// Brightness inversion (owner, 2026-10-07): the switch state PERSISTS on
	// the steer record (details.ui.inverted) — seeded here, written through
	// the silent artifact-ui route on toggle. Without a chat page (tests,
	// previews) the toggle stays local-only. The filter rides the iframe
	// element, which carries the card's white backing, so one filter flips
	// page + content together while hue-rotate(180deg) undoes invert's hue
	// flip.
	const [inverted, setInverted] = useState(initialInverted);
	const toggleInverted = (next: boolean) => {
		setInverted(next);
		if (!actions?.chatId || !messageId) return;
		void fetch(`/api/chats/${actions.chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: next } }),
		}).catch(() => {});
	};
	// The formula runtime loads lazily, once per app session. The frame stays
	// empty until it is settled, so the demo starts once, with its math; a
	// failed load runs the demo without math, and the next mount retries.
	// undefined = still loading, null = none (own typesetter, or failed).
	const [mathRuntime, setMathRuntime] = useState<string | null | undefined>(() =>
		demoOwnsMath(html) ? null : loadedDemoMathRuntime(),
	);
	useEffect(() => {
		if (mathRuntime !== undefined) return;
		let live = true;
		void loadDemoMathRuntime().then((runtime) => {
			if (live) setMathRuntime(runtime);
		});
		return () => {
			live = false;
		};
	}, [mathRuntime]);
	const srcDoc = useMemo(
		() => (mathRuntime === undefined ? undefined : buildDemoSrcDoc(html, mathRuntime)),
		[html, mathRuntime],
	);

	// EXPANDED (owner, 2026-12-04): a demo taller than the lesson's visible
	// band never shows whole — the top bar and the question dock take the
	// rest of the window. Expanding lifts THIS card into the browser's top
	// layer (popover) so it covers the window; the iframe never leaves the
	// DOM, so the demo keeps running with its sliders where they were. A
	// demo still taller than the window is scaled down to show whole.
	const cardRef = useRef<HTMLDivElement | null>(null);
	const stageRef = useRef<HTMLDivElement | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [stage, setStage] = useState<{ width: number; height: number } | null>(null);
	const [scale, setScale] = useState(1);
	const layers = useOptionalInteractionLayers();

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			// Only messages from THIS demo's iframe (the sandbox gives it an
			// opaque origin; the window reference still matches).
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			// Escape pressed inside the demo: keys never leave the sandbox.
			if ((event.data as { type?: unknown } | null)?.type === "demo-escape") { setExpanded(false); return; }
			setState((prev) => reduceDemoBridgeState(prev, event.data));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	useIsoLayoutEffect(() => {
		const card = cardRef.current;
		if (!expanded || !card || typeof card.showPopover !== "function") return;
		// Set and shown in one step: an element with the attribute is not
		// rendered until shown, and no frame may paint in between.
		card.setAttribute("popover", "manual");
		card.showPopover();
		return () => {
			try { card.hidePopover(); } catch { /* already hidden */ }
			card.removeAttribute("popover");
		};
	}, [expanded]);

	useIsoLayoutEffect(() => {
		const el = stageRef.current;
		if (!expanded || !el) { setStage(null); return; }
		const measure = () => setStage((prev) => {
			const next = { width: el.clientWidth, height: el.clientHeight };
			return prev && prev.width === next.width && prev.height === next.height ? prev : next;
		});
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [expanded]);

	// A new stage size starts over at full size; within one, only shrink.
	useEffect(() => { setScale(1); }, [stage]);
	useEffect(() => {
		if (!stage || !state.height) return;
		setScale((prev) => expandedDemoFit(stage, state.height!, prev).scale);
	}, [stage, state.height]);

	useEffect(() => {
		if (!expanded) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			// Claimed: the same Escape must not also fold the dock or stop a turn.
			if (layers) layers.claimEscape(event);
			else event.preventDefault();
			setExpanded(false);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [expanded, layers]);

	const fit = expanded && stage && state.height ? expandedDemoFit(stage, state.height, scale) : null;

	return (
		<div
			ref={cardRef}
			data-testid="demo-card"
			data-expanded={expanded ? "" : undefined}
			className={expanded
				// Over the popover's own defaults (centered, fit-content, inset border).
				? "fixed inset-0 z-[200] m-0 flex h-dvh max-h-none w-screen max-w-none flex-col overflow-hidden border-0 bg-card p-4 text-card-foreground"
				: "rounded-xl border bg-card p-4 text-card-foreground"}
		>
			{/* Caption header (owner, 2026-10-07): kind label + title in the
			   label's size/tracking (title normal-case, foreground) — the
			   figure card's grammar plus a name. Switch + download far right. */}
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						interactive demo
					</span>
					<span className="truncate text-xs font-medium tracking-wide text-foreground">{title}</span>
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<Toggle
						checked={inverted}
						onChange={toggleInverted}
						label="Invert demo brightness"
						title="Invert colors"
						discIcon={<InvertDiscIcon className="size-3" />}
					/>
					<button
						type="button"
						aria-label="Download demo as HTML"
						title="Download as HTML"
						// The file carries the formula runtime (no bridge): its math
						// renders offline, like the card.
						onClick={async () => {
								// Still loading (or a failed load): wait for the runtime.
								const runtime = mathRuntime ?? (await loadDemoMathRuntime());
								downloadFile(`${slugFilename(title)}.html`, composeDemoDocument(html, runtime), "text/html");
							}}
						data-testid="demo-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
					<button
						type="button"
						aria-label={expanded ? "Exit the expanded demo" : "Expand the demo to the whole window"}
						aria-pressed={expanded}
						title={expanded ? "Back to the lesson (Esc)" : "Expand to the whole window"}
						onClick={() => setExpanded((open) => !open)}
						data-testid="demo-expand"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						{expanded ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
					</button>
				</div>
			</div>
			{state.error && (
				<DemoErrorChip
					title={title}
					message={state.error}
					onSend={actions ? () => actions.sendText(`The demo "${title}" threw an error: ${state.error}`) : undefined}
				/>
			)}
			{/* The stage: in the lesson a plain wrapper; expanded, the rest of the
			    window — its size is what the demo is fitted to. It scrolls only
			    when the demo is too tall even at the smallest scale. */}
			<div ref={stageRef} data-testid="demo-stage" className={expanded ? "mt-2 min-h-0 flex-1 overflow-auto" : "mt-2"}>
			{/* A transform leaves the frame's layout box at full size: this box
			    takes the size the scaled frame is drawn at. */}
			<div style={fit && state.height ? { width: stage!.width, height: Math.ceil((state.height + 2) * fit.scale), overflow: "hidden" } : undefined}>
			<iframe
				ref={iframeRef}
				title={title}
				// allow-scripts ONLY — no allow-same-origin: the demo can run code
				// but never touch the app's storage, cookies, or DOM.
				sandbox="allow-scripts"
				srcDoc={srcDoc}
				// scrolling OFF (owner, 2026-10-07): the bridge auto-sizes the
				// iframe to its content, so an internal scrollbar can only appear
				// before the first resize lands — and a scrollable iframe TRAPS
				// the wheel (session scrolling stalls over the demo). With
				// scrolling disabled the wheel chains straight to the session.
				scrolling="no"
				className={`block rounded-lg border bg-white ${fit ? "max-w-none origin-top-left" : "w-full"}`}
				// content-box: the bridge reports the CONTENT height — with the
				// preflight's border-box the 2px border would eat into it and clip
				// the bottom of the demo (smoke finding, 2026-10-07).
				style={{
					height: state.height ?? DEMO_INITIAL_HEIGHT,
					boxSizing: "content-box",
					filter: inverted ? "invert(1) hue-rotate(180deg)" : undefined,
					...(fit ? { width: fit.frameWidth, transform: fit.scale < 1 ? `scale(${fit.scale})` : undefined } : null),
				}}
				data-testid="demo-iframe"
			/>
			</div>
			</div>
		</div>
	);
}

export function DemoErrorChip({
	title,
	message,
	onSend,
}: {
	title: string;
	message: string;
	onSend?: () => void;
}) {
	return (
		<div
			className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-error/10 px-3 py-2 text-sm text-error"
			data-testid="demo-error-chip"
		>
			<span className="font-medium">This demo threw an error</span>
			<span className="min-w-0 flex-1 truncate font-mono text-xs" title={message}>
				{message}
			</span>
			{onSend && (
				<button
					type="button"
					onClick={onSend}
					className="rounded-md border border-error/40 px-2 py-1 text-xs font-medium hover:bg-error/15"
					data-testid="demo-error-send"
				>
					Send to teacher
				</button>
			)}
		</div>
	);
}

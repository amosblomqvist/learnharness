"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRightIcon, DownloadIcon } from "lucide-react";
import { Toggle } from "@/components/settings/controls";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { ChatActionsContext } from "@/components/chat";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { DispatchCard, showsToolDispatch } from "@/components/artifacts/dispatch-card";
import { createDockablePageWidget, PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "@/components/dockable-page-widget";
import { isInteractionElementVisible } from "@/components/interaction-layers";
import { findSurfaceBoundary } from "@/components/plugin-surface-targets";
import type { PanelIntent } from "@/components/right-panel-layout";
import { Button } from "@/components/ui/button";
import type { ArtifactPartProps, DemoResult, PluginSurfaceTarget } from "@/src/core";

/**
 * Demo artifact card (W6): while the part is input-available, a job activity
 * card (the chat view's jobs feed — the job-card idiom). The delivered
 * result opens on demand in a sandboxed iframe, in the panel or inline.
 *
 * The bridge script (contracts.ts "Demo iframe bridge") is auto-injected into
 * every demo by buildDemoSrcDoc — never the model's job: ResizeObserver →
 * postMessage {type:"demo-resize",height} (parent sizes the iframe) and
 * window.onerror → {type:"demo-error",message} (error chip on the card, with
 * a "Send to teacher" button that feeds the error back into the lesson — the
 * fix loop). Demos may also post {type:"demo-result",summary} when an
 * exercise finishes; the parent shows a result chip with the same send path.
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
setTimeout(post,50);
setTimeout(post,400);
})();</script>`;

/** Inject the bridge before </body> (or at the end of a body-less document). */
export function buildDemoSrcDoc(html: string): string {
	if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${DEMO_BRIDGE_SCRIPT}</body>`);
	return `${html}${DEMO_BRIDGE_SCRIPT}`;
}

export interface DemoBridgeState {
	height: number | null;
	error: string | null;
	result: string | null;
}

export const INITIAL_DEMO_BRIDGE_STATE: DemoBridgeState = { height: null, error: null, result: null };

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;

/** Pure reducer over incoming postMessage data (contracts.ts DemoBridgeMessage). */
export function reduceDemoBridgeState(state: DemoBridgeState, data: unknown): DemoBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown; summary?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = Math.min(Math.max(Math.round(message.height), MIN_HEIGHT), MAX_HEIGHT);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-error") {
		const text = typeof message.message === "string" && message.message.trim() ? message.message : "unknown error";
		return text === state.error ? state : { ...state, error: text };
	}
	if (message.type === "demo-result") {
		const summary = typeof message.summary === "string" ? message.summary.trim() : "";
		if (!summary) return state;
		return summary === state.result ? state : { ...state, result: summary };
	}
	return state;
}

// ─── the demo card ──────────────────────────────────────────────────────────

/** The demo tool-call box: the part's output is the dispatch ack — the box
 * is the DispatchCard (live status via the chat view's jobs feed). The demo
 * itself renders from the steer message via DemoOutputCard. */
export function DemoCard({ part }: ArtifactPartProps) {
	if (!showsToolDispatch(part)) return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="demo" />;
}

/** The demo artifact — exported: the steer card renders the delivered
 *  result. `messageId` + `initialInverted` carry the PERSISTED invert
 *  switch (details.ui.inverted via the artifact-ui route, owner 2026-10-07). */
export function DemoOutputCard({
	output,
	messageId,
	initialInverted = false,
	pageTarget,
	sourcePending = false,
	restore = false,
	onOpenChange,
}: {
	output: unknown;
	messageId?: string;
	initialInverted?: boolean;
	pageTarget?: PluginSurfaceTarget;
	sourcePending?: boolean;
	restore?: boolean;
	onOpenChange?(id: string, running: boolean): void;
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
		<DemoPresentation title={result.title} html={result.html} messageId={messageId} initialInverted={initialInverted} pageTarget={pageTarget}
			sourcePending={sourcePending} restore={restore} onOpenChange={onOpenChange} />
	);
}

const noPanelSubscription = () => () => {};
const roomAvailable = () => true;

type DemoMount = {
	pageTarget: PluginSurfaceTarget;
	target: HTMLElement;
	dock: DockablePageWidget;
	dispose(): void;
};

function DemoPresentation({ title, html, messageId, initialInverted, pageTarget, sourcePending, restore, onOpenChange }: {
	title: string;
	html: string;
	messageId?: string;
	initialInverted: boolean;
	pageTarget?: PluginSurfaceTarget;
	sourcePending: boolean;
	restore: boolean;
	onOpenChange?(id: string, running: boolean): void;
}) {
	const actions = useContext(ChatActionsContext);
	const original = useRef<HTMLDivElement>(null);
	const live = useRef<DemoMount | null>(null);
	const [mount, setMount] = useState<DemoMount | null>(null);
	const current = mount?.pageTarget === pageTarget ? mount : null;
	const docked = useWidgetDocked(current?.dock);
	const fits = useSyncExternalStore(current?.dock.subscribeCapacity ?? noPanelSubscription, current?.dock.available ?? roomAvailable, roomAvailable);
	const panelSlot = findSurfaceBoundary(pageTarget)?.rightPanel?.region.querySelector("[data-right-panel-mounts]");
	useLayoutEffect(() => () => live.current?.dispose(), [pageTarget]);

	const mountDemo = useCallback((opener: HTMLButtonElement | null) => {
		if (sourcePending) return;
		const boundary = findSurfaceBoundary(pageTarget);
		const panel = boundary?.rightPanel;
		if (!boundary || !panel || !original.current || (opener && !boundary.controller.isElementEligible(opener))) return;
		if (live.current?.pageTarget === boundary.target) {
			if (opener) live.current.dock.openPanel();
			return;
		}
		const intent: PanelIntent | undefined = messageId && boundary.panelView?.[0] === "session" ? { id: ["native-demo", messageId] } : undefined;
		if (!opener && (!intent || !panel.getLayout().entries.some(entry => entry.id[0] === "native-demo" && entry.id[1] === messageId))) return;
		const target = original.current.ownerDocument.createElement("div");
		target.style.display = "contents";
		const retire = () => {
			created.dispose();
			setMount(previous => previous === created ? null : previous);
		};
		const close = () => {
			if (intent) panel.forgetIntent(intent.id);
			retire();
		};
		const dock = createDockablePageWidget({ boundary, target, original: original.current, signal: boundary.signal,
			opener, title: () => title, close, unpinLabel: `Show ${title} inline`, report: console.error,
			memory: intent && { pinned: () => intent, unpinned: () => undefined } });
		if (!dock) return;
		const created: DemoMount = { pageTarget: boundary.target, target, dock, dispose() {
			boundary.signal.removeEventListener("abort", retire);
			dock.dispose();
			target.remove();
			if (live.current === created) {
				live.current = null;
				if (messageId) onOpenChange?.(messageId, false);
			}
		} };
		if (!(opener ? dock.openPanel() : intent && dock.attachRestored(intent))) { created.dispose(); return; }
		live.current = created;
		boundary.signal.addEventListener("abort", retire, { once: true });
		setMount(created);
		if (messageId) onOpenChange?.(messageId, true);
	}, [messageId, onOpenChange, pageTarget, sourcePending, title]);
	useLayoutEffect(() => { if (restore) mountDemo(null); }, [mountDemo, restore]);

	// Keep the existing persisted inversion. Its live value belongs to the
	// transcript card so closing and reopening the iframe doesn't undo it.
	const [inverted, setInverted] = useState(initialInverted);
	const toggleInverted = (next: boolean) => {
		setInverted(next);
		if (sourcePending || !actions?.chatId || !messageId) return;
		void fetch(`/api/chats/${actions.chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: next } }),
		}).catch(() => {});
	};
	return <>
		<div hidden={!!current && !docked}>
			<Button type="button" variant="ghost" data-testid="demo-preview"
				className="group h-auto min-h-10 w-full min-w-0 cursor-pointer rounded-lg border bg-card/60 px-3 py-2.5 text-left hover:bg-accent/70"
				disabled={sourcePending || !panelSlot?.isConnected} aria-label={`Open ${title} in right panel`}
				onClick={event => mountDemo(event.currentTarget)}>
				<DemoHeading title={title}>
					<ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground group-focus-visible:text-foreground" />
				</DemoHeading>
			</Button>
			{docked && !fits && <p role="status" className="mt-1 text-xs text-muted-foreground">Widen the window to show this demo.</p>}
		</div>
		<div ref={original} style={{ display: "contents" }} />
		{current && createPortal(<DemoFrame title={title} html={html} dock={current.dock} docked={docked} inverted={inverted} onInvert={toggleInverted} sourcePending={sourcePending} />, current.target)}
	</>;
}

function DemoHeading({ title, children }: { title: string; children: ReactNode }) {
	return <span className="flex w-full min-w-0 items-center justify-between gap-3">
		<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">Interactive demo</span>
		<span className="flex min-w-0 items-center gap-2">
			<span className="min-w-0 truncate text-right text-xs font-medium tracking-wide text-foreground" title={title}>{title}</span>
			{children}
		</span>
	</span>;
}

function DemoFrame({ title, html, dock, docked, inverted, onInvert, sourcePending }: {
	title: string;
	html: string;
	dock: DockablePageWidget;
	docked: boolean;
	inverted: boolean;
	onInvert(next: boolean): void;
	sourcePending: boolean;
}) {
	const actions = useContext(ChatActionsContext);
	const frameRef = useRef<HTMLDivElement>(null);
	const iframeRef = useRef<HTMLIFrameElement>(null);
	const bridgeWindow = useRef<Window | null>(null);
	const [state, setState] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);
	const srcDoc = useMemo(() => buildDemoSrcDoc(html), [html]);
	useLayoutEffect(() => {
		const source = iframeRef.current?.contentWindow ?? null;
		// An ordinary DOM move keeps the iframe element but creates a new
		// browsing context. Don't attach the old instance's error or size to it.
		if (bridgeWindow.current !== source) {
			bridgeWindow.current = source;
			setState(INITIAL_DEMO_BRIDGE_STATE);
		}
		dock.restoreFocus(() => {
			if (isInteractionElementVisible(frameRef.current)) {
				frameRef.current.scrollIntoView?.({ block: "nearest", inline: "nearest" });
				frameRef.current.focus({ preventScroll: true });
			}
		});
	}, [dock, docked]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			// Only messages from THIS demo's iframe (the sandbox gives it an
			// opaque origin; the window reference still matches).
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			setState((prev) => reduceDemoBridgeState(prev, event.data));
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	return (
		<div ref={frameRef} tabIndex={-1} data-testid="demo-card" className={docked
			? "flex min-h-0 min-w-0 flex-1 flex-col outline-none"
			: "rounded-xl border bg-card p-4 text-card-foreground outline-none"}>
			{!docked && <DemoHeading title={title}>
				<PageWidgetPin dock={dock} title={title} />
			</DemoHeading>}
			{state.error && (
				<DemoErrorChip
					title={title}
					message={state.error}
					onSend={actions && !sourcePending ? () => actions.sendText(`The demo "${title}" threw an error: ${state.error}`) : undefined}
				/>
			)}
			{state.result && (
				<DemoResultChip
					summary={state.result}
					onSend={actions && !sourcePending ? () => actions.sendText(`Results from demo "${title}": ${state.result}`) : undefined}
				/>
			)}
			<iframe
				ref={iframeRef}
				title={title}
				// allow-scripts ONLY — no allow-same-origin: the demo can run code
				// but never touch the app's storage, cookies, or DOM.
				sandbox="allow-scripts"
				srcDoc={srcDoc}
				// The panel provides a viewport; long demos can scroll inside it.
				// Inline the bridge grows the iframe and the lesson owns the wheel.
				scrolling={docked ? "auto" : "no"}
				className={docked ? "block min-h-0 w-full flex-1 bg-white" : "mt-2 w-full rounded-lg border bg-white"}
				style={{
					height: docked ? undefined : state.height ?? 360,
					boxSizing: docked ? undefined : "content-box",
					filter: inverted ? "invert(1) hue-rotate(180deg)" : undefined,
				}}
				data-testid="demo-iframe"
			/>
			<div data-testid="demo-actions" className={docked
				? "flex shrink-0 items-center justify-end gap-1.5 border-t bg-background px-3 py-1.5"
				: "mt-2 flex items-center justify-end gap-1.5"}>
				<Toggle
					checked={inverted}
					onChange={onInvert}
					label="Invert demo brightness"
					title="Invert colors"
					discIcon={<InvertDiscIcon className="size-3" />}
				/>
				<button
					type="button"
					aria-label="Download demo as HTML"
					title="Download as HTML"
					onClick={() => downloadFile(`${slugFilename(title)}.html`, html, "text/html")}
					data-testid="demo-download"
					className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<DownloadIcon className="size-3.5" />
				</button>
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

export function DemoResultChip({
	summary,
	onSend,
}: {
	summary: string;
	onSend?: () => void;
}) {
	return (
		<div
			className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
			data-testid="demo-result-chip"
		>
			<span className="font-medium">Demo result</span>
			<span className="min-w-0 flex-1 truncate font-mono text-xs" title={summary}>
				{summary}
			</span>
			{onSend && (
				<button
					type="button"
					onClick={onSend}
					className="rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent"
					data-testid="demo-result-send"
				>
					Send to teacher
				</button>
			)}
		</div>
	);
}

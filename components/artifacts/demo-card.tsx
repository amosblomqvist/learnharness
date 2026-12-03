"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { Toggle } from "@/components/settings/controls";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { ChatActionsContext } from "@/components/chat-actions";
import { useArtifactInversion } from "@/components/artifacts/artifact-ui";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { ExpandButton, PinButton } from "@/components/pinned-visual";
import { useDemoRuntimes } from "@/components/artifacts/use-demo-runtimes";
import {
	buildDemoDocument,
	type DemoResult,
	type DemoRenderer,
	type DemoRuntimes,
} from "@/src/core";
export { DEMO_BRIDGE_SCRIPT } from "@/src/core";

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
 * Bridge message handling is a pure function (reduceDemoBridgeState) so
 * tests cover it without a DOM.
 */

// ─── bridge injection + message handling (pure, testable) ───────────────────

/** Legacy demos keep their original renderer; new demos opt into the shared kit
 *  (whose vendored runtimes come from loadDemoRuntimes — a lazily fetched chunk). */
export function buildDemoSrcDoc(html: string, renderer?: DemoRenderer, runtimes?: DemoRuntimes): string {
	return buildDemoDocument(html, renderer, runtimes);
}

export interface DemoBridgeState {
	height: number | null;
	error: string | null;
}

export const INITIAL_DEMO_BRIDGE_STATE: DemoBridgeState = { height: null, error: null };

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;

/** Pure reducer over incoming postMessage data (contracts.ts DemoBridgeMessage). */
export function reduceDemoBridgeState(state: DemoBridgeState, data: unknown): DemoBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = Math.min(Math.max(Math.round(message.height), MIN_HEIGHT), MAX_HEIGHT);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-error") {
		const text = typeof message.message === "string" && message.message.trim() ? message.message : "unknown error";
		return text === state.error ? state : { ...state, error: text };
	}
	return state;
}

// ─── the demo card ──────────────────────────────────────────────────────────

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
		<DemoFrame title={result.title} html={result.html} renderer={result.renderer} messageId={messageId} initialInverted={initialInverted} />
	);
}

function DemoFrame({
	title,
	html,
	renderer,
	messageId,
	initialInverted = false,
}: {
	title: string;
	html: string;
	renderer?: DemoRenderer;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const actions = useContext(ChatActionsContext);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [state, setState] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);
	// Brightness inversion, persisted on the steer record. The filter rides
	// the iframe element, which carries the card's white backing, so one
	// filter flips page + content together while hue-rotate(180deg) undoes
	// invert's hue flip.
	const [inverted, toggleInverted] = useArtifactInversion(messageId, initialInverted);
	const { runtimes, failed: runtimesFailed, retry: retryRuntimes } = useDemoRuntimes(html, renderer);
	const srcDoc = useMemo(() => (runtimes ? buildDemoSrcDoc(html, renderer, runtimes) : null), [html, renderer, runtimes]);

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
		<div className={renderer ? "min-w-0 w-full text-card-foreground" : "rounded-xl border bg-card p-4 text-card-foreground"} data-testid="demo-card">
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
						disabled={renderer !== undefined && srcDoc === null}
						onClick={() => {
							if (!renderer) downloadFile(`${slugFilename(title)}.html`, html, "text/html");
							else if (srcDoc !== null) downloadFile(`${slugFilename(title)}.html`, srcDoc, "text/html");
						}}
						data-testid="demo-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
					<PinButton />
					<ExpandButton />
				</div>
			</div>
			{state.error && (
				<DemoErrorChip
					title={title}
					message={state.error}
					onSend={actions ? () => actions.sendText(`The demo "${title}" threw an error: ${state.error}`) : undefined}
				/>
			)}
			{srcDoc === null ? (
				// The kit's vendored libraries are still loading (first demo in
				// this tab): hold the iframe's default footprint so the card
				// does not jump when the document lands.
				<div
					className="mt-2 flex w-full items-center justify-center rounded-lg bg-muted/40 text-xs text-muted-foreground"
					style={{ height: 360 }}
					aria-busy={!runtimesFailed}
					data-testid="demo-loading"
				>
					{runtimesFailed ? (
						<span className="flex items-center gap-2">
							The demo&apos;s libraries could not be loaded.
							<button type="button" onClick={retryRuntimes} data-testid="demo-retry" className="rounded-md border border-border px-2 py-0.5 text-foreground hover:bg-accent">
								Try again
							</button>
						</span>
					) : (
						<span className="animate-pulse">Loading demo…</span>
					)}
				</div>
			) : (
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
					className={renderer ? "mt-2 w-full bg-transparent" : "mt-2 w-full rounded-lg border bg-white"}
					// content-box: the bridge reports the CONTENT height — with the
					// preflight's border-box the 2px border would eat into it and clip
					// the bottom of the demo (smoke finding, 2026-10-07).
					style={{
						height: state.height ?? 360,
						boxSizing: "content-box",
						filter: inverted ? "invert(1) hue-rotate(180deg)" : undefined,
					}}
					data-testid="demo-iframe"
				/>
			)}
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

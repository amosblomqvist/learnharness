"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImagePlus } from "lucide-react";
import { type LhMessage, type SelectionVisualSummary, type TextSelector } from "@/src/core";
import { nativeSelectionAction } from "./selection-action-registry";
import { resolveCitationRange } from "./selection-text";
import { useServerEvent, useServerResync } from "./server-events";

const endpoint = (chat: string, id?: string) => `/api/chats/${encodeURIComponent(chat)}/visualizations${id ? `/${encodeURIComponent(id)}` : ""}`;
async function post(chat: string, body: unknown, id?: string) {
	const response = await fetch(endpoint(chat, id), { method: "POST", headers: { "Content-Type": "application/json", "x-learnharness-visual": "1" }, body: JSON.stringify(body) });
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "Visualization request failed");
	return value;
}

/** Locate the enclosing block, never split a paragraph, formula, or list item.
 * Portals are isolated from the source projection so saved offsets stay stable. */
export function visualizationBlock(viewport: HTMLElement, visual: Pick<SelectionVisualSummary, "messageId" | "selector" | "suggestion">): Element | null {
	if (visual.suggestion !== undefined) {
		return Array.from(viewport.querySelectorAll<HTMLElement>("[data-visual-suggestion]")).find(node =>
			node.dataset.visualSuggestion === visual.suggestion && node.closest("[data-source-message-id]")?.getAttribute("data-source-message-id") === visual.messageId) ?? null;
	}
	const range = resolveCitationRange(viewport, visual.messageId, visual.selector);
	if (!range) return null;
	// Atomic Markdown/formula ranges end in their parent just after the block.
	const endNode = range.endContainer.nodeType === 1 && range.endOffset > 0
		? range.endContainer.childNodes[range.endOffset - 1] ?? range.endContainer : range.endContainer;
	const element = endNode.nodeType === 1 ? endNode as Element : endNode.parentElement;
	const source = element?.closest("[data-source-message-id]");
	if (!element || !source || !viewport.contains(source)) return null;
	// Prefer the nearest complete paragraph/list item. Formula internals and
	// table cells cannot own arbitrary block siblings; use their outer block.
	const block = element.closest("p, li, blockquote, pre, table, h1, h2, h3, h4, h5, h6, .katex-display");
	if (block && source.contains(block)) return block.closest("table") ?? (block.classList.contains("katex-display") ? block.closest("p") ?? block : block);
	let target = element;
	while (target.parentElement && target.parentElement !== source && !target.parentElement.classList.contains("lh-prose")) target = target.parentElement;
	return target === source ? source : target;
}

export function VisualDisclosure({ visual, onAction }: { visual: SelectionVisualSummary; onAction: (visual: SelectionVisualSummary, op: string, open?: boolean) => void }) {
	const base = endpoint(visual.chatId, visual.id);
	const local = visual.id.startsWith("pending_");
	return <details open={visual.open} className="my-3 border-l-2 border-border pl-3" data-selection-visual="" data-testid="selection-visualization"
		onToggle={event => { if (event.currentTarget.open !== visual.open) onAction(visual, "open", event.currentTarget.open); }}>
		<summary className="cursor-pointer select-none text-sm text-muted-foreground">visualization</summary>
		<div className="mt-3 space-y-2">
			{visual.status === "running" && <div role="status" className="text-sm text-muted-foreground">{visual.activity}</div>}
			{visual.error && <p role="alert" className="text-sm text-destructive">{visual.error}</p>}
			{visual.status === "cancelled" && <p className="text-sm text-muted-foreground">Visualization cancelled.</p>}
			{visual.status === "complete" && visual.format === "html" && <iframe title="Interactive visualization" src={`${base}?asset=render`} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-[420px] w-full rounded border border-border bg-background" />}
			{visual.status === "complete" && visual.format === "mp4" && <video controls playsInline preload="metadata" className="max-h-[600px] w-full rounded" src={`${base}?asset=render`} aria-label="Mathematical visualization" />}
			{visual.status === "complete" && (visual.format === "png" || visual.format === "svg") &&
				// Local generated artifacts have dynamic formats and do not use Next image optimization.
				// eslint-disable-next-line @next/next/no-img-element
				<img alt={`Visualization of: ${visual.selector.text.slice(0, 180)}`} src={`${base}?asset=render`} className="max-h-[700px] max-w-full rounded" />}
			<div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
				{visual.status === "running" && !local && <button type="button" onClick={() => onAction(visual, "stop")}>Cancel</button>}
				{(visual.status === "error" || visual.status === "cancelled") && <button type="button" onClick={() => onAction(visual, "retry")}>Retry</button>}
				{visual.status === "complete" && <><a href={`${base}?asset=download`} download>Download visual</a><a href={`${base}?asset=source`} download>Download source</a><span>{visual.renderer}</span></>}
				{visual.usage && <span>{(visual.usage.input + visual.usage.output + visual.usage.cacheRead + visual.usage.cacheWrite).toLocaleString()} tokens</span>}
			</div>
		</div>
	</details>;
}

function AnchoredVisual({ viewport, visual, onAction }: { viewport: HTMLElement; visual: SelectionVisualSummary; onAction: (visual: SelectionVisualSummary, op: string, open?: boolean) => void }) {
	const [host, setHost] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const slot = viewport.ownerDocument.createElement("div");
		slot.dataset.selectionVisual = "";
		let frame: number | undefined;
		const attach = () => {
			const block = visualizationBlock(viewport, visual);
			if (!block) { slot.remove(); setHost(null); return; }
			// An existing sibling is stable; don't reorder multiple visuals or
			// trigger an observer loop when a portal changes its own children.
			const inside = block.tagName === "LI";
			if (!slot.isConnected || slot.parentElement !== (inside ? block : block.parentElement)) {
				if (inside) block.append(slot); else block.after(slot);
			}
			setHost(previous => previous === slot ? previous : slot);
		};
		attach();
		const observer = new MutationObserver(records => {
			if (records.every(record => slot.contains(record.target))) return;
			if (frame !== undefined) return;
			frame = requestAnimationFrame(() => { frame = undefined; attach(); });
		});
		observer.observe(viewport, { childList: true, subtree: true });
		return () => { observer.disconnect(); if (frame !== undefined) cancelAnimationFrame(frame); slot.remove(); };
	}, [viewport, visual.id, visual.messageId, visual.selector.text, visual.selector.start, visual.selector.end, visual.selector.prefix, visual.selector.suffix, visual.suggestion]);
	return host ? createPortal(<VisualDisclosure visual={visual} onAction={onAction} />, host) : null;
}

export function useSelectionVisualizations(chatId: string, viewport: HTMLElement | null, messages: readonly LhMessage[]) {
	const [visuals, setVisuals] = useState<SelectionVisualSummary[]>([]);
	const [actionError, setActionError] = useState<string>();
	const owner = useRef(chatId); owner.current = chatId;
	const generation = useRef(0);
	const pending = useRef(new Map<string, SelectionVisualSummary>());
	const serial = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++serial.current;
		try {
			const response = await fetch(endpoint(chatId));
			if (!response.ok) throw new Error("Could not load visualizations");
			const data = await response.json();
			if (owner.current === chatId && request === serial.current) setVisuals([...data.visualizations, ...pending.current.values()]);
		} catch { /* Keep the saved/optimistic display; resync or a later event retries. */ }
	}, [chatId]);
	useEffect(() => { generation.current++; pending.current.clear(); setVisuals([]); setActionError(undefined); void refresh(); return () => { serial.current++; }; }, [refresh]);
	useServerEvent("selection-visuals-changed", event => { if (event.chatId === chatId) void refresh(); });
	useServerResync(() => void refresh());
	const running = visuals.some(v => v.status === "running");
	useEffect(() => { if (!running) return; const timer = setInterval(() => void refresh(), 2000); return () => clearInterval(timer); }, [running, refresh]);
	const create = useCallback(async (selection: { messageId: string; selector: TextSelector; suggestion?: string }, retryId?: string) => {
		const epoch = generation.current;
		const id = retryId ?? `pending_${crypto.randomUUID()}`;
		const placeholder: SelectionVisualSummary = { version: 1, id, chatId, ...selection, open: true, status: "running", activity: "Preparing visualization…", createdAt: new Date().toISOString() };
		if (!retryId) pending.current.set(id, placeholder);
		setVisuals(items => [...items.filter(v => v.id !== id), placeholder]);
		try {
			const result: SelectionVisualSummary = await post(chatId, retryId ? { op: "retry" } : selection, retryId);
			if (owner.current !== chatId || epoch !== generation.current) return;
			pending.current.delete(id);
			setVisuals(items => [...items.filter(v => v.id !== id && v.id !== result.id), result]);
			void refresh();
		} catch (error) {
			if (owner.current !== chatId || epoch !== generation.current) return;
			const failed: SelectionVisualSummary = { ...placeholder, status: "error", error: error instanceof Error ? error.message : "Could not create visualization" };
			if (!retryId) pending.current.set(id, failed);
			setVisuals(items => items.map(v => v.id === id ? failed : v));
		}
	}, [chatId, refresh]);
	const onAction = useCallback((visual: SelectionVisualSummary, op: string, open?: boolean) => {
		setActionError(undefined);
		const local = visual.id.startsWith("pending_");
		if (op === "retry") {
			if (local) { pending.current.delete(visual.id); setVisuals(items => items.filter(v => v.id !== visual.id)); }
			void create(visual, local ? undefined : visual.id); return;
		}
		if (op === "open") {
			setVisuals(items => items.map(v => v.id === visual.id ? { ...v, open: open! } : v));
			if (local) { pending.current.set(visual.id, { ...visual, open: open! }); return; }
		}
		void post(chatId, { op, ...(open !== undefined ? { open } : {}) }, visual.id).then(() => refresh()).catch(error => { if (owner.current === chatId) { setActionError(error.message); void refresh(); } });
	}, [chatId, create, refresh]);
	const settledIds = useMemo(() => new Set(messages.filter(m => m.role === "assistant" && m.stopReason !== "pending").map(m => m.id)), [messages]);
	const action = useMemo(() => nativeSelectionAction({ id: "create-visual", name: "Create visual", ariaLabel: "Create a visualization of selected text", icon: ImagePlus,
		visible: capture => settledIds.has(capture.messageId),
		disabledLabel: capture => capture.selector.text.length > 8000 ? "Select up to 8,000 characters" : null,
		onSelect: capture => { void create({ messageId: capture.messageId, selector: { ...capture.selector } }); return true; },
	}), [settledIds, create]);
	const content = <>{actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}{viewport && visuals.map(visual => <AnchoredVisual key={visual.id} viewport={viewport} visual={visual} onAction={onAction} />)}</>;
	const suggest = (messageId: string, description: string) => {
		const existing = visuals.find(v => v.messageId === messageId && v.suggestion === description);
		if (existing?.status === "running") return;
		if (existing?.status === "complete") { onAction(existing, "open", true); return; }
		void create({ messageId, selector: { text: description, start: 0, end: description.length, prefix: "", suffix: "" }, suggestion: description }, existing?.id);
	};
	return { action, content, suggest, settled: (id?: string) => !!id && settledIds.has(id),
		isBusy: (id: string, description: string) => visuals.some(v => v.messageId === id && v.suggestion === description && v.status === "running") };

}

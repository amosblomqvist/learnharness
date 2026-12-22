"use client";

/**
 * THE NOTIFICATION CHANNEL'S CLIENT HALF (push-architecture slice 3,
 * 2026-10-02): ONE EventSource("/api/events") per open window, held for
 * the window's lifetime — the channel that retires the app's poll
 * lattice. Every server-initiated change arrives as a named SSE frame;
 * consumers respond by fetching truth (notify → fetch, the architecture's
 * whole trick — see src/core/events.ts and server/events-stream.ts).
 *
 * This file is the ONE place in the app that knows EventSource exists.
 * Auto-reconnect is EventSource's own — never fought, always exploited
 * (openEventsChannel only steps in where EventSource gives up):
 * every (re)open fires the resync callbacks, so a reconnect heals with
 * one ordinary fetch per consumer (a dev-server restart self-heals here).
 *
 * Shape: the provider holds a hub (window-local fan-out — the client twin
 * of the server bus; per-window, NOT globalThis: each window's connection
 * is its own) and wires ONE source into it. The hooks are thin: latest-ref
 * callbacks (events fire between renders — never trust a stale closure)
 * plus hub membership for the component's lifetime.
 *
 * TEST SEAM: `connect` injects the source factory — the hub + wiring are
 * plain functions the tests drive directly (no React, no server); the
 * React glue is an adapter seam like lh:turn-state (untested by
 * precedent, components/session.ts).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SERVER_EVENT_TYPES, type ServerEventType, type ServerEvents } from "@/src/core";

/** The minimal source surface the provider consumes — EventSource behind
 *  this in production, fakes in tests. */
export interface NotifySource {
	close(): void;
	onOpen(cb: () => void): void;
	onEvent(name: string, cb: (data: string) => void): void;
}

const RETRY_MS = 5_000;

/** Is the server itself answering, or a login page in front of it? A static
 *  file is enough: a sign-in proxy guards every path. */
async function probeServer(): Promise<"ok" | "signed-out" | "down"> {
	try {
		const response = await fetch("/manifest.webmanifest", { cache: "no-store", redirect: "manual" });
		if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) return "signed-out";
		if (!response.ok) return "down";
		return response.headers.get("content-type")?.includes("json") ? "ok" : "signed-out";
	} catch {
		return "down";
	}
}

/** EventSource retries a dropped connection itself, but gives up for good on
 *  an HTTP error. Behind a proxy that is a restarting server (502) or an
 *  expired sign-in (401), so probe and open a new one once it answers. */
export function openEventsChannel(onSignedOut: (signedOut: boolean) => void = () => {}): NotifySource {
	const events = new Map<string, (data: string) => void>();
	let opened = () => {};
	let closed = false;
	let probing = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let es: EventSource;
	// Files can answer while events still fail: at most one attempt per RETRY_MS.
	let connectedAt = 0;
	const listen = (name: string, cb: (data: string) => void) => es.addEventListener(name, (ev) => cb((ev as MessageEvent).data));
	const connect = () => {
		connectedAt = Date.now();
		es = new EventSource("/api/events");
		es.onopen = () => { onSignedOut(false); opened(); };
		es.onerror = () => { if (es.readyState === EventSource.CLOSED) void recover(); };
		for (const [name, cb] of events) listen(name, cb);
	};
	const recover = async () => {
		if (closed || probing || es.readyState !== EventSource.CLOSED) return;
		clearTimeout(timer);
		probing = true;
		const state = await probeServer();
		probing = false;
		if (closed) return;
		if (state === "signed-out") onSignedOut(true);
		if (state === "ok" && Date.now() - connectedAt >= RETRY_MS) connect();
		else timer = setTimeout(recover, RETRY_MS);
	};
	const onVisible = () => { if (document.visibilityState === "visible") void recover(); };
	document.addEventListener("visibilitychange", onVisible);
	connect();
	return {
		close: () => {
			closed = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisible);
			es.close();
		},
		onOpen: (cb) => { opened = cb; },
		onEvent: (name, cb) => { events.set(name, cb); listen(name, cb); },
	};
}

/** The per-window fan-out: typed subscriptions over one source. Listener
 *  errors are isolated per the bus's law (one bad consumer never breaks
 *  the window), and dispatch iterates a snapshot (an unsubscribe during
 *  dispatch is safe). */
export function createNotifyHub() {
	const byType = new Map<string, Set<(data: never) => void>>();
	const resyncs = new Set<() => void>();
	return {
		subscribe<K extends ServerEventType>(type: K, cb: (payload: ServerEvents[K]) => void) {
			const set = byType.get(type) ?? new Set<(data: never) => void>();
			byType.set(type, set);
			const slot = cb as unknown as (data: never) => void;
			set.add(slot);
			return () => set.delete(slot);
		},
		/** Resync callbacks: fired on the source's every (re)open — "you may
		 *  have missed events while disconnected; refetch". A consumer that
		 *  mounts while ALREADY open gets no fire (it missed nothing by
		 *  birth); its own mount fetch is its initial truth. */
		onResync(cb: () => void) {
			resyncs.add(cb);
			return () => resyncs.delete(cb);
		},
		/** One named frame arrived: parse, fan out. Unparseable frames are
		 *  dropped loudly — the channel's payloads are tiny and schemaless,
		 *  a bad frame must never half-fire. */
		dispatch(name: string, raw: string) {
			const set = byType.get(name);
			if (!set) return;
			let payload: unknown;
			try {
				payload = JSON.parse(raw);
			} catch (err) {
				console.error(`[events] unparseable frame for ${name}:`, err);
				return;
			}
			for (const cb of [...set]) {
				try {
					(cb as unknown as (data: unknown) => void)(payload);
				} catch (err) {
					console.error(`[events] ${name} handler failed:`, err);
				}
			}
		},
		fireOpen() {
			for (const cb of [...resyncs]) {
				try {
					cb();
				} catch (err) {
					console.error("[events] resync handler failed:", err);
				}
			}
		},
	};
}

/** Wire one source into a hub — the provider's ENTIRE effect body, factored
 *  out so the wiring is testable without React. Returns the disconnect. */
export function wireSource(source: NotifySource, hub: ReturnType<typeof createNotifyHub>): () => void {
	for (const name of SERVER_EVENT_TYPES) source.onEvent(name, (raw) => hub.dispatch(name, raw));
	source.onOpen(() => hub.fireOpen());
	return () => source.close();
}

// ── the React glue ──────────────────────────────────────────────────────────

const EventsContext = createContext<ReturnType<typeof createNotifyHub> | null>(null);

/** Transport adapters may also be mounted in isolation with an injected bridge. */
export function useNotifyHub() { return useContext(EventsContext); }

export function ServerEventsProvider({ children, connect }: { children: ReactNode; connect?: () => NotifySource }) {
	const hub = useMemo(() => createNotifyHub(), []);
	const [signedOut, setSignedOut] = useState(false);
	const open = useCallback(() => connect ? connect() : openEventsChannel(setSignedOut), [connect]);
	useEffect(() => wireSource(open(), hub), [hub, open]);
	return <EventsContext.Provider value={hub}>
		{children}
		{/* Never reload by itself: an unsent draft lives only in the page. */}
		{signedOut && <div role="alert" data-testid="signed-out" className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[1000] mx-auto flex max-w-md items-center gap-3 rounded-xl border bg-card p-3 text-sm shadow-xl">
			<p className="min-w-0 flex-1">You are signed out. Copy any unsent text, then sign in again.</p>
			<button type="button" className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground" onClick={() => window.location.reload()}>Sign in</button>
		</div>}
	</EventsContext.Provider>;
}

/** Subscribe to one event type for this component's lifetime. The callback
 *  is a latest-ref: pass inline closures freely — the freshest render's
 *  closure runs, so state captured at the last completed render is safe to
 *  read (the provider re-stores it every render). */
export function useServerEvent<K extends ServerEventType>(type: K, cb: (payload: ServerEvents[K]) => void): void {
	const hub = useContext(EventsContext);
	if (!hub) throw new Error("useServerEvent requires <ServerEventsProvider>");
	const cbRef = useRef(cb);
	cbRef.current = cb;
	useEffect(() => {
		const off = hub.subscribe(type, (payload) => cbRef.current(payload));
		return () => {
			off();
		};
	}, [hub, type]);
}

/** Refetch truth on every (re)connect of the window's channel — the
 *  self-heal seam for EventSource reconnects and dev-server restarts. */
export function useServerResync(cb: () => void): void {
	const hub = useContext(EventsContext);
	if (!hub) throw new Error("useServerResync requires <ServerEventsProvider>");
	const cbRef = useRef(cb);
	cbRef.current = cb;
	useEffect(() => {
		const off = hub.onResync(() => cbRef.current());
		return () => {
			off();
		};
	}, [hub]);
}

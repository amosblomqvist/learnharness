"use client";

/**
 * THE INTAKE LOCK SCREEN: teaching and practice stay closed until an intake
 * has saved something to memory (server/memory.ts intakeLockState). While
 * locked, home, the Teaching/Practice drafts and every teach or practice
 * session show this card over their main area; the server refuses the same
 * requests with a 403 (code intake_required).
 *
 * Modelled on an identity-verification lock: the card cannot be dismissed
 * (no close button, Escape is taken and does nothing, the backdrop does not
 * close it). It covers the main area only; the sidebar stays usable, so
 * Settings, other sessions and plugin pages remain reachable. The page
 * underneath is made inert, so its composer can neither be focused nor
 * typed into. Its own sidebar toggle and window-drag strip stand in for the
 * page header it covers.
 *
 * Rendered inline as an absolutely positioned child of the page: every
 * locked page's root (or, for a session, the content column) is the main
 * area, so the server-rendered first frame is already locked.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { BookUserIcon, CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarToggle } from "@/components/sidebar";
import { useNotifyHub } from "@/components/server-events";
import { useSettingsSaved } from "@/components/settings-signal";
import { useZeroKeys } from "@/components/setup-cta";
import { useInteractionLayer, useOptionalInteractionLayers } from "@/components/interaction-layers";
import type { IntakeLockState } from "@/src/core";

export const INTAKE_LOCK_ENDPOINT = "/api/memory/intake-lock";
const UNLOCKED: IntakeLockState = { locked: false, resumeChatId: null };

function isLockState(value: unknown): value is IntakeLockState {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return typeof v.locked === "boolean" && (v.resumeChatId === null || typeof v.resumeChatId === "string");
}

/**
 * The live lock state for a page that can be locked. Seeded from the
 * server-rendered value, then re-read on mount (a page restored from the
 * client router cache may be stale), when memory changes (an intake
 * committing, Settings → Memory clearing), on every channel resync, and
 * when the memory, models or keys settings are saved. Only lockable pages
 * get a server-rendered value: without one (an intake page) the hook never
 * reads and stays unlocked.
 */
export function useIntakeLock(initial: IntakeLockState | undefined): IntakeLockState {
	const active = initial !== undefined;
	const [state, setState] = useState<IntakeLockState>(initial ?? UNLOCKED);
	const sequence = useRef(0);
	// A navigation that reuses this component (the draft view switching
	// mode) brings a fresh server-rendered value: take it at once.
	const [seed, setSeed] = useState(initial);
	if (seed !== initial) {
		setSeed(initial);
		if (initial) setState(initial);
	}
	const refresh = useCallback(async () => {
		if (!active) return;
		const ticket = ++sequence.current;
		const res = await fetch(INTAKE_LOCK_ENDPOINT, { cache: "no-store" }).catch(() => null);
		const body: unknown = res?.ok ? await res.json().catch(() => null) : null;
		// A failed read keeps what is shown; a late answer never replaces a newer one.
		if (ticket === sequence.current && isLockState(body)) setState(body);
	}, [active]);
	useEffect(() => {
		if (!active) {
			sequence.current++;
			setState(UNLOCKED);
			return;
		}
		void refresh();
	}, [active, refresh]);
	const hub = useNotifyHub();
	useEffect(() => {
		if (!hub || !active) return;
		const offChange = hub.subscribe("memory-changed", () => void refresh());
		const offResync = hub.onResync(() => void refresh());
		return () => { offChange(); offResync(); };
	}, [hub, active, refresh]);
	useSettingsSaved((section) => {
		if (section === "memory" || section === "models" || section === "keys") void refresh();
	});
	return state;
}

/** The lock for a page: the card while locked, nothing otherwise. */
export function IntakeLock({ state }: { state: IntakeLockState }) {
	return state.locked ? <LockedUnlessSetupFirst resumeChatId={state.resumeChatId} /> : null;
}

/** With no provider connected the setup flow comes first, so the card
 *  waits. Read only while locked: an unlocked page never asks. */
function LockedUnlessSetupFirst({ resumeChatId }: { resumeChatId: string | null }) {
	return useZeroKeys() ? null : <IntakeLockScreen resumeChatId={resumeChatId} />;
}

/** Escape reaches the lock first and is taken without closing anything. */
function LockLayer({ rootRef, focusInitial }: { rootRef: RefObject<HTMLElement | null>; focusInitial: () => void }) {
	useInteractionLayer({ kind: "view", enabled: true, rootRef, onClose: () => "blocked", focusInitial });
	return null;
}

/** Everything beside the lock in its parent goes inert while it is shown,
 *  including what the page adds later (a MutationObserver keeps up). */
function useInertSiblings(rootRef: RefObject<HTMLElement | null>) {
	useLayoutEffect(() => {
		const root = rootRef.current;
		const parent = root?.parentElement;
		if (!root || !parent) return;
		const touched = new Map<Element, boolean>();
		const apply = () => {
			for (const child of Array.from(parent.children)) {
				if (child === root || touched.has(child)) continue;
				touched.set(child, child.hasAttribute("inert"));
				child.setAttribute("inert", "");
			}
		};
		apply();
		const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(apply);
		observer?.observe(parent, { childList: true });
		return () => {
			observer?.disconnect();
			for (const [child, wasInert] of touched) if (!wasInert) child.removeAttribute("inert");
		};
	}, [rootRef]);
}

export function IntakeLockScreen({ resumeChatId }: { resumeChatId: string | null }) {
	const router = useRouter();
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const primaryRef = useRef<HTMLButtonElement>(null);
	const titleId = useId();
	const bodyId = useId();
	useInertSiblings(rootRef);
	const focusInitial = useCallback(() => primaryRef.current?.focus({ preventScroll: true }), []);
	useEffect(() => { focusInitial(); }, [focusInitial]);
	const startNew = () => router.push("/chat/new?mode=intake");
	const primary = resumeChatId ? () => router.push(`/chat/${resumeChatId}`) : startNew;

	return (
		<div
			ref={rootRef}
			role="dialog"
			aria-modal="true"
			aria-labelledby={titleId}
			aria-describedby={bodyId}
			data-testid="intake-lock"
			className="absolute inset-0 flex items-center justify-center bg-background/80 px-4 backdrop-blur-sm"
			style={{ zIndex: 1000 }}
		>
			{controller && <LockLayer rootRef={rootRef} focusInitial={focusInitial} />}
			{/* The covered page header's stand-ins: the window-drag mask first in
			    the DOM (Electron resolves no-drag carve-outs by DOM order), then
			    the sidebar toggle, so a closed sidebar can still be reopened. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />
			<div className="absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</div>
			<section className="settings-dialog-pop w-[440px] max-w-full rounded-md border border-border bg-card px-8 py-7 text-center shadow-xl">
				<div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full border border-border bg-background">
					<BookUserIcon aria-hidden="true" className="size-5 text-muted-foreground" />
				</div>
				<h2 id={titleId} className="font-title text-2xl tracking-tight">Finish your intake to start learning</h2>
				<p id={bodyId} className="mt-2 text-sm text-muted-foreground">
					Teaching and practice unlock after a short intake. The tutor asks a few questions about your background
					and goals, reads any notes you attach, and saves what it learns to Memory, so every lesson starts from
					what you already know.
				</p>
				<ol aria-label="Steps" className="mx-auto mt-5 flex w-fit flex-col gap-2 text-left font-ui text-xs">
					<LockStep done label="Model provider connected" />
					<LockStep done label="Models chosen" />
					<LockStep done={false} label="Intake saved to Memory" />
				</ol>
				<Button ref={primaryRef} type="button" data-testid="intake-lock-primary" onClick={primary} className="mt-6 w-full">
					{resumeChatId ? "Continue intake" : "Start intake"}
				</Button>
				{resumeChatId && (
					<button
						type="button"
						data-testid="intake-lock-start-new"
						onClick={startNew}
						className="mt-2 cursor-pointer font-ui text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
					>
						Start a new intake
					</button>
				)}
				<p className="mt-5 text-[11px] text-muted-foreground/80">
					You can review or edit what&apos;s saved any time in Settings → Memory.
				</p>
			</section>
		</div>
	);
}

function LockStep({ done, label }: { done: boolean; label: string }) {
	return (
		<li className="flex items-center gap-2" data-done={done || undefined}>
			{done ? (
				<span className="flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
					<CheckIcon aria-hidden="true" className="size-3" />
				</span>
			) : (
				<span aria-hidden="true" className="size-4 rounded-full border border-muted-foreground/60" />
			)}
			<span className={done ? "text-muted-foreground" : "text-foreground"}>
				{label}
				<span className="sr-only">{done ? " (done)" : " (to do)"}</span>
			</span>
		</li>
	);
}

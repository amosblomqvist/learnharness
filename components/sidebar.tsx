"use client";

import { startChatDrag } from "@/components/chat-drag";
import { useDoubleClickGuard } from "@/components/double-click-tail";
import { useChatOrganization } from "@/components/chat-organization";
import { ProjectSidebar } from "@/components/project-sidebar";
import { GlobalFileDrop } from "@/components/global-file-drop";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { captureFocus, focusComposer, watchUserMoves } from "@/components/focus-return";
import { renameChat } from "@/components/rename";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import type { ChatDeleteMode, ThemeMode } from "@/src/core";
import { ArchiveIcon, ArchiveRestoreIcon, CheckIcon, DumbbellIcon, PinIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { ActivitySection } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { BrailleSpinner } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { capName, formatLessonTime, fuzzyScore } from "@/src/core";
import { useChatListRefresh } from "@/components/chat-list-refresh";
import { SIDEBAR_COMPACT_ROW, sidebarNameFont } from "@/components/sidebar-folders";
import { useAppearance } from "@/components/settings/appearance";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import type { ChatListItem, ProjectSummary } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { DeployReload } from "@/components/deploy-reload";
import { useVisibleModes } from "@/components/session-modes";
import { useGeneralSettings } from "@/components/general-settings";
import { PluginWidgets } from "@/components/plugins";
import { PluginSidebarActions } from "@/components/plugin-chrome";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { InteractionLayersProvider, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { StartupMessage, type StartupMessageOffer } from "@/components/startup-message";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

const STORAGE_KEY = "lh:sidebar-open";

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { isComposing } from "@/components/ime";

const SIDEBAR_AUTOCLOSE = 928;

/** Below Tailwind's md breakpoint the sidebar is an overlay drawer: closed
 *  on load, closed again after navigating. */
const PHONE_QUERY = "(max-width: 767px)";
const isPhone = () => window.matchMedia?.(PHONE_QUERY).matches ?? false;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			remoteServer?: boolean;
			/** The shared host is on this computer (loopback), so folder paths reach it. */
			hostOnThisComputer?: boolean;
			onCloseRequest?: (cb: () => void) => () => void;
			quitFromHome?: () => Promise<void>;
			getConnection?: () => Promise<{mode: string; url: string}>;
			setConnection?: (url: string | null) => Promise<{ok: boolean; error?: string}>;
			openConnection?: () => Promise<void>;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			expandWindow: () => void;
			/** Native chrome follows the active theme (theme wave): main sets
			 *  themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: ThemeMode; background: string }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
			takeStartupMessage?: () => Promise<StartupMessageOffer | null>;
			dismissStartupMessage?: (id: string) => Promise<boolean>;
		};
	}
}

const SidebarContext = createContext<{ open: boolean; toggle: () => void }>({
	open: false,
	toggle: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange(() => notifySettingsSaved("keys"));
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	// 0: first render; 1: stored state applied; 2: transitions on.
	const [phase, setPhase] = useState(0);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar); phones start closed.
		setOpen(!isPhone() && (stored === null ? true : stored === "1"));
		setPhase(1);
		return () => off?.();
	}, []);

	// Lay out the restored width BEFORE transitions turn on, so a load never
	// slides the sidebar open (a slide resizes the graph canvas mid-mount,
	// and each step re-centred and saved its camera).
	useEffect(() => {
		if (phase !== 1) return;
		void document.body.offsetWidth;
		setPhase(2);
	}, [phase]);

	// Narrow-window auto-close/auto-restore (see SIDEBAR_AUTOCLOSE note):
	// fires only on actual resizes — a boolean compare, no layout work.
	// Both this and the mount effect land before the first paint, so a
	// narrow window never flashes the open sidebar on load.
	useEffect(() => {
		if (!IS_ELECTRON) return; // plain-browser tabs open freely
		const onResize = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	const toggle = useCallback(() => {
		// Opening while narrow (auto-closed, or the user's own closed-at-
		// narrow): ask the shell to widen to the threshold — the resize
		// listener flips `narrow` and the sidebar appears. The preference
		// persists like any other open, so a restart at a narrow width
		// still auto-restores when widened.
		if (narrow && !open) {
			localStorage.setItem(STORAGE_KEY, "0");
			setOpen(true);
			window.lh?.expandWindow();
			return;
		}
		setOpen((v) => {
			// The phone drawer's opens and closes are not the preference.
			if (!isPhone()) localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow, open]);

	// Leaving phone width restores the stored preference; entering it
	// (rotating back to portrait) closes the drawer, as phones start closed.
	useEffect(() => {
		const media = window.matchMedia?.(PHONE_QUERY);
		if (!media) return;
		const onChange = () => setOpen(!media.matches && localStorage.getItem(STORAGE_KEY) !== "0");
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, []);

	// Esc closes the open phone drawer, unless a field in it, a menu or a
	// dialog above it owns the key. The drawer covers the page, so it hears
	// Esc first (capture), before Find or a field behind its backdrop.
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented || isComposing(e) || !isPhone()) return;
			if (document.querySelector("[data-lh-modal], [data-lh-menu]")) return;
			if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable='true']")?.closest("[data-lh-sidebar]")) return;
			e.preventDefault();
			e.stopPropagation();
			toggle();
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [open, toggle]);

	// A shortcut that opens something on the page (Find, the side tutor, the
	// model picker) closes the phone drawer, which would cover it.
	useEffect(() => {
		if (!open) return;
		const events = (["find", "toggle-side-tutor", "open-model-picker"] as const).map(kbdEventForAction);
		const onOpenBehind = () => { if (isPhone()) toggle(); };
		for (const event of events) window.addEventListener(event, onOpenBehind);
		return () => { for (const event of events) window.removeEventListener(event, onOpenBehind); };
	}, [open, toggle]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: open && !narrow, toggle }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			{/* transition-none until then: duration-200 alone would transition "all" */}
			<div className={cn("flex lh-h-screen", phase === 2 ? "[&_.sidebar-motion]:transition-[width,margin,opacity]" : "[&_.sidebar-motion]:transition-none")}>{children}</div>
		</SidebarContext.Provider>
	);
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, toggle } = useSidebar();
	return (
		<span
			className={cn(
				"sidebar-motion lh-no-drag relative flex h-9 shrink-0 overflow-hidden duration-200",
				open ? "w-0 -mr-3" : "w-9 mr-0 lh-closed-toggle",
			)}
		>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				aria-hidden={open}
				tabIndex={open ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion duration-200", open ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. No message count (messageCount is still
 *  in the API payload). */
export function sessionMeta(chat: ChatListItem): string {
	if (chat.compacting) return `Compacting context · ${timeAgo(chat.updatedAt)}`;
	if (chat.pendingQuestion) return `Waiting for input · ${timeAgo(chat.updatedAt)}`;
	if ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) {
		return `Problem waiting · ${timeAgo(chat.updatedAt)}`;
	}
	if (chat.busy) return "Working…";
	return timeAgo(chat.updatedAt);
}

/** The row's meta line. With time spent on (Settings → General) the
 *  figure sits muted at the line's right end, never on the
 *  title line, so titles keep their width. `gutter`: the line may run into
 *  the archive button's reserved right padding — the button sits beside the
 *  title line (top-1.5, 28px tall), so the line below it is free; a practice
 *  row's dumbbell holds that corner, so it never takes the gutter. The
 *  sidebar is a fixed w-72 at every window width (narrow windows close it),
 *  so the row width is the same on a phone, an iPad and the desktop: a
 *  resting "Waiting for input · 2d ago" plus "1h 20m" fits; only longer
 *  meta truncates, never the figure. */
function SessionMetaLine({ chat, showTime, gutter, className }: { chat: ChatListItem; showTime: boolean; gutter: boolean; className: string }) {
	const meta = sessionMeta(chat);
	const time = showTime ? formatLessonTime(chat.timeSpentMs) : null;
	if (!time) return <span className={className}>{meta}</span>;
	const estimatedTime = formatLessonTime(chat.estimatedStudyMs, 1);
	const activeTime = formatLessonTime(chat.measuredStudyMs, 1);
	let label = "Active study time";
	let tooltip = label;
	if (estimatedTime) {
		label = activeTime ? "Total study time (includes estimate)" : "Estimated study time";
		tooltip = activeTime ? `${activeTime} recorded · ${estimatedTime} estimated before tracking` : label;
	}
	return (
		<span className={cn("flex items-baseline gap-2 text-xs text-muted-foreground", gutter && "-mr-7")}>
			<span className="min-w-0 truncate" title={meta}>{meta}</span>
			<span className="ml-auto shrink-0 tabular-nums" title={tooltip} data-testid="session-time">
				<span className="sr-only">{label}: </span>
				{estimatedTime ? "~" : ""}{time}
			</span>
		</span>
	);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
	onArchive,
	showTime = false,
	compact = false,
}: {
	chat: ChatListItem;
	compact?: boolean;
	active: boolean;
	onOpen: () => void;
	/** Keyboard-walk highlight (the search's ↑/↓ walk) — visually distinct
	 *  from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	onArchive?: () => Promise<unknown>;
	/** Settings → General "Show time spent on lessons" (default off). */
	showTime?: boolean;
}) {
	const [archiving, setArchiving] = useState(false);
	const archiveLabel = chat.archived ? "Restore chat" : "Archive chat";
	return (
		<div className={cn("group/session relative mb-0.5 rounded-lg hover:bg-accent", active && "bg-accent", kbdSelected && !active && "bg-accent/60 ring-1 ring-inset ring-border")}>
		<button
			type="button"
			onClick={onOpen}
			onContextMenu={onContextMenu}
			draggable
			onDragStart={event => startChatDrag(event, chat.id)}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			data-chat-id={chat.id}
			className={cn(
				"relative flex w-full items-center gap-2 rounded-lg px-3 text-left",
				compact ? SIDEBAR_COMPACT_ROW : "py-2",
				onArchive && "pr-10",
			)}
		>
			{chat.pinned && <PinIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Pinned chat" />}
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1">
				{/* Titles are the learner's/teacher's WORDS — the prose font,
				    the same voice the words were typed in; the meta line below
				    stays mono (machine data). Mono = chrome, prose = human words. */}
				<span className={cn("block truncate", sidebarNameFont(compact))}>{chat.title}</span>
				{!compact && <SessionMetaLine chat={chat} showTime={showTime} gutter={!!onArchive && (chat.kind ?? "teach") !== "practice"} className="block text-xs text-muted-foreground" />}
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice chat" />
			)}
		</button>
		{onArchive && <Hint label={archiveLabel} side="right">
			{/* data-lh-repeat: clicking Archive down a list is the intent, so the double-click guard lets every click through. */}
			<button type="button" data-lh-repeat aria-label={archiveLabel} disabled={archiving} aria-busy={archiving}
				onClick={event => { event.stopPropagation(); if (archiving) return; setArchiving(true); void onArchive().finally(() => setArchiving(false)); }}
				className={cn("absolute right-1.5 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-card hover:text-foreground group-hover/session:opacity-100 group-focus-within/session:opacity-100 [@media(hover:none)]:opacity-100 disabled:opacity-40", compact ? "top-0.5" : "top-1.5")}>
				{chat.archived ? <ArchiveRestoreIcon className="size-3.5"/> : <ArchiveIcon className="size-3.5"/>}
			</button>
		</Hint>}
		</div>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The row keeps the list's density mid-edit. */
export function RenameRow({ chat, draft: initialDraft, onCommit, onCancel, showTime = false, takeFocus = true, compact = false }: { chat: ChatListItem; draft?: string; onCommit: (next: string, byKey: boolean) => void; onCancel: () => void; showTime?: boolean; takeFocus?: boolean; compact?: boolean }) {
	const [draft, setDraft] = useState(initialDraft ?? chat.title);
	const interactions = useOptionalInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const byEnter = useRef(false);
	useEffect(() => {
		const el = inputRef.current;
		if (el && takeFocus) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className={cn("relative mb-0.5 flex w-full items-center rounded-lg bg-accent px-3", compact ? SIDEBAR_COMPACT_ROW : "py-2")}
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(capName(e.target.value))}
					onBlur={() => onCommit(draft, byEnter.current)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !isComposing(e)) { byEnter.current = true; e.currentTarget.blur(); }
						if (e.key === "Escape" && !isComposing(e)) {
							if (interactions && !interactions.isElementEligible(e.currentTarget)) return;
							interactions?.claimEscape(e);
							e.preventDefault(); // claimed: Find / the side tutor stay open
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename chat"
					data-testid="session-rename-input"
					data-lh-rename=""
					className={cn("w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none", compact ? sidebarNameFont(true) : "lh-input")}
				/>
				{!compact && <SessionMetaLine chat={chat} showTime={showTime} gutter={false} className="block truncate text-xs text-muted-foreground" />}
			</span>
		</div>
	);
}

/** The three-way kind filter (practice sessions, owner 2026-10-04):
 *  Teaching / All / Practice — a client-side filter over the same
 *  snapshot, persisted in localStorage, defaulting to All. */
export type SessionKindFilter = "teach" | "all" | "practice";
const KIND_FILTER_KEY = "lh:session-kind-filter";

function SessionsSidebar() {
	const { appearance: { compactSessionList } } = useAppearance();
	const interactions = useInteractionLayers();
	const { open, toggle } = useSidebar();
	const [chats, setChats] = useState<ChatListItem[] | null>(null);
	const [query, setQuery] = useState("");
	const [showArchived, setShowArchived] = useState(false);
	const [projects,setProjects]=useState<ProjectSummary[]>([]);
	const [storedKindFilter, setKindFilter] = useState<SessionKindFilter>("all");
	// Hidden modes (Settings → General): no Practice door or filter when Practice is hidden.
	const modes = useVisibleModes();
	const showPractice = modes.includes("practice");
	const kindFilter: SessionKindFilter = showPractice ? storedKindFilter : "all";
	// Empty lists name the filter, so filtered-out chats never read as none.
	const kindWord = kindFilter === "teach" ? "teaching " : kindFilter === "practice" ? "practice " : "";
	// Time spent: every row carries it; Settings → General shows it (off by default).
	const showTime = useGeneralSettings()?.showLessonTime ?? false;
	useEffect(() => {
		const stored = window.localStorage.getItem(KIND_FILTER_KEY);
		if (stored === "teach" || stored === "all" || stored === "practice") setKindFilter(stored);
	}, []);
	const setFilter = useCallback((f: SessionKindFilter) => {
		setKindFilter(f);
		window.localStorage.setItem(KIND_FILTER_KEY, f);
	}, []);
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	/* New session (owner, 2026-09-13): NO POST — the button opens the
	   sessionless draft view; the session is created only when the first
	   message is sent (and that message becomes its title). Search: a
	   client-side filter over the poll snapshot — no server round trip. */
	const newSession = useCallback(() => {
		router.push("/chat/new");
	}, [router]);

	// One fetch queue for every refresh reason — server events, reconnects,
	// the same-window lh:turn-state instants (components/chat-list-refresh.ts):
	// one change costs one list fetch; projects ride only when they may
	// have changed.
	const refreshList = useChatListRefresh({ chats, setChats, setProjects });
	const refresh = useCallback(() => refreshList(), [refreshList]);

	// `listed`: the list with unsaved pin/archive/move clicks applied.
	const { view: listed, updateError, moveStatus, updateChat, moveChat, chatDrop } = useChatOrganization({ chats, projects, refresh });

	/* Fuzzy search: subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. Empty query
	 * keeps the natural list order (scores are all 0, sort is stable). */
	const shown = useMemo(() => {
		const q = query.trim();
		let list = listed?.filter(chat => !!chat.archived === showArchived) ?? null;
		if (list && kindFilter !== "all") {
			list = list.filter((c) => (c.kind ?? "teach") === kindFilter);
		}
		if (!list) return list;
		if (!q) return showArchived ? list : list.filter(chat => !chat.projectId);
		return list
			.map((c) => ({ c, score: fuzzyScore(q, c.title) }))
			.filter((r): r is { c: (typeof list)[number]; score: number } => r.score !== null)
			.sort((a, b) => b.score - a.score)
			.map((r) => r.c);
	}, [listed, query, kindFilter, showArchived]);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		// The open chat's Restore note: same instant patch.
		const onArchived = (e: Event) => {
			const { id, archived } = (e as CustomEvent<{ id: string; archived: boolean }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, archived } : c)) : prev));
		};
		window.addEventListener("lh:chat-archived", onArchived);
		return () => {
			window.removeEventListener("lh:chat-renamed", onRenamed);
			window.removeEventListener("lh:chat-archived", onArchived);
		};
	}, []);

	/* Push-driven, no polling: list truth arrives as events —
	   chats-changed (create/rename/delete — the list-SHAPE writes), and
	   turn-started/turn-settled for EVERY chat (unfiltered: any chat's turn
	   flips busy/order/phase in this list). Announced fetches ride a 250ms
	   trailing debounce; resync (reconnect / dev-restart) is immediate.
	   lh:turn-state + lh:chat-renamed carry same-tab INSTANTS — local beats
	   any round-trip. Both are wired in useChatListRefresh (above). */

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. The selection is a row index into `shown`, so the walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const [ctxFromKbd, setCtxFromKbd] = useState(false);
	// The menu belongs to the sidebar: it closes with it (⌘B, rotating into phone width).
	if (!open && ctxChatId !== null) setCtxChatId(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	// A failed rename reopens the row with what was typed.
	const [renameDraft, setRenameDraft] = useState<string | null>(null);
	// A failed click-away save reopens the row without taking focus back.
	const [renameQuiet, setRenameQuiet] = useState(false);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);
	const [renameError, setRenameError] = useState("");
	// Where focus goes back once the menu, its rename or its Delete dialog
	// closes: the search when the walk opened the menu, else the row. Only
	// when focus was dropped (a click elsewhere keeps its own target). A row
	// the rename or an archive unmounted falls back to the typing field, and
	// a renamed one (`rowId`) to its new row on a page without one.
	const ctxReturnRef = useRef<HTMLElement | null>(null);
	const returnFocus = useCallback((rowId?: string) => {
		requestAnimationFrame(() => {
			if (document.activeElement && document.activeElement !== document.body) return;
			const el = ctxReturnRef.current;
			if (el?.isConnected) el.focus();
			else if (!isPhone()) focusComposer(); // a phone would raise its keyboard behind the drawer
			if (rowId && document.activeElement === document.body) [...document.querySelectorAll<HTMLElement>("[data-chat-id]")].find((row) => row.getAttribute("data-chat-id") === rowId)?.focus();
		});
	}, []);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		ctxReturnRef.current = e.currentTarget;
		setCtxFromKbd(false);
		setCtxChatId(chat.id);
	};

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	usePopoverDismiss(ctxAnchorRef, ctxChatId !== null, useCallback(() => setCtxChatId(null), []), {
		inside: "[data-lh-menu]",
		onEscape: useCallback(() => { setCtxChatId(null); returnFocus(); }, [returnFocus]),
	});

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string, byKey: boolean, current: string) => {
		setRenamingId(null);
		const t = next.trim();
		setRenameError("");
		if (t === "" || t === current) return;
		const movedOn = watchUserMoves();
		try {
			await renameChat(id, t);
		} catch (err) {
			console.error("rename failed:", err); // keep the old title
			setRenameError("Chat could not be renamed. Try again.");
			setRenameDraft(t);
			setRenameQuiet(!byKey || movedOn());
			setRenamingId(id);
		} finally {
			movedOn();
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	// Esc out of a ⌘⇧F search hands focus back to where the shortcut found it.
	const searchReturn = useRef<(() => void) | null>(null);
	useEffect(() => {
		const onFocusSearch = () => {
			if (interactions.getActiveModal() || interactions.getTopLayer()?.kind === "popup") return;
			if (document.activeElement !== searchRef.current) {
				const restore = captureFocus();
				searchReturn.current = () => { if (!restore?.(true)) focusComposer(); };
			}
			// Commit the open now: an inert (closed) aside refuses focus.
			if (!open) flushSync(toggle);
			setKbdIndex(null); // each ⌘⇧F walk starts at the first row
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			// Select a kept query, so typing replaces it.
			requestAnimationFrame(() => {
				if (!isInteractionScopeEligible(searchRef.current, interactions)) return;
				searchRef.current?.focus();
				searchRef.current?.select();
			});
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, toggle, interactions]);

	// Keep the kbd-selected row in view.
	useEffect(() => {
		if (kbdIndex === null) return;
		listRef.current?.querySelectorAll('[data-testid="session-row"], [data-testid="session-row-kbd"]')[kbdIndex]?.scrollIntoView({ block: "nearest" });
	}, [kbdIndex]);

	// Phone drawer: navigating closes it.
	const drawerPath = useRef(pathname);
	useEffect(() => {
		if (drawerPath.current === pathname) return;
		drawerPath.current = pathname;
		if (open && isPhone()) toggle();
	}, [pathname, open, toggle]);
	// A tap on its links, new-session doors or chat rows closes it too: those may change only the query, or nothing.
	useEffect(() => {
		if (!open) return;
		const onClick = (e: MouseEvent) => {
			if (isPhone() && e.target instanceof Element && e.target.closest("aside a[href], aside [data-testid^='new-session'], aside [data-testid^='session-row']")) toggle();
		};
		document.addEventListener("click", onClick);
		return () => document.removeEventListener("click", onClick);
	}, [open, toggle]);

	useEffect(() => {
		if (!open) return;
		void refresh();
		// Opening + navigation refetch; while open, the events channel owns
		// freshness (S6) — no interval, nothing standing.
	}, [open, pathname, refresh]);

	const renderChat = (chat: ChatListItem, index?: number) => renamingId === chat.id ? (
		<RenameRow key={chat.id} chat={chat} draft={renameDraft ?? undefined} takeFocus={!renameQuiet} showTime={showTime} compact={compactSessionList} onCommit={(next, byKey) => { void commitRename(chat.id, next, byKey, chat.title); if (byKey) returnFocus(chat.id); }} onCancel={() => { setRenamingId(null); setRenameError(""); returnFocus(chat.id); }} />
	) : (
		<SessionRow key={chat.id} chat={chat} showTime={showTime} compact={compactSessionList} active={pathname === `/chat/${chat.id}`} kbdSelected={index !== undefined && index === kbdIndex}
			onArchive={() => updateChat(chat.id, {archived:!chat.archived})}
			onOpen={() => { setKbdIndex(null); router.push(`/chat/${chat.id}`); }} onContextMenu={event => openContext(event, chat)} />
	);

	return (
		<>
		{/* The update notice: a row above Settings while the
		    sidebar is open, a bottom-left pill while it is closed. */}
		<DeployReload variant="floating" hidden={open} />
		{open && <div aria-hidden="true" className="fixed inset-0 z-50 bg-black/40 md:hidden" onClick={toggle} />}
		<aside
			data-lh-sidebar=""
			className={cn("sidebar-motion shrink-0 overflow-hidden duration-200 max-md:fixed max-md:top-[var(--lh-safe-top)] max-md:bottom-[var(--lh-safe-bottom)] max-md:left-0 max-md:z-50", open ? "w-72" : "w-0")}
			aria-hidden={!open}
			// Closed: nothing inside takes focus, and a focused search box lets go.
			inert={!open}
		>
			<div className="flex h-full w-72 flex-col border-r bg-background">
				{/* LH wordmark — the owner's header; close toggle sits at the edge.
				    Merged chrome (2026-09-17): in Electron this band is the
				    window's drag surface and starts after the traffic lights
				    (.lh-lights-gutter); in the browser those classes are inert. */}
				<div className="lh-drag lh-lights-gutter flex items-center justify-between px-4 py-3">
					{/* The owner's mark (2026-09-17) replaces the "LH" text — still the
					    home link, still vertically centered by the band's items-center.
					    The 92px .lh-lights-gutter keeps it clear of the traffic lights
					    with the lights' own edge-inset as the gap. */}
					{/* Hover mirrors the ghost toggle buttons (owner ask, 2026-09-17):
					    same size-9 chip geometry, same hover:bg-accent treatment. */}
					<Hint
						// Kept (owner, subtlety round 2026-09-25) but to the RIGHT
						// of the logo, carrying its real shortcut: ⌘G jumps to
						// the graph view (keyboard-shortcuts routes it to "/",
						// the same destination as this logo).
						label="Home"
						action="jump-graph"
						side="right"
					>
						<Link
							href="/"
							aria-label="Home"
							className="lh-no-drag flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
						>
							<LhMark className="size-6" />
						</Link>
					</Hint>
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							onClick={toggle}
							className="lh-no-drag"
						>
							<PanelLeftCloseIcon className="size-4" />
						</Button>
					</Hint>
				</div>

				{/* Two doors, STACKED: full-width rows give the labels room;
				    teaching keeps the draft route, practice carries its mode.
				    Core doors always lead explicit plugin sidebar placements. */}
				<PluginSidebarActions>
					<button
						type="button"
						data-testid="new-session"
						title="Teaching"
						onClick={() => void newSession()}
						className="flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<PlusIcon className="size-3 shrink-0" />
						<span className="min-w-0 truncate">{modes.includes("teach") ? "Teaching" : "New chat"}</span>
						<span className="sr-only">create a new chat</span>
					</button>
					{showPractice && (
					<button
						type="button"
						data-testid="new-session-practice"
						title="Practice"
						onClick={() => router.push("/chat/new?mode=practice")}
						className="flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DumbbellIcon className="size-3 shrink-0" />
						<span className="min-w-0 truncate">Practice</span>
						<span className="sr-only">create a new practice chat</span>
					</button>
					)}
				</PluginSidebarActions>


				<div data-testid="session-search-section" className="mx-3 mb-2 flex items-center gap-2 rounded-md">

					<Hint label="Search chats" action="sessions-search" side="bottom">
					{/* Hover only: a focus-opened tip (⌘⇧F) stays up over the filters. */}
					<span className="relative flex-1" onFocus={(e) => e.preventDefault()}>
						<Input
							ref={searchRef}
							data-testid="session-search"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								// The list reorders under the query every keystroke —
								// a stale walk index would point at the wrong row.
								setKbdIndex(null);
							}}
							// THE SEARCH OWNS THE WALK (owner, 2026-10-10 — the
							// retired Alt+↑/↓/↵ cycle's successor): ↑/↓ cycle the
							// filtered rows (wrap), Enter opens the walked row —
							// or the FIRST match when nothing is walked (the
							// quick-open pattern) — then blurs (focus returns to
							// the app per the Enter law; the query stays for
							// re-searching). Esc leaves the search (owner,
							// keyboard wave): blur back to normal, and claim the
							// key so the window Esc chain (dictation / abort)
							// doesn't also fire.
							// FORK: Esc clears a non-empty query first; the next Esc leaves.
							onKeyDown={(e) => {
								if (e.key === "Escape" && !isComposing(e)) {
									if (!interactions.isElementEligible(e.currentTarget)) return;
									interactions.claimEscape(e);
									e.preventDefault(); // claimed: Find / the side tutor stay open
									e.stopPropagation();
									if (query) {
										setQuery("");
										setKbdIndex(null);
									} else {
										// The phone drawer keeps its ladder: blur, then close.
										const back = isPhone() ? null : searchReturn.current;
										e.currentTarget.blur();
										back?.();
									}
									return;
								}
								// The walked row's context menu (rename, pin, delete…):
								// the menu key, ⇧F10 or ⌥↵.
								if (kbdIndex !== null && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10") || (e.altKey && e.key === "Enter"))) {
									const target = shown?.[kbdIndex];
									const row = listRef.current?.querySelectorAll<HTMLElement>('[data-testid="session-row"], [data-testid="session-row-kbd"]')[kbdIndex];
									if (!target || !row) return;
									e.preventDefault();
									ctxAnchorRef.current = row;
									ctxReturnRef.current = e.currentTarget;
									setCtxFromKbd(true);
									setCtxChatId(target.id);
									return;
								}
								// Modified keys belong to the surface (⇧↵ etc.).
								if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
								const n = shown?.length ?? 0;
								if (n === 0) return;
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									// The rows move, not the caret.
									e.preventDefault();
									const dir = e.key === "ArrowDown" ? 1 : -1;
									setKbdIndex((i) =>
										i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n,
										);
									return;
								}
								if (e.key === "Enter" && !isComposing(e)) {
									const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
									if (!target) return;
									e.preventDefault();
									router.push(`/chat/${target.id}`);
									setKbdIndex(null);
									e.currentTarget.blur();
								}
							}}
							// Kept while the walked row's menu has focus: Esc comes back here.
							onBlur={(e) => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-lh-menu]"))) searchReturn.current = null; }}
							placeholder="Search…"
							aria-label="Search chats"
							className="h-6 rounded-sm border-border bg-background pl-6 text-xs placeholder:text-muted-foreground/60"
						/>
						<SearchIcon className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
					</span>
					</Hint>
					<button type="button" aria-label={showArchived ? "Show active chats" : "Show archived chats"} title={showArchived ? "Show active chats" : "Show archived chats"} aria-pressed={showArchived} data-testid="archive-view" onClick={() => { setShowArchived(!showArchived); setKbdIndex(null); }} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><ArchiveIcon className="size-3.5" /></button>
				</div>

				{/* The three-way filter, HEADING THE LIST: it scopes what the
				    list shows, so it sits directly above it as a caption row,
				    below the search. Order: Teaching / Practice / All — the real
				    modes first, "All" as the escape hatch on the right, mirroring
				    the create-buttons above. Persisted client-side. */}
				{showPractice && (
				<div className="mx-3 flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5" data-testid="session-kind-filter">
					{(["teach", "practice", "all"] as const).map((f) => (
						<button
							key={f}
							type="button"
							data-testid={`kind-filter-${f}`}
							onClick={() => setFilter(f)}
							className={cn(
								"flex-1 rounded-sm px-2 py-1 text-[11px] uppercase tracking-wider transition-colors",
								kindFilter === f
									? "bg-accent text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{f === "teach" ? "Teaching" : f === "all" ? "All" : "Practice"}
						</button>
					))}
				</div>
				)}

				<ProjectSidebar projects={projects} chats={(listed ?? []).filter(chat => !chat.archived && (kindFilter === "all" || (chat.kind ?? "teach") === kindFilter))} refresh={refresh} moveChat={moveChat} renderChat={renderChat} showChats={!query.trim() && !showArchived} emptyText={`No ${kindWord}chats yet.`} />
				<div {...chatDrop.handlers} data-testid="unassigned-chat-drop" className={cn("mx-3 mt-2 flex h-8 shrink-0 items-center rounded-md px-2 text-xs uppercase tracking-widest text-muted-foreground/70", chatDrop.over && "bg-accent text-muted-foreground ring-1 ring-primary/30")}>{chatDrop.over ? "Move chat out of project" : showArchived ? "Archived" : "Chats"}</div>
				{moveStatus && <p role="status" className="px-4 py-1 text-xs text-muted-foreground">{moveStatus}</p>}
				{updateError && <p role="alert" className="px-4 py-2 text-xs text-destructive">{updateError}</p>}
				{renameError && <p role="alert" className="px-4 py-2 text-xs text-destructive">{renameError}</p>}
				{/* The bar overlays the rows: highlights run to the edge; it shows
				    while scrolling or hovering (components/overlay-scroll.tsx). */}
				<OverlayScrollArea {...chatDrop.handlers} scrollRef={listRef} data-testid="unassigned-chat-list" className={cn("px-2 pb-2 pt-1", chatDrop.over && "bg-accent/50 ring-1 ring-inset ring-border")}>
					{shown === null ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">Loading…</div>
					) : shown.length === 0 ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">
							{query.trim() ? "No chats match." : showArchived ? `No archived ${kindWord}chats.` : `No ${kindWord}chats yet.`}
						</div>
					) : (
						shown.map((chat, index) => renderChat(chat, index))
					)}
				</OverlayScrollArea>

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<ActivitySection />
					<DeployReload variant="row" />

					{/* Settings entry (settings-app wave): same row language as
					    New session — quiet, bottom-pinned, opens the centered
					    dialog (also mod+, in the keyboard registry). */}
					<div className="px-3 pb-3 pt-1">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => openSettings()}
								data-testid="settings-entry"
								className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<SettingsIcon className="size-3" />
								Settings
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + the extraction-UX redesign): the
				    coverage block above, then exactly two management actions
				    (owner ruling — no more). MenuShell owns placement/focus/arrow
				    cycling; the dismissal effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell
						// The open menu is the top layer, so its Esc lands here: hand
						// focus back the way the dismissal contract above does.
						onClose={(reason) => { setCtxChatId(null); if (reason === "escape") returnFocus(); return "closed"; }}
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						focusFirst={ctxFromKbd}
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						{/* The two management actions first, then the extraction block
						    (owner refinement round, 2026-09-24): Rename/Delete stay at the
						    top, the coverage numbers + Extract affordance sit below the
						    hairline — the block is info + a stateful affordance, the
						    actions above it. Fetched on menu open (the block mounts WITH
						    the menu); 409 = benign. Renders nothing on a failed read. */}
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenameDraft(null);
								setRenameQuiet(false);
								setRenameError("");
								setRenamingId(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								returnFocus();
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Export as Markdown…
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete…
						</button>
						<div className="my-0.5 border-t border-border/60" aria-hidden="true" />

                        <button data-testid="ctx-archive" className="rounded-lg px-2.5 py-1.5 text-left hover:bg-accent" onClick={() => { const chat = listed?.find(c => c.id === ctxChatId); if (chat) void updateChat(chat.id, { archived: !chat.archived }); setCtxChatId(null); returnFocus(); }}>{listed?.find(c => c.id === ctxChatId)?.archived ? "Restore chat" : "Archive chat"}</button>
                        <button className="rounded-lg px-2.5 py-1.5 text-left hover:bg-accent" onClick={()=>{const chat=listed?.find(c=>c.id===ctxChatId);if(chat)void updateChat(chat.id,{pinned:!chat.pinned});setCtxChatId(null);returnFocus();}}>{listed?.find(c=>c.id===ctxChatId)?.pinned?'Unpin chat':'Pin chat'}</button>
                        <div className="my-1 border-t border-border/60"/><span className="px-2.5 pt-1 text-[11px] text-muted-foreground">Move to project</span>
                        {[{id:'',name:'No project'},...projects].map(project=>{const current=(listed?.find(c=>c.id===ctxChatId)?.projectId??'')===project.id;return <button key={project.id} aria-current={current||undefined} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent" onClick={()=>{if(!current)void updateChat(ctxChatId,{projectId:project.id||null});setCtxChatId(null);returnFocus();}}><span className="min-w-0 flex-1 truncate">{project.name}</span>{current&&<CheckIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />}</button>;})}
						<CoverageMenuBlock chatId={ctxChatId} />
					</MenuShell>
				)}

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					onClose={() => {
						setDeleting(null);
						returnFocus();
					}}
					onDeleted={(...args) => {
						onDeleted(...args);
						returnFocus();
					}}
				/>
			</aside>
		</>
	);
}

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
	useDoubleClickGuard();
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				<GlobalFileDrop />
				<SessionsSidebar />
				{/* The host content root (plugin surfaces portal into it). */}
				<main ref={setContentRoot} className="relative isolate min-w-0 flex-1">{children}</main>
				{/* The single document-level keydown listener —
				    after the content in the tree, but it's window-level so order only
				    matters for the events it dispatches, never for DOM priority. */}
				<KeyboardShortcuts />
				<PluginWidgets />
				<StartupMessage />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}

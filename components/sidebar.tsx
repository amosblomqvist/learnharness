"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import type { ChatDeleteMode } from "@/src/core";
import { ClapperboardIcon, NotebookPenIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SettingsIcon, WaypointsIcon } from "lucide-react";
import { PracticeRows, usePracticeSummaries } from "@/components/practice/sidebar-practice";
import { VideoRows, useVideoSummaries } from "@/components/videos/sidebar-videos";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { shortAgo } from "@/components/session-time";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { CommandPalette } from "@/components/command-palette";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildSessionTree, flattenSessionTree } from "@/src/core";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ChatListItem } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { InteractionLayersProvider, useInteractionLayers } from "@/components/interaction-layers";
import { RuntimeSetupLine } from "@/components/runtime-status";

// Not a modal drawer: no backdrop, no focus theft. Open state persists across pages and reloads.

const STORAGE_KEY = "lh:sidebar-open";

// Below SIDEBAR_AUTOCLOSE the sidebar would push the page under the 640px window floor (640 + 288 = 928), so it
// auto-closes and auto-restores on widening without touching the saved preference. Opening it while narrow asks
// Electron to widen the window; a plain browser tab just opens it.
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
import { RouteEntrance } from "@/components/route-entrance";
const SIDEBAR_AUTOCLOSE = 928;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			expandWindow: (width: number) => void;
			/** Subscribes to "lh:zoom" pushes; returns an unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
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
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		// Post-mount only, so server HTML and the first client render agree.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// ⌘±/⌘0 zoom the UI while the traffic lights stay physically fixed, so gutter lengths divide by this factor.
		// getZoom covers the first-paint race.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar).
		setOpen(stored === null ? true : stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Both this and the mount effect land before first paint, so a narrow window never flashes the open sidebar.
	useEffect(() => {
		if (!IS_ELECTRON) return; // plain-browser tabs open freely
		const onResize = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	const toggle = useCallback(() => {
		// The preference persists like any open, so a restart at a narrow width still auto-restores when widened.
		if (narrow && !open) {
			localStorage.setItem(STORAGE_KEY, "0");
			setOpen(true);
			window.lh?.expandWindow(SIDEBAR_AUTOCLOSE);
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow, open]);

	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: open && !narrow, toggle }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("flex h-dvh", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity]")}>{children}</div>
		</SidebarContext.Provider>
	);
}

/** Always mounted: its slot animates with the sidebar's width so the header doesn't jump.
 *  When open the slot is zero (w-0 -mr-3 cancels the header's gap-3). */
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
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
		</span>
	);
}

export function sessionWhen(chat: ChatListItem, now = new Date()): string {
	if (chat.busy || chat.compacting) return "working";
	return shortAgo(chat.updatedAt, now);
}

export function SessionRow({
	chat,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
}: {
	chat: ChatListItem;
	active: boolean;
	onOpen: () => void;
	/** Search-walk highlight, distinct from the active session. */
	kbdSelected?: boolean;
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
	return (
		<button
			type="button"
			onClick={onOpen}
			onContextMenu={onContextMenu}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			data-session-id={chat.id}
			className={cn(
				"flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors duration-100 hover:bg-jlt-hover",
				active ? "bg-jlt-active text-foreground" : "text-jlt-strong",
				kbdSelected && !active && "bg-jlt-hover ring-1 ring-inset ring-border",
			)}
		>
			<span className="min-w-0 flex-1 truncate">{chat.title}</span>
			<span className="shrink-0 font-mono text-[11px] text-jlt-faint">{sessionWhen(chat)}</span>
		</button>
	);
}

export function RenameRow({ chat, onCommit, onCancel }: { chat: ChatListItem; onCommit: (next: string) => void; onCancel: () => void }) {
	const [draft, setDraft] = useState(chat.title);
	const interactions = useInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div data-testid="session-rename-row" className="flex w-full items-center rounded-sm bg-jlt-active px-2 py-1.5">
			<input
				ref={inputRef}
				value={draft}
				spellCheck={false}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={() => onCommit(draft)}
				onKeyDown={(e) => {
					if (e.key === "Enter") e.currentTarget.blur();
					if (e.key === "Escape") {
						if (!interactions.isElementEligible(e.currentTarget)) return;
						interactions.claimEscape(e);
						e.stopPropagation();
						onCancel();
					}
				}}
				aria-label="Rename session"
				data-testid="session-rename-input"
				className="w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-sm text-foreground outline-none"
			/>
		</div>
	);
}

function SessionSection({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="pb-2" data-testid={`session-section-${label.toLowerCase()}`}>
			<div className="px-3 pt-3 pb-1 text-xs font-medium text-jlt-faint">{label}</div>
			{children}
		</div>
	);
}

function SessionsSidebar() {
	const interactions = useInteractionLayers();
	const { open, toggle } = useSidebar();
	const [chats, setChats] = useState<ChatListItem[] | null>(null);
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	const shown = useMemo(() => {
		if (!chats) return null;
		return flattenSessionTree(buildSessionTree(chats, undefined, { query: "" }), () => false)
			.flatMap((r) => (r.type === "session" ? [r.session] : []));
	}, [chats]);
	const lessons = useMemo(() => shown?.filter((c) => (c.kind ?? "teach") !== "practice") ?? null, [shown]);
	const practice = useMemo(() => shown?.filter((c) => c.kind === "practice") ?? null, [shown]);
	// Quizzes and exams lead the Practice section; older conversational practice sessions follow.
	const practiceSets = usePracticeSummaries(open);
	const videos = useVideoSummaries(open);

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async () => {
		// One fetch serves a burst of refresh calls.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		try {
			const res = await fetch("/api/chats", { cache: "no-store" });
			const d = (await res.json()) as { chats: ChatListItem[] };
			setChats(d.chats);
		} catch {
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	// Header renames patch the list instantly.
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	// The open session's turn start/settle patches busy instantly; settle refetches.
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh();
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			void refresh();
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	// Server events own freshness (250ms trailing debounce; resync is immediate).
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current());
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	const listRef = useRef<HTMLDivElement>(null);

	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault();
		ctxAnchorRef.current = e.currentTarget;
		setCtxChatId(chat.id);
	};

	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxChatId, interactions]);

	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) throw new Error(`rename failed: ${res.status}`);
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err);
		}
	}, []);

	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		if (!open) return;
		void refresh();
	}, [open, pathname, refresh]);

	const renderRows = (list: ChatListItem[]) => list.map((c) =>
		renamingId === c.id ? (
			<RenameRow key={c.id} chat={c} onCommit={(next) => void commitRename(c.id, next)} onCancel={() => setRenamingId(null)} />
		) : (
			<SessionRow
				key={c.id}
				chat={c}
				active={pathname === `/chat/${c.id}`}
				onOpen={() => router.push(`/chat/${c.id}`)}
				onContextMenu={(e) => openContext(e, c)}
			/>
		),
	);

	const navClass = "flex min-w-0 w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-sm text-jlt-strong transition-colors duration-100 hover:bg-jlt-hover hover:text-foreground";

	return (
		<aside
			className={cn("sidebar-motion shrink-0 overflow-hidden", open ? "w-64" : "w-0")}
			aria-hidden={!open}
		>
			<div className="flex h-full w-64 flex-col border-r bg-background">
				{/* In Electron this band is the window's drag surface and starts
				    after the traffic lights; in the browser those classes are inert. */}
				<div className="lh-drag lh-lights-gutter flex h-[42px] shrink-0 items-center justify-end px-2">
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button variant="ghost" size="icon" aria-label="Close sidebar" onClick={toggle} className="lh-no-drag size-7">
							<PanelLeftCloseIcon className="size-4" />
						</Button>
					</Hint>
				</div>

				<div className="px-2 pt-1">
					<div data-testid="sidebar-actions" className="flex shrink-0 flex-col gap-0.5">
						<button type="button" data-testid="new-session" onClick={() => router.push("/chat/new")} className={navClass}>
							<PlusIcon className="size-4 shrink-0 text-jlt-mute" />
							<span className="min-w-0 truncate">New lesson</span>
						</button>
						
						<Link href="/practice/new" data-testid="nav-practice" className={navClass}>
							<NotebookPenIcon className="size-4 shrink-0 text-jlt-mute" />
							<span className="min-w-0 truncate">Practice</span>
						</Link>
						<Link href="/graph" data-testid="nav-graph" className={navClass}>
							<WaypointsIcon className="size-4 shrink-0 text-jlt-mute" />
							<span className="min-w-0 truncate">Knowledge graph</span>
						</Link>
						<Link href="/videos/new" data-testid="nav-videos" className={navClass}>
							<ClapperboardIcon className="size-4 shrink-0 text-jlt-mute" />
							<span className="min-w-0 truncate">Videos</span>
						</Link>
					</div>
				</div>

				<OverlayScrollArea scrollRef={listRef} data-testid="session-list" className="flex flex-1 flex-col px-2">
					{lessons && lessons.length > 0 && <SessionSection label="Lessons">{renderRows(lessons)}</SessionSection>}
					{((practiceSets?.length ?? 0) > 0 || (practice?.length ?? 0) > 0) && (
						<SessionSection label="Practice">
							{practiceSets && <PracticeRows sets={practiceSets} />}
							{practice && renderRows(practice)}
						</SessionSection>
					)}
					{videos && videos.length > 0 && <SessionSection label="Videos"><VideoRows videos={videos} /></SessionSection>}
					{shown === null ? (
						<div className="px-3 py-4 text-xs text-jlt-faint">Loading</div>
					) : shown.length === 0 && (practiceSets?.length ?? 0) === 0 && (videos?.length ?? 0) === 0 && (
						<div className="px-3 py-4 text-xs text-jlt-faint">No sessions yet</div>
					)}
				</OverlayScrollArea>

				<RuntimeSetupLine />
				<div className="px-2 pb-3 pt-1">
					<Hint label="Settings" action="open-settings" side="right">
						<button type="button" onClick={() => openSettings()} data-testid="settings-entry" className={navClass}>
							<SettingsIcon className="size-4 shrink-0 text-jlt-mute" />
							Settings
						</button>
					</Hint>
				</div>
			</div>

			{ctxChatId !== null && (
				<MenuShell onClose={() => { setCtxChatId(null); return "closed"; }}
					anchorRef={ctxAnchorRef}
					testid="session-context-menu"
					preferredSide="down"
					menuClass="lh-pop flex w-52 flex-col gap-0.5 rounded-lg border bg-card p-1.5 text-sm"
				>
					<button
						type="button"
						data-testid="ctx-rename"
						onClick={() => {
							setRenamingId(ctxChatId);
							setCtxChatId(null);
						}}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-jlt-hover"
					>
						Rename
					</button>
					<button
						type="button"
						data-testid="ctx-export-md"
						onClick={() => {
							const chatId = ctxChatId;
							setCtxChatId(null);
							const a = document.createElement("a");
							a.href = `/api/chats/${chatId}/markdown`;
							a.download = "";
							document.body.appendChild(a);
							a.click();
							a.remove();
						}}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-jlt-hover"
					>
						Export as Markdown
					</button>
					<button
						type="button"
						data-testid="ctx-delete"
						onClick={() => {
							const target = chats?.find((c) => c.id === ctxChatId);
							if (target) setDeleting(target);
							setCtxChatId(null);
						}}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-bad transition-colors hover:bg-jlt-hover"
					>
						Delete
					</button>
					<div className="my-0.5 border-t border-border" aria-hidden="true" />
					<CoverageMenuBlock chatId={ctxChatId} />
				</MenuShell>
			)}

			<DeleteSessionDialog chat={deleting} onClose={() => setDeleting(null)} onDeleted={onDeleted} />
		</aside>
	);
}

export function AppShell({ children }: { children: React.ReactNode }) {
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				<SessionsSidebar />
				<FilePathDropZone className="relative isolate min-w-0 flex-1" onContentRoot={setContentRoot}><RouteEntrance pathname={pathname}>{children}</RouteEntrance></FilePathDropZone>
				<KeyboardShortcuts />
				<CommandPalette />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}

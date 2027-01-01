"use client";
/**
 * THE SETTINGS DIALOG (settings-app wave, 2026-09-20): the thin settings
 * page graduated into the designed surface — a centered modal over
 * everything, left section nav + one scrolling content column.
 *
 * Owner decisions this wave:
 * - Dialog, not a page: opens over whatever screen you're on (the payoff:
 *   appearance edits restyle the chat LIVE behind the dialog). Escape,
 *   backdrop, and ✕ all close. Modal-only — /settings redirects, so
 *   nothing links into a dead surface.
 * - Grouped left section nav (Account & Models / Interface / Workspace /
 *   Extensions) with small decorative Lucide icons for the built-in
 *   sections; active = bg-accent. Icons inherit the row's color, without
 *   a separate palette.
 * - The dialog is surface-agnostic by construction: the sections talk to
 *   /api/settings* and localStorage only, so this shell can be re-mounted
 *   as a true OS window in the Electron round with near-zero churn.
 *
 * The record + the single `write` seam moved here from the thin page:
 * one record instance for the whole dialog, sections write through it,
 * switching sections never refetches.
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from "react";
import { BotIcon, CheckIcon, KeyIcon, KeyboardIcon, PaletteIcon, PlugIcon, PuzzleIcon, SearchIcon, SettingsIcon, WaypointsIcon, XIcon, type LucideIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { PluginIdentityIcon } from "@/components/plugin-icon";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import {
	CURRENT_SETTINGS_VERSION,
	resolveExpandByDefault,
	type AppearanceSettings,
	type CompactionSettings,
	type DisclosureKind,
	type GraphSettings,
	type PluginInfo,
	type UserSettings,
} from "@/src/core";
import { useAppearance } from "./appearance.tsx";
import { SettingsSection } from "./controls.tsx";
import { UpdateSettings } from "./update-settings.tsx";
import { AgentSection, composePromptSwitch } from "./agent-section.tsx";
import type { ModelsSettings } from "@/src/core";
import { MENU_CLOSE_EVENT, MENU_OPEN_EVENT } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { KeysSection } from "./keys-section.tsx";
import { Hint } from "@/components/ui/hint";
import { AppearanceSection, GraphSection, StartExpandedSwitches } from "./appearance-section.tsx";
import { KeyboardSection } from "./keyboard-section.tsx";
import { PluginsSection } from "./plugins-section.tsx";
import { PluginSettingsPage } from "./plugin-settings-page.tsx";
import { usePlugins } from "@/components/plugins";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";

/** Owner (2026-09-20): hints earn their place — mechanics-explaining
 *  prose is out; only the keyboard note stays (storage location is a
 *  real question users ask). */
const SECTIONS = [
	{ id: "keys", label: "Providers", icon: KeyIcon, group: "Account & Models" },
	{ id: "agent", label: "Agent", icon: BotIcon, group: "Account & Models" },
	{ id: "appearance", label: "Appearance", icon: PaletteIcon, group: "Interface" },
	{ id: "graph", label: "Graph", icon: WaypointsIcon, group: "Workspace" },
	{ id: "keyboard", label: "Keyboard", icon: KeyboardIcon, hint: "Stored on this device", group: "Workspace" },
	{ id: "general", label: "General", icon: SettingsIcon, group: "Workspace" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"] | "plugins" | "core-plugins" | `plugin:${string}`;

interface QuickJumpItem {
	section: SectionId;
	label: string;
	keywords: string;
}

/** Header quick-jump search index, adapted to LearnHarness's sections:
 *  dictation lives under Providers (`keys`); Appearance covers themes,
 *  color overrides, and typography/layout (no mode row, no dyslexia
 *  preset here); General is updates only (no practice defaults). */
const QUICK_JUMP_ITEMS: readonly QuickJumpItem[] = [
	{ section: "keys", label: "API keys & providers", keywords: "api key openai anthropic google openrouter deepgram custom endpoint" },
	{ section: "keys", label: "Claude Code & Antigravity CLI", keywords: "claude code antigravity acp cli agy external" },
	{ section: "keys", label: "Subscriptions & dictation", keywords: "chatgpt copilot grok subscription voice stt dictation language speech" },
	{ section: "agent", label: "Model slots & thinking", keywords: "models cheap strong vision thinking level cache retention" },
	{ section: "agent", label: "Tools, web search & file access", keywords: "tools quiz research demo visual pdf graph reader folders sandbox" },
	{ section: "agent", label: "Context compaction & system prompts", keywords: "compaction context budget system prompts instructions" },
	{ section: "appearance", label: "Themes & appearance", keywords: "dark light theme ivory catppuccin gruvbox rose pine export import appearance" },
	{ section: "appearance", label: "Color overrides", keywords: "color background surface border accent bold italic code error success warning" },
	{ section: "appearance", label: "Typography, reading font & layout", keywords: "font size width line height serif ligatures heading weight transcript reading compact session" },
	{ section: "graph", label: "Graph extraction & rendering", keywords: "graph extraction rendering chunk budget tokens" },
	{ section: "keyboard", label: "Keyboard shortcuts", keywords: "keyboard shortcut keybind rebind chord hotkeys" },
	{ section: "general", label: "Updates", keywords: "auto update updates restart app update" },
	{ section: "core-plugins", label: "Core plugins", keywords: "anki obsidian rich code blocks core plugins" },
	{ section: "plugins", label: "Community plugins", keywords: "community plugins install authoring permissions" },
];

/** `open(section?, row?)` — the optional ROW deep-links into the Keys
 *  section with that row unfolded (zero-keys wave: the dictation error's
 *  click lands on the Deepgram row). `row` is the KEY ID (the env-var
 *  name, e.g. DEEPGRAM_API_KEY — KeysSection's openRow state), not the
 *  row's testid. */
const DialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });
// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	disclosureSave?: Promise<void>;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}
const newWriteOrder = (): SettingsWriteOrder => ({ issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() });
// Settings runs on supported browsers that predate Promise.withResolvers.
function settingsCompletion() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}
const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

/** AppShell-level mount: the sidebar row and the mod+, chord call this.
 *  `open(section)` lands the dialog on a specific section (the first-run
 *  setup flow deep-links to Keys when no provider key exists yet). */
export function SettingsDialogProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(newWriteOrder());
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SectionId>("keys");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SectionId : "keys");
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && (
				<SettingsDialog onClose={close} initialSection={landOn} initialRow={landOnRow} navigationRequest={navigationRequest} layerId={layerId} />
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useSettingsDialog() {
	return useContext(DialogContext);
}

function SettingsDialog({
	onClose,
	initialSection,
	initialRow,
	navigationRequest,
	layerId,
}: {
	onClose: () => CloseOutcome;
	initialSection: SectionId;
	navigationRequest: number;
	layerId: string;
	/** The keys-section row to unfold (see DialogContext above). */
	initialRow: string | null;
}) {
	// Keep the original visual frame and plain dim backdrop. The shared
	// untransformed boundary also contains this modal's portaled menus.
	return <SettingsDialogBody onClose={onClose} initialSection={initialSection}
		initialRow={initialRow} navigationRequest={navigationRequest}
		renderFrame={frame => <HostDialog open layerId={layerId} ownerId={null}
			onClose={onClose} frame={frame} aria-label="Settings"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "settings-backdrop",
			}}>{frame.props.children}</HostDialog>} />;
}

/** The dialog without the portal/backdrop — the SSR-testable frame
 *  (portals render nothing under renderToStaticMarkup). */
export function SettingsDialogBody({
	onClose,
	initialSection = "keys",
	initialRow = null,
	navigationRequest = 0,
	renderFrame,
}: {
	onClose: () => void;
	/** The runtime supplies the shared modal shell; standalone SSR retains the frame. */
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	initialSection?: SectionId;
	/** Repeated opens must retarget even when the requested section is unchanged. */
	navigationRequest?: number;
	/** The keys row to unfold on arrival (null = none). While-open
	 *  retargets follow it exactly like initialSection below. */
	initialRow?: string | null;
}) {
	const { onAppearanceChange } = useAppearance();
	const inheritedWriteOrder = useContext(WriteOrderContext);
	const standaloneWriteOrder = useRef(newWriteOrder());
	const writeOrder = inheritedWriteOrder ?? standaloneWriteOrder;
	const { snapshot } = usePlugins();
	const [record, setRecord] = useState<UserSettings | null | undefined>(
		undefined,
	);
	const [error, setError] = useState<string | null>(null);
	const [fileAccessError, setFileAccessError] = useState<string | null>(null);
	// MenuShell open-count — drives the content column's scroll lock.
	const [openMenus, setOpenMenus] = useState(0);
	const contentRef = useRef<HTMLDivElement | null>(null);
	// Scroll-lock (fix wave, owner ruling: the scrollbar MAY stay,
	// scrolling must NOT happen, nothing may move): the content column
	// keeps overflow-y-auto — the scrollbar and every width stay exactly
	// as they are — and while any MenuShell is open, non-passive wheel +
	// touchmove listeners on the column preventDefault. React attaches
	// synthetic wheel/touch passively at the root, so this needs the
	// native-listener ref seam.
	useEffect(() => {
		const el = contentRef.current;
		if (!el || openMenus === 0) return;
		const block = (e: Event) => e.preventDefault();
		el.addEventListener("wheel", block, { passive: false });
		el.addEventListener("touchmove", block, { passive: false });
		return () => {
			el.removeEventListener("wheel", block);
			el.removeEventListener("touchmove", block);
		};
	}, [openMenus]);

	useEffect(() => {
		const onOpen = () => setOpenMenus((n) => n + 1);
		const onClose = () => setOpenMenus((n) => Math.max(0, n - 1));
		window.addEventListener(MENU_OPEN_EVENT, onOpen);
		window.addEventListener(MENU_CLOSE_EVENT, onClose);
		return () => {
			window.removeEventListener(MENU_OPEN_EVENT, onOpen);
			window.removeEventListener(MENU_CLOSE_EVENT, onClose);
		};
	}, []);
	const [active, setActive] = useState<SectionId>(initialSection);
	const [searchQuery, setSearchQuery] = useState("");
	const [savedFlash, setSavedFlash] = useState(false);
	const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	// A deep-link fired while the dialog is ALREADY open (first exercised by
	// the wave-6 embedding picker's "Add a provider key first…" link — the
	// picker itself died with wave 7, the mechanism is general) changes
	// initialSection under our feet — follow it, or the link silently does
	// nothing.
	useEffect(() => {
		setActive(initialSection);
	}, [initialSection, navigationRequest]);

	// A save issued by a previous dialog instance can acknowledge after that
	// instance unmounted (the write authority outlives instances); its late
	// continuation must not arm timers on a dead frame.
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (savedTimer.current) clearTimeout(savedTimer.current);
		};
	}, []);

	const flashSaved = useCallback(() => {
		if (!mountedRef.current) return;
		setSavedFlash(true);
		if (savedTimer.current) clearTimeout(savedTimer.current);
		savedTimer.current = setTimeout(() => setSavedFlash(false), 1600);
	}, []);

	const enabledPlugins = snapshot.plugins.filter(plugin => plugin.info.enabled && (plugin.info.origin === "core" || snapshot.communityEnabled));
	const activePluginId = active.startsWith("plugin:") ? active.slice("plugin:".length) : null;
	const installedPlugin = snapshot.plugins.find(plugin => plugin.info.id === activePluginId);
	const restrictedPlugin = installedPlugin?.info.origin === "community" && !snapshot.communityEnabled;
	const activePlugin = restrictedPlugin ? undefined : installedPlugin;
	// Keep a deep link pending while discovery loads. Restricted and uninstalled
	// destinations return to management without retaining the previous page.
	const missingPlugin = activePluginId !== null && (restrictedPlugin || (!activePlugin && !snapshot.loading));
	const management = installedPlugin?.info.origin === "core" ? "core-plugins" : "plugins";
	useEffect(() => {
		if (missingPlugin) setActive(management);
	}, [missingPlugin, management]);
	const selected = missingPlugin ? management : active;
	useEffect(() => {
		if (contentRef.current) contentRef.current.scrollTop = 0;
	}, [selected]);

	const navSections: ({ id: SectionId; label: string; groupLabel?: string } & ({ icon: LucideIcon } | { plugin: PluginInfo }))[] = [
		...SECTIONS.map((s, idx) => ({
			id: s.id,
			label: s.label,
			icon: s.icon,
			groupLabel: idx === 0 || s.group !== SECTIONS[idx - 1]?.group ? s.group : undefined,
		})),
		{ id: "core-plugins", label: "Core plugins", icon: PlugIcon, groupLabel: "Extensions" },
		{ id: "plugins", label: "Community plugins", icon: PuzzleIcon },
		...enabledPlugins.map(({ info }) => ({ id: `plugin:${info.id}` as const, label: info.manifest?.name ?? info.id, plugin: info })),
	];

	const normalizedSearch = searchQuery.trim().toLowerCase();
	const searchMatches = normalizedSearch
		? QUICK_JUMP_ITEMS.filter(
				(item) =>
					item.label.toLowerCase().includes(normalizedSearch) ||
					item.keywords.includes(normalizedSearch),
			).slice(0, 6)
		: [];

	// A save may finish after its original dialog closes. Publish its
	// acknowledged snapshot to whichever Settings instance is mounted now.
	useEffect(() => {
		const authority = writeOrder.current;
		const apply = (record: UserSettings, fileAccessError: string | null) => {
			setRecord(record);
			setFileAccessError(fileAccessError);
		};
		authority.listeners.add(apply);
		return () => { authority.listeners.delete(apply); };
	}, [writeOrder]);

	// Fetch once per dialog mount. 200 {settings: null} is FIRST BOOT.
	// A GET started before a newer acknowledged save cannot roll it back.
	// Retry re-runs exactly this read; the generation counter keeps a stale
	// in-flight read (or an unmounted instance) from applying over a newer one.
	const loadGeneration = useRef(0);
	const loadSettings = useCallback(() => {
		const authority = writeOrder.current;
		const acknowledgedAtRead = authority.acknowledged;
		const generation = ++loadGeneration.current;
		setRecord(undefined);
		const applyLoaded = (loaded: UserSettings | null, fileAccessError: string | null = null) => {
			if (generation !== loadGeneration.current) return;
			const unchanged = authority.acknowledged === acknowledgedAtRead;
			if (unchanged && loaded) {
				authority.record = loaded;
				authority.fileAccessError = fileAccessError;
			}
			setRecord(unchanged ? loaded : authority.record ?? loaded);
			setFileAccessError(unchanged ? fileAccessError : authority.fileAccessError ?? null);
		};
		fetch("/api/settings")
			.then((r) =>
				r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)),
			)
			.then((body: { settings: UserSettings | null; fileAccessError?: string }) =>
				applyLoaded(body.settings ?? { version: CURRENT_SETTINGS_VERSION }, body.fileAccessError ?? null),
			)
			.catch(() => applyLoaded(null));
	}, [writeOrder]);
	useEffect(() => {
		loadSettings();
		return () => { loadGeneration.current++; };
	}, [loadSettings]);

	/** ONE writer for the whole dialog: PUT the whole section, keep the
	 *  record mirror in sync, surface route errors inline (a 400 is a
	 *  schema mistake caught by the validation surface). */
	const write = useCallback(
		async (
			section: "general" | "agent" | "models" | "appearance" | "graph" | "compaction" | "records",
			body: object,
			confirms?: (stored: UserSettings) => boolean,
		): Promise<boolean> => {
			const authority = writeOrder.current;
			while (authority.promptDeletion) await authority.promptDeletion;
			const ticket = ++authority.issued;
			authority.pendingWrites++;
			setError(null);
			try {
				const res = await fetch(`/api/settings/${section}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				if (!res.ok) {
					const detail = (await res.json().catch(() => ({}))) as {
						error?: string;
					};
					if (ticket === writeOrder.current.issued) setError(`${section}: ${detail.error ?? res.status}`);
					return false;
				}
				// Only the acknowledged record is canonical: never substitute the
				// request body, including when normalization leaves the old value.
				const reply = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string } | null;
				const stored = reply?.settings;
				if (!stored || typeof stored !== "object" || Array.isArray(stored) || stored.version !== 1 ||
					!stored[section] || typeof stored[section] !== "object" || Array.isArray(stored[section])) {
					if (ticket === writeOrder.current.issued) setError(`${section}: Could not confirm saved settings. Your input has been kept.`);
					return false;
				}
				const applied = ticket >= writeOrder.current.acknowledged;
				if (applied) {
					writeOrder.current.acknowledged = ticket;
					writeOrder.current.record = stored;
					writeOrder.current.fileAccessError = reply?.fileAccessError ?? null;
					for (const apply of writeOrder.current.listeners) apply(stored, writeOrder.current.fileAccessError);
					// Every accepted response is a full canonical record, including
					// appearance saved by an earlier, still-pending section request.
					onAppearanceChange(stored.appearance);
				}
				notifySettingsSaved(section);
				const confirmed = confirms?.(stored) ?? true;
				if (confirmed && applied) flashSaved();
				return confirmed;
			} catch (error) {
				if (ticket === writeOrder.current.issued) setError(`${section}: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			} finally {
				authority.pendingWrites--;
			}
		},
		[onAppearanceChange, writeOrder, flashSaved],
	);

	async function deletePromptOverride(path: string, remove: () => Promise<boolean>) {
		const authority = writeOrder.current;
		// DELETE only acknowledges a key removal. Don't patch a mirror that
		// hasn't seen preceding full-record ACKs, and never queue a delete.
		if (authority.promptDeletion || authority.pendingWrites) return "settings-busy" as const;
		const settled = settingsCompletion();
		authority.promptDeletion = settled.promise;
		try {
			if (!await remove()) return "delete-failed" as const;
			const stored = authority.record;
			if (stored?.agent?.prompts?.[path] !== undefined) {
				const patched = { ...stored, agent: composePromptSwitch(stored.agent, path, false) };
				authority.acknowledged = ++authority.issued;
				authority.record = patched;
				for (const apply of authority.listeners) apply(patched, authority.fileAccessError ?? null);
			}
			return "deleted" as const;
		} finally {
			authority.promptDeletion = undefined;
			settled.resolve();
		}
	}

	// Each click flips the last acknowledged value. Keep the queue on the
	// Settings host so closing and reopening the dialog cannot reorder saves.
	function toggleDisclosure(kind: DisclosureKind) {
		const authority = writeOrder.current;
		const save = async () => {
			const appearance = authority.record?.appearance;
			const open = resolveExpandByDefault(appearance?.expandByDefault)[kind];
			await write("appearance", { ...appearance, expandByDefault: { ...appearance?.expandByDefault, [kind]: !open } });
		};
		authority.disclosureSave = (authority.disclosureSave ?? Promise.resolve()).then(save);
	}

	const frame = (
		<div
			tabIndex={-1}
			role="dialog"
			aria-modal="true"
			aria-label="Settings"
			data-testid="settings-dialog"
			className="settings-dialog-pop lh-surface-dialog flex h-[620px] max-h-[85vh] w-[920px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-card"
			onClick={(e) => e.stopPropagation()}
		>
			{/* Header — calm title, inline search jump, saved feedback, close. */}
			<header className="flex h-13 shrink-0 items-center gap-3 border-b border-border/80 bg-card px-5">
				<h2 className="font-title text-xl tracking-tight text-foreground">Settings</h2>
				<div className="relative ml-2 w-56">
					<SearchIcon aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
					<input
						ref={searchInputRef}
						type="search"
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && searchMatches[0]) {
								e.preventDefault();
								setActive(searchMatches[0].section);
								setSearchQuery("");
							} else if (e.key === "Escape" && searchQuery) {
								e.preventDefault();
								e.stopPropagation();
								setSearchQuery("");
							}
						}}
						placeholder="Jump to setting…"
						aria-label="Jump to setting"
						data-testid="settings-search"
						className="h-7 w-full rounded-md border border-border/70 bg-background/80 pl-8 pr-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
					/>
					{searchMatches.length > 0 && (
						<div
							role="listbox"
							aria-label="Matching settings"
							className="lh-surface-pop absolute left-0 top-full z-40 mt-1.5 w-72 rounded-lg border border-border bg-popover p-1 text-xs"
						>
							{searchMatches.map((item) => {
								const sec = navSections.find((n) => n.id === item.section);
								return (
									<button
										key={`${item.section}:${item.label}`}
										type="button"
										onClick={() => {
											setActive(item.section);
											setSearchQuery("");
										}}
										className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
									>
										<span className="truncate font-medium text-foreground">{item.label}</span>
										<span className="shrink-0 text-muted-foreground">{sec?.label ?? item.section}</span>
									</button>
								);
							})}
						</div>
					)}
				</div>
				{savedFlash && (
					<span
						role="status"
						data-testid="settings-saved-indicator"
						className="ml-auto inline-flex items-center gap-1 rounded-sm border border-border/70 bg-background/70 px-2 py-0.5 font-ui text-xs text-success"
					>
						<CheckIcon aria-hidden="true" className="size-3" />
						Saved
					</span>
				)}
				<Hint
						// Esc closes through the shared interaction owner.
						label="Close"
						binding="escape"
						side="left"
					>
						<button
					type="button"
					aria-label="Close settings"
					data-testid="settings-close"
					className={`${savedFlash ? "" : "ml-auto "}flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground`}
					onClick={onClose}
				>
					<XIcon aria-hidden="true" className="size-3.5" />
				</button>
					</Hint>
			</header>

			<div className="flex min-h-0 flex-1">
				{/* Left nav — calm grouped rail with ↑/↓ keyboard navigation,
					    active = bg-accent. */}
				<nav
					aria-label="Settings sections"
					data-testid="settings-nav"
					onKeyDown={(e) => {
						if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
						const idx = navSections.findIndex((s) => s.id === selected);
						if (idx < 0) return;
						e.preventDefault();
						const nextIdx = (idx + (e.key === "ArrowDown" ? 1 : -1) + navSections.length) % navSections.length;
						const nextSection = navSections[nextIdx];
						if (!nextSection) return;
						setActive(nextSection.id);
						const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-testid="settings-nav-${nextSection.id}"]`);
						btn?.focus();
					}}
					className="flex min-h-0 w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/80 bg-background/35 p-2.5"
				>
					{navSections.map((s, index) => (
						<div key={s.id} className="shrink-0">
							{index === SECTIONS.length && <hr className="my-2 border-border/60" />}
							{s.groupLabel && (
								<div className={`px-2.5 pb-1 text-xs font-medium text-muted-foreground ${index === 0 ? "pt-0.5" : "pt-2.5"}`}>
									{s.groupLabel}
								</div>
							)}
							<button
								type="button"
								data-testid={`settings-nav-${s.id}`}
								aria-current={selected === s.id}
								className={`flex w-full items-center gap-2 break-words rounded-md px-2.5 py-1.5 text-left font-ui text-sm transition-colors ${
									selected === s.id
										? "bg-accent font-medium text-foreground"
										: "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
								}`}
								onClick={() => setActive(s.id)}
							>
								{"icon" in s ? <s.icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" />
									: <PluginIdentityIcon info={s.plugin} className="size-3.5 shrink-0" />}
								<span className="min-w-0 truncate">{s.label}</span>
							</button>
							{s.id === "plugins" && enabledPlugins.length > 0 && <hr className="my-2 border-border/60" />}
						</div>
					))}
				</nav>

				{/* Content column — one section at a time, this scrolls — and
				    LOCKS while any MenuShell is open (owner ruling: no
				    scrolling with a dropdown down; MenuShell announces
				    open/close, the count keeps overlap honest). The lock
				    intercepts wheel/touch instead of hiding the scrollbar —
				    nothing may shift when the lock engages. */}
				<div
					ref={contentRef}
					className="min-w-0 flex-1 overflow-y-auto"
					data-testid="settings-content"
				>
					{error && !activePluginId && selected !== "plugins" && selected !== "core-plugins" && (
						<p
							role="alert"
							className="m-4 rounded-sm border border-error/40 px-3 py-2 text-xs text-error"
							data-testid="settings-error"
						>
							{error}
						</p>
					)}
					{selected === "plugins" || selected === "core-plugins" ? <PluginsSection origin={selected === "core-plugins" ? "core" : "community"} onOpenSettings={pluginId => setActive(`plugin:${pluginId}`)} />
						: activePlugin ? <PluginSettingsPage key={`${activePlugin.info.id}/${activePlugin.info.revision}`} plugin={activePlugin}
							records={record ? record.records ?? {} : undefined} onRecordsChange={(next) => write("records", next)}
							onBack={() => setActive(activePlugin.info.origin === "core" ? "core-plugins" : "plugins")} />
							: activePluginId !== null ? <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Loading plugins…</p>
								: record === undefined ? (
						<p className="px-6 py-5 text-xs text-muted-foreground/70">
							Loading settings…
						</p>
					) : record === null ? (
						<div role="alert" className="flex items-center gap-3 px-6 py-5 text-xs text-muted-foreground">
							<span className="min-w-0 flex-1">Settings could not be loaded.</span>
							<button type="button" onClick={loadSettings} className="rounded-sm px-2 py-1 text-foreground hover:bg-accent">
								Retry
							</button>
						</div>
					) : (
						<div>
							{active === "general" && (
								<SettingsSection
									title="General"
									testid="section-general"
								>
									<UpdateSettings
										autoUpdate={record.general?.autoUpdate ?? true}
										onAutoUpdateChange={(on) =>
											void write("general", { ...record.general, autoUpdate: on })
										}
									/>
								</SettingsSection>
							)}
							{active === "keys" && (
								<SettingsSection title="Providers" testid="section-keys">
									<KeysSection initialRow={initialRow ?? undefined} navigationRequest={navigationRequest} />
								</SettingsSection>
							)}
							{active === "agent" && (
								<SettingsSection
									title="Agent"
									testid="section-agent"
								>
									<AgentSection
										agent={record.agent}
										fileAccessError={fileAccessError}
										models={record.models}
										graph={record.graph}
										compaction={record.compaction}
										onModelsChange={(next: ModelsSettings) =>
											void write("models", next)
										}
										onSectionChange={(next, confirms) =>
											write("agent", next, confirms && (stored => confirms(stored.agent ?? {})))
										}
										onDeletePromptOverride={deletePromptOverride}
										onCompactionChange={(next: CompactionSettings) =>
											write("compaction", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "appearance" && (
								<SettingsSection
									title="Appearance"
									testid="section-appearance"
								>
									<AppearanceSection
										appearance={record.appearance}
										onSectionChange={(next: AppearanceSettings) =>
											write("appearance", next)
										}
									/>
									<StartExpandedSwitches onToggle={toggleDisclosure} />
								</SettingsSection>
							)}
							{active === "graph" && (
								<SettingsSection
									title="Graph"
									testid="section-graph"
								>
									<GraphSection
										graph={record.graph}
										onSectionChange={(next: GraphSettings) =>
											write("graph", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "keyboard" && (
								<SettingsSection
									title="Keyboard"
									hint="Stored on this device"
									testid="section-keyboard"
								>
									<KeyboardSection />
								</SettingsSection>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}

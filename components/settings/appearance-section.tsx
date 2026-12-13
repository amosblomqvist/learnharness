"use client";
/**
 * The Appearance + Graph sections.
 *
 * Appearance edits the ACTIVE THEME: the colour grid, the fonts, the
 * heading weight, the session-name face and the dark/light mode all save
 * through the provider's saveTheme (PATCH /api/themes/[id]). Editing a
 * built-in theme makes the server save "<Preset> (custom)" and the
 * provider selects it, so the preset itself never changes. A custom theme
 * that has a `basedOn` preset shows a per-row reset (value differs from
 * the preset's) and "Reset all". Personal knobs (reading size, ligatures,
 * transcript width, compact list, adaptive questions) stay in the
 * settings record and PUT the whole appearance section. Hex inputs commit
 * on blur/Enter.
 *
 * Graph graying (owner, 2026-09-20) follows the graph viewer's render-panel
 * convention: the whole row dims when a parent is off (stored values
 * persist but resolve inert — the switch shows stored, the dim effective).
 *
 * Font menus (appearance wave, 2026-09-26, owner ruling): a searchable
 * dropdown of the user's INSTALLED fonts (FontMenuList over model-menu's
 * machine) fed by window.queryLocalFonts() in the desktop shell — the
 * enumeration is click-bound (the API requires user activation), deduped
 * to unique families, the factory family excluded (the DEFAULT row is
 * it). In a plain dev browser the API is absent → a small curated list
 * + a footer that says exactly that — never a fabricated system list.
 * The custom-family input inside the menu is the manual escape path.
 * The reading font and the UI font share the one enumeration; unset
 * (null) keeps the style's / stylesheet's face.
 */

import { useEffect, useRef, useState } from "react";
import {
	AUTO_LINE,
	DISCLOSURE_KINDS,
	DISCLOSURES,
	BUNDLED_READING_FONTS,
	EXTRACTION_CHUNK_TOKENS_FLOOR,
	TRANSCRIPT_WIDTH_MAX_REM,
	TRANSCRIPT_WIDTH_MIN_REM,
	TRANSCRIPT_WIDTH_STEP_REM,
	resolveSettings,
	THEME_COLOR_KEYS,
	type AppearanceSettings,
	type DisclosureKind,
	type GraphSettings,
	type Theme,
	type ThemeColorKey,
	type ThemeResetPath,
} from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { useAppearance, type ThemeEdit } from "./appearance.tsx";
import { FontMenuList } from "./model-menu";
import { ThemeCards } from "./theme-cards.tsx";
import { TopicGranularitySlider } from "./topic-granularity-slider.tsx";
import { TopicPromptDisclosure } from "./topic-prompt-disclosure.tsx";
import { TopicUnificationSelector } from "./topic-unification-selector.tsx";
import { CommitInput, SettingsGroup, SettingsMenuTrigger, SettingsRow, SettingsSlider, ThinSelect, Toggle } from "./controls.tsx";

/** The slider position past the last width step: Full (no cap). */
const TRANSCRIPT_FULL_POSITION = TRANSCRIPT_WIDTH_MAX_REM + TRANSCRIPT_WIDTH_STEP_REM;

/** The transcript width's label: px at the root's 16px rem, or Full.
 *  Exported for tests. */
export function transcriptWidthLabel(rem: number | null): string {
	return rem === null ? "Full" : `${rem * 16}px`;
}

/**
 * Transcript width: a slider whose last position is Full. The thumb moves
 * a local draft while dragging; the section PUT happens once, on the
 * native `change` (release / keyboard step) — not one write per tick.
 */
function TranscriptWidthSlider({ value, onCommit }: { value: number | null; onCommit: (rem: number | null) => void }) {
	const position = value ?? TRANSCRIPT_FULL_POSITION;
	const [draft, setDraft] = useState(position);
	const inputRef = useRef<HTMLInputElement>(null);
	const commitRef = useRef(onCommit);
	commitRef.current = onCommit;
	useEffect(() => setDraft(position), [position]);
	useEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		const onChange = () => {
			const next = Number(input.value);
			commitRef.current(next >= TRANSCRIPT_FULL_POSITION ? null : next);
		};
		input.addEventListener("change", onChange);
		return () => input.removeEventListener("change", onChange);
	}, []);
	const draftRem = draft >= TRANSCRIPT_FULL_POSITION ? null : draft;
	return (
		<span className="flex items-center gap-2">
			<input
				ref={inputRef}
				type="range"
				aria-label="Transcript width"
				aria-valuetext={transcriptWidthLabel(draftRem)}
				data-testid="input-transcript-width"
				min={TRANSCRIPT_WIDTH_MIN_REM}
				max={TRANSCRIPT_FULL_POSITION}
				step={TRANSCRIPT_WIDTH_STEP_REM}
				value={draft}
				onChange={(e) => setDraft(Number(e.target.value))}
				className="h-1.5 w-40 accent-primary"
			/>
			<span data-testid="transcript-width-value" className="w-12 text-right text-[11px] tabular-nums text-muted-foreground">{transcriptWidthLabel(draftRem)}</span>
		</span>
	);
}


/** The factory reading family — the DEFAULT row's identity (unset =
 *  this). Exported for tests. */
export const DEFAULT_READING_FONT = "Source Sans 3";

/** The UI font's DEFAULT row: unset keeps the style's own face. */
const DEFAULT_UI_FONT_LABEL = "Style default";

/** The dev-browser fallback list (queryLocalFonts is absent there):
 *  the app's own knowns plus a handful of ubiquitous macOS families,
 *  honestly LABELED as common — never presented as the system's real
 *  list. The factory family is absent: the DEFAULT row is it. Exported
 *  for tests. */
export const CURATED_FALLBACK_FONTS: readonly string[] = [
	"Arial",
	"CMU Serif",
	"Courier New",
	"Georgia",
	"Helvetica",
	"Helvetica Neue",
	"JetBrains Mono",
	"Menlo",
	"Times New Roman",
	"Trebuchet MS",
	"Verdana",
];

/** window.queryLocalFonts' shape as this section consumes it (family is
 *  the only field used; the API returns one FontData per FACE — the
 *  caller dedupes). */
type LocalFontsApi = () => Promise<Array<{ family: string }>>;

/** The Local Font Access seam — read lazily (SSR has no window, and
 *  render-time access would evaluate the API on the server). */
function localFontsApi(): LocalFontsApi | null {
	if (typeof window === "undefined") return null;
	return (window as unknown as { queryLocalFonts?: LocalFontsApi }).queryLocalFonts ?? null;
}

/** The installed-font enumeration, shared by both font menus.
 *  `fonts`: undefined = not enumerated yet (desktop: click-bound
 *  queryLocalFonts pending); null = enumeration UNAVAILABLE (the API is
 *  absent in a plain browser, rejected, or resolved EMPTY — Electron 44's
 *  local-fonts grant passes and the enumeration still yields zero fonts,
 *  reproduced 2026-09-26) → the curated fallback; a list = the deduped
 *  families. `enumEmpty` says WHY it fell back, for the footer. `load`
 *  runs inside the trigger click (the API requires user activation) and
 *  only the first call does anything: the families are cached for the
 *  section's life. */
function useInstalledFonts() {
	const [fonts, setFonts] = useState<string[] | null | undefined>(undefined);
	const [enumEmpty, setEnumEmpty] = useState(false);
	const started = useRef(false);
	const load = () => {
		if (started.current) return;
		started.current = true;
		const api = localFontsApi();
		if (api === null) {
			setFonts(null);
			return;
		}
		void api()
			.then((all) => {
				const installed = all.map((f) => f.family);
				// The bundled families join the installed ones (they render
				// whether or not the OS has them), but only when the OS list
				// was actually read.
				const families = [...new Set(installed.length ? [...installed, ...Object.keys(BUNDLED_READING_FONTS)] : [])]
					.filter((f) => f !== DEFAULT_READING_FONT)
					.sort((a, b) => a.localeCompare(b));
				if (families.length === 0) {
					// Resolved-but-empty: not a failure the catch sees — an
					// honest unavailable (this Electron 44 build enumerates
					// nothing even granted).
					setFonts(null);
					setEnumEmpty(true);
				} else {
					setFonts(families);
				}
			})
			.catch(() => setFonts(null));
	};
	return { fonts, enumEmpty, load };
}

/** One installed-font dropdown: a trigger showing the current family and
 *  the searchable menu. null = the DEFAULT row. */
function FontPicker({
	label,
	triggerTestid,
	menuTestid,
	value,
	defaultLabel,
	installed,
	onPick,
}: {
	label: string;
	triggerTestid: string;
	menuTestid: string;
	/** The stored family; null = the default. */
	value: string | null;
	defaultLabel: string;
	installed: ReturnType<typeof useInstalledFonts>;
	onPick: (family: string | null) => void;
}) {
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	// The dropdown contract (agent-section's, mirrored): any click
	// outside the open menu — or an Esc — closes it. Esc is CLAIMED with
	// stopPropagation so the settings dialog behind does NOT also close.
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>(`[data-testid="${menuTestid}"]`))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) {
				setOpen(false);
			}
			// else: outside the dialog — the dialog's own close handles it.
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions, menuTestid]);

	const { fonts, enumEmpty } = installed;
	const trigger = (
		<SettingsMenuTrigger
			value={value || defaultLabel}
			aria-label={label}
			aria-expanded={open}
			data-testid={triggerTestid}
			onClick={() => {
				if (!open) installed.load();
				setOpen(!open);
			}}
			className="min-w-20"
		/>
	);
	return (
		<span ref={open ? anchorRef : undefined} className="relative flex items-center gap-2">
			{/* The tooltip rides the CLOSED button ONLY (owner ruling
			    2026-09-26: never while the dropdown is out — it popped
			    over the open menu). */}
			{open ? (
				trigger
			) : (
				<Hint label="Choose from your installed fonts" side="left">
					{trigger}
				</Hint>
			)}
			{open && (
				<MenuShell
					preferredSide="down"
					anchorTestid={triggerTestid}
					testid={menuTestid}
					onClose={() => { setOpen(false); return "closed"; }}
					menuClass="flex w-[18rem] flex-col gap-0.5 rounded-xl border border-border lh-surface-raised p-2 text-xs"
				>
					<FontMenuList
						families={fonts === undefined ? undefined : (fonts ?? [...CURATED_FALLBACK_FONTS])}
						effectiveFamily={value}
						defaultLabel={defaultLabel}
						onPick={(family) => {
							setOpen(false);
							onPick(family);
						}}
						footer={
							fonts === undefined
								? undefined
								: fonts === null
									? enumEmpty
										? "Common families — installed fonts could not be read"
										: "Common families — your installed list needs the desktop app"
									: "Your installed fonts"
						}
					/>
				</MenuShell>
			)}
		</span>
	);
}

/** The Colors grid's labels and the one hint that explains a key. */
const COLOR_LABELS: Record<ThemeColorKey, { label: string; note?: string }> = {
	background: { label: "Background" },
	accent: { label: "Accent", note: "Focus rings, toggles, selection" },
	surface: { label: "Surface", note: "Cards, inputs, sidebar" },
	bold: { label: "Bold" },
	border: { label: "Border", note: "auto = text at 12%" },
	italic: { label: "Italic" },
	text: { label: "Text" },
	code: { label: "Inline code" },
	textMuted: { label: "Muted text" },
	error: { label: "Error" },
	success: { label: "Success" },
	warning: { label: "Warning" },
};

/** The test ids of the three rows that predate themes (kept stable). */
const LEGACY_TESTIDS: Partial<Record<ThemeColorKey, string>> = {
	background: "input-background",
	bold: "input-bold-color",
	italic: "input-italic-color",
};

/** The fields where `theme` differs from the preset it was copied from,
 *  as reset paths (empty = nothing to reset). Pure. */
function differingPaths(theme: Theme, base: Theme): ThemeResetPath[] {
	const out: ThemeResetPath[] = [];
	if (theme.mode !== base.mode) out.push("mode");
	if (theme.style !== base.style) out.push("style");
	for (const key of THEME_COLOR_KEYS) if (theme.colors[key] !== base.colors[key]) out.push(`colors.${key}`);
	if (theme.fonts.ui !== base.fonts.ui) out.push("fonts.ui");
	if (theme.fonts.reading !== base.fonts.reading) out.push("fonts.reading");
	if (theme.headingWeight !== base.headingWeight) out.push("headingWeight");
	if (theme.sessionNameSerif !== base.sessionNameSerif) out.push("sessionNameSerif");
	return out;
}

function ColorRow({
	colorKey,
	value,
	onCommit,
	onReset,
}: {
	colorKey: ThemeColorKey;
	value: string;
	onCommit: (next: string) => boolean | Promise<boolean>;
	/** Present only when the value differs from the preset's. */
	onReset?: () => void;
}) {
	const { label, note } = COLOR_LABELS[colorKey];
	return (
		<SettingsRow label={label} hint={note} testid={`row-color-${colorKey}`}>
			<span className="flex items-center gap-2">
				<span
					aria-hidden
					data-testid={`swatch-${colorKey}`}
					className="size-4 shrink-0 rounded-sm border border-border"
					style={{ background: value === "auto" ? AUTO_LINE : value }}
				/>
				<CommitInput
					value={value}
					ariaLabel={`${label.toLowerCase()} hex`}
					testid={LEGACY_TESTIDS[colorKey] ?? `input-color-${colorKey}`}
					onCommit={onCommit}
				/>
				{onReset && (
					<button
						type="button"
						aria-label={`Reset ${label.toLowerCase()}`}
						data-testid={`reset-color-${colorKey}`}
						onClick={onReset}
						className="h-6 shrink-0 rounded-sm px-2 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Reset
					</button>
				)}
			</span>
		</SettingsRow>
	);
}

export function AppearanceSection({
	appearance,
	onSectionChange,
}: {
	/** The record's appearance delta (absent = factory). */
	appearance: AppearanceSettings | undefined;
	/** PUT the whole appearance section; the page re-applies on success. */
	onSectionChange: (next: AppearanceSettings) => boolean | Promise<boolean>;
}) {
	const { appearance: resolved, delta, activeTheme, themes, refreshThemes, saveTheme, deleteTheme } = useAppearance();
	const installed = useInstalledFonts();
	const [themeError, setThemeError] = useState<string | null>(null);

	// Saving a copy of a preset selects the copy server-side and in the
	// provider; the dialog's record mirror can lag a tick behind. Personal
	// writes PUT the whole section, so they carry the provider's selection
	// or they would put the preset back.
	const current: AppearanceSettings | undefined =
		delta?.theme !== undefined && delta.theme !== appearance?.theme ? { ...appearance, theme: delta.theme } : appearance;
	const write = (patch: Partial<AppearanceSettings>) => onSectionChange({ ...current, ...patch });

	const base = activeTheme.basedOn ? themes.find((t) => t.id === activeTheme.basedOn) : undefined;
	const differing = base ? differingPaths(activeTheme, base) : [];

	const edit = async (change: ThemeEdit): Promise<boolean> => {
		try {
			await saveTheme(activeTheme.id, change);
			setThemeError(null);
			return true;
		} catch (error) {
			setThemeError(error instanceof Error ? error.message : "could not save the theme");
			return false;
		}
	};

	const commitColor = (key: ThemeColorKey, raw: string) => {
		const value = raw.trim();
		if (key === "border" && (value === "" || value.toLowerCase() === "auto")) return edit({ colors: { border: "auto" } });
		if (value === "") return true; // nothing to save: the field snaps back
		return edit({ colors: { [key]: value } });
	};

	const removeTheme = async (theme: Theme) => {
		try {
			const activeId = await deleteTheme(theme.id);
			setThemeError(null);
			if (theme.id === activeTheme.id) await write({ theme: activeId });
		} catch (error) {
			setThemeError(error instanceof Error ? error.message : "could not remove the theme");
		}
	};

	return (
		<>
			<ThemeCards
				themes={themes}
				active={activeTheme}
				onSelect={(id) => write({ theme: id })}
				onImported={() => {
					void refreshThemes();
				}}
				onRemove={(theme) => void removeTheme(theme)}
			/>
			<div data-testid="group-colors" className="mt-5 flex flex-col gap-2">
				<div className="flex items-end justify-between gap-4">
					<p className="text-xs text-muted-foreground">Editing a built-in theme saves a copy.</p>
					{differing.length > 0 && (
						<button
							type="button"
							data-testid="colors-reset"
							onClick={() => void edit({ reset: differing })}
							className="h-6 shrink-0 rounded-sm px-2 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							Reset all
						</button>
					)}
				</div>
				{themeError && (
					<p role="alert" data-testid="theme-error" className="text-xs text-error">
						{themeError}
					</p>
				)}
				{!activeTheme.builtin && (
					<SettingsRow label="Name" testid="row-theme-name">
						<CommitInput
							value={activeTheme.name}
							ariaLabel="theme name"
							testid="input-theme-name"
							onCommit={(v) => (v === "" ? true : edit({ name: v }))}
						/>
					</SettingsRow>
				)}
				<p className="mt-2 text-xs text-muted-foreground">Colors</p>
				<div className="grid grid-cols-2 gap-x-10 gap-y-2">
					{THEME_COLOR_KEYS.map((key) => (
						<ColorRow
							key={key}
							colorKey={key}
							value={activeTheme.colors[key]}
							onCommit={(v) => commitColor(key, v)}
							onReset={
								base && activeTheme.colors[key] !== base.colors[key]
									? () => void edit({ reset: [`colors.${key}`] })
									: undefined
							}
						/>
					))}
				</div>
			</div>
			<p className="mt-5 mb-2 text-xs text-muted-foreground">Theme</p>
			<SettingsRow label="Dark mode" hint="The theme's variant" testid="row-theme-mode">
				<Toggle
					checked={activeTheme.mode === "dark"}
					label="Dark mode"
					onChange={(on) => void edit({ mode: on ? "dark" : "light" })}
				/>
			</SettingsRow>
			<SettingsRow label="Reading font" hint={`Empty = ${DEFAULT_READING_FONT}`} testid="row-font">
				<FontPicker
					label="Reading font"
					triggerTestid="font-trigger"
					menuTestid="font-menu"
					value={activeTheme.fonts.reading}
					defaultLabel={DEFAULT_READING_FONT}
					installed={installed}
					onPick={(family) => void edit({ fonts: { reading: family?.trim() || null } })}
				/>
			</SettingsRow>
			<SettingsRow label="Interface font" hint="Buttons, menus and labels" testid="row-ui-font">
				<FontPicker
					label="Interface font"
					triggerTestid="ui-font-trigger"
					menuTestid="ui-font-menu"
					value={activeTheme.fonts.ui}
					defaultLabel={DEFAULT_UI_FONT_LABEL}
					installed={installed}
					onPick={(family) => void edit({ fonts: { ui: family?.trim() || null } })}
				/>
			</SettingsRow>
			<SettingsRow label="Heading weight" testid="row-heading-weight">
				<CommitInput
					type="number"
					value={String(activeTheme.headingWeight)}
					placeholder="900"
					ariaLabel="heading weight"
					testid="input-heading-weight"
					onCommit={(v) => {
						const n = Number(v);
						if (v === "" || !Number.isFinite(n)) return false; // bad input: no write
						return edit({ headingWeight: Math.min(900, Math.max(100, Math.round(n))) });
					}}
				/>
			</SettingsRow>
			<SettingsRow label="Session names in serif" testid="row-session-serif">
				<Toggle
					checked={activeTheme.sessionNameSerif}
					label="session names serif"
					onChange={(on) => void edit({ sessionNameSerif: on })}
				/>
			</SettingsRow>
			<p className="mt-5 mb-2 text-xs text-muted-foreground">Preferences</p>
			<SettingsRow label="Reading font size" hint={`${resolved.proseFontSize}px`} testid="row-prose-size">
				<CommitInput
					type="number"
					value={String(appearance?.proseFontSize ?? "")}
					placeholder="16"
					ariaLabel="prose font size"
					testid="input-prose-size"
					onCommit={(v) => {
						// Empty = factory default (owner, fix wave): omit the key so the record
						// UNSETS and the field stays empty (absence, not null, is the
						// unset for numbers). Number("") is 0, so the old clamp wrote 12.
						if (v === "") {
							return write({ proseFontSize: undefined });
						}
						const n = Number(v);
						if (!Number.isFinite(n)) return false; // bad input: no write, factory stays
						return write({ proseFontSize: Math.min(24, Math.max(12, Math.round(n))) });
					}}
				/>
			</SettingsRow>
			<SettingsRow label="Code ligatures" testid="row-code-ligatures">
				<Toggle
					checked={resolved.codeLigatures}
					label="Code ligatures"
					onChange={(on) => write({ codeLigatures: on })}
				/>
			</SettingsRow>
			<SettingsRow label="Compact session list" testid="row-compact-session-list">
				<Toggle
					checked={resolved.compactSessionList}
					label="Compact session list"
					onChange={(on) => write({ compactSessionList: on })}
				/>
			</SettingsRow>
			<SettingsRow label="Transcript width" testid="row-transcript-width">
				<TranscriptWidthSlider
					value={resolved.transcriptMaxWidth}
					// Full = absence (the unset representation for numbers).
					onCommit={(rem) => { void write({ transcriptMaxWidth: rem ?? undefined }); }}
				/>
			</SettingsRow>
			<SettingsRow label="Adapt question layout" testid="row-adaptive-questions">
				<Toggle
					checked={resolved.adaptiveQuestions}
					label="Adapt question layout"
					onChange={(on) => write({ adaptiveQuestions: on })}
				/>
			</SettingsRow>
		</>
	);
}

export function StartExpandedSwitches({ onToggle }: { onToggle: (kind: DisclosureKind) => void }) {
	const { appearance } = useAppearance();
	return (
		<>
			<p className="mt-5 mb-2 text-xs uppercase tracking-widest text-muted-foreground">Start expanded</p>
			{DISCLOSURE_KINDS.map((kind) => (
				<SettingsRow key={kind} label={DISCLOSURES[kind].label} testid={`row-expand-${kind}`}>
					<Toggle
						checked={appearance.expandByDefault[kind]}
						label={DISCLOSURES[kind].label}
						onChange={() => onToggle(kind)}
					/>
				</SettingsRow>
			))}
		</>
	);
}

export function GraphSection({
	graph,
	onSectionChange,
}: {
	graph: GraphSettings | undefined;
	onSectionChange: (next: GraphSettings) => boolean | Promise<boolean>;
}) {
	// Wave 7 collapse (owner ruling 2026-09-23): the section is the MASTER
	// SWITCH — the embedding/clustering/labeling rungs are gone; clustering
	// is the free birth-session partition derived on read, labels ARE session
	// names. The chunk budget (2026-10-02) joined it as the section's second
	// and only other control: it denominates the coverage ring AND gates the
	// auto-extraction trigger (turn settle ≥ budget fires the run).
	//
	// Resolved through the SAME core resolver the server's effective
	// settings use (one source of truth, the 4096-fallback fix 2026-10-02):
	// the hint and placeholder report exactly the number the trigger waits
	// for — never a second hand-rolled default.
	const resolved = resolveSettings(graph === undefined ? null : { version: 1, graph }).graph;
	return (
		<>
			{/* EXTRACTION (renamed, owner 2026-10-06): this switch is the DATA
			    channel — the pipeline, the auditor, the prober's graph tools. It
			    was born labeled "Graph" and that label lied once the rendering
			    switch below arrived: off ≠ no graph, off = the graph stops
			    growing. The testid keeps the old name's shape (row-enabled) so
			    this stays one rename, not a test re-pin. */}
			<SettingsRow label="Extraction" hint="Off = the graph stops growing" testid="graph-row-enabled">
				<Toggle
					checked={graph?.enabled ?? true}
					label="extraction enabled"
					onChange={(on) =>
						// Compose, never replace-whole (the section PUT is, but the
					// row must not drop its sibling field — fixed with the budget
					// row's arrival: the old { enabled: on } wiped a stored budget).
						onSectionChange({ ...graph, enabled: on })
					}
				/>
			</SettingsRow>
			{/* GRAPH RENDERING (owner, 2026-10-06 — the release graph-controls
			    round): display-only. Off = the home shows the chains view
			    instead of the canvas. The ledgers, the pipeline, everything
			    data keeps working — that is the extraction switch above. */}
			<SettingsRow label="Graph rendering" hint="Off = home shows the chains view" testid="graph-row-rendering">
				<Toggle
					checked={graph?.rendering ?? true}
					label="graph rendering enabled"
					onChange={(on) => onSectionChange({ ...graph, rendering: on })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Extraction chunk budget"
				hint={`${resolved.extractionChunkTokens} tok`}
				testid="graph-row-chunk-tokens"
			>
				<CommitInput
					type="number"
					value={String(graph?.extractionChunkTokens ?? "")}
					placeholder={String(resolved.extractionChunkTokens)}
					ariaLabel="extraction chunk budget"
					testid="input-chunk-tokens"
					onCommit={(v) => {
						// Empty = factory default (the fix-wave discipline): absence is
						// the unset for numbers — Number("") is 0, so clamping would
						// write the floor instead of unsetting.
						if (v === "") {
							return onSectionChange({ ...graph, extractionChunkTokens: undefined });
						}
						const n = Number(v);
						if (!Number.isFinite(n) || n <= 0) return false; // bad input: no write
						// Mirror the server sanitize exactly: floor only (cost
						// protection), no ceiling — a big budget is the user's call.
						return onSectionChange({
							...graph,
							extractionChunkTokens: Math.max(EXTRACTION_CHUNK_TOKENS_FLOOR, Math.round(n)),
						});
					}}
				/>
			</SettingsRow>
			<SettingsGroup label="Topic Organization" testid="group-topics">
				<SettingsRow
					label="Topic granularity"
					hint="Cluster size from fine-grained subtopics to broad exam areas"
					testid="graph-row-topic-granularity"
				>
					<TopicGranularitySlider
						value={graph?.topics?.granularity ?? resolved.topics.granularity ?? "balanced"}
						onChange={(val) => {
							void onSectionChange({
								...graph,
								topics: {
									...graph?.topics,
									granularity: val,
								},
							});
						}}
					/>
				</SettingsRow>

				<div
					className="flex flex-col gap-2.5 py-1"
					data-testid="graph-row-topic-unification"
				>
					<div className="flex items-baseline justify-between gap-4">
						<span className="min-w-0">
							<span className="block font-prose text-(length:--lh-prose-size)">Cross-material unification</span>
							<span className="block text-xs text-muted-foreground/70">
								Merge scope across chats, notes, and imported documents
							</span>
						</span>
					</div>
					<TopicUnificationSelector
						value={graph?.topics?.unification ?? resolved.topics.unification ?? "folder"}
						onChange={(val) => {
							void onSectionChange({
								...graph,
								topics: {
									...graph?.topics,
									unification: val,
								},
							});
						}}
					/>
				</div>

				<div className="pt-1">
					<TopicPromptDisclosure
						value={graph?.topics?.customPrompt ?? ""}
						onCommit={(val) => {
							void onSectionChange({
								...graph,
								topics: {
									...graph?.topics,
									customPrompt: val,
								},
							});
						}}
					/>
				</div>
			</SettingsGroup>
		</>
	);
}
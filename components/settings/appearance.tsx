"use client";
/**
 * THE APPEARANCE APPLICATION (thin settings wave, 2026-09-19; theme wave,
 * 2026-11-04): the settings record's appearance section — the active
 * theme, the style, the color overrides, the type knobs — applied as RUNTIME CSS
 * variables on <html>, plus the `dark`/`light` class the theme declares
 * and the `data-style` attribute.
 *
 * Why variables and not className swaps: every seam the settings touch was
 * built token-first (--background, --font-prose, --lh-ink-strong, …), so
 * application is setProperty and nothing re-renders. First paint is the
 * layout's job: app/layout.tsx server-renders the theme's class and color
 * variables on <html> from the record, so no frame ever shows the wrong
 * theme; this provider owns every live switch after that.
 *
 * The provider is mounted at the ROOT LAYOUT level (like ActivityProvider):
 * every page picks appearance up on load. The settings page writes a
 * section, hands the new appearance here, and the vars move immediately.
 *
 * (The open-settings keyboard chord lives in components/keyboard-shortcuts.tsx
 * with the other navigations — mod+, pushes /settings from anywhere.)
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useOptionalServerEvent } from "@/components/server-events";
import {
	BUILTIN_THEMES,
	DISCLOSURE_KINDS,
	effectiveColors,
	FACTORY_SETTINGS,
	resolveExpandByDefault,
	resolveLook,
	resolveTheme,
	styledThemeVars,
	themeStyleId,
	type AppearanceSettings,
	type RenderedMode,
	type Theme,
	type ThemeColorKey,
	type ThemeColors,
	type ThemeResetPath,
	type ThemeStyle,
} from "@/src/core";
import { applyExpandByDefault } from "@/components/disclosure-store";

/** The resolved, fully-concrete appearance view (delta + factory merged).
 *  The reading font, session-name face and heading weight come from the
 *  active `theme` when the delta does not set them (a v1 record's keys
 *  still win; v2 records have none). */
export function resolveAppearance(delta: AppearanceSettings | undefined, theme?: Theme) {
	const f = FACTORY_SETTINGS.appearance;
	const look = resolveLook(theme ?? resolveTheme(undefined), delta);
	return {
		theme: delta?.theme ?? f.theme,
		style: look.style,
		background: delta?.background ?? f.background,
		colors: delta?.colors ?? f.colors,
		fontFamily: look.readingFont,
		proseFontSize: delta?.proseFontSize ?? f.proseFontSize,
		codeLigatures: delta?.codeLigatures ?? f.codeLigatures,
		sessionNameSerif: look.sessionNameSerif,
		transcriptMaxWidth: delta?.transcriptMaxWidth ?? f.transcriptMaxWidth,
		adaptiveQuestions: delta?.adaptiveQuestions ?? f.adaptiveQuestions,
		compactSessionList: delta?.compactSessionList ?? f.compactSessionList,
		mdRendering: {
			headingWeight: look.headingWeight,
			boldColor: delta?.mdRendering?.boldColor ?? f.mdRendering.boldColor,
			italicColor: delta?.mdRendering?.italicColor ?? f.mdRendering.italicColor,
		},
		expandByDefault: resolveExpandByDefault(delta?.expandByDefault),
	};
}

/** THE mapping: resolved appearance + active theme → the CSS variables to
 *  set on <html>. Look (colors, style, fonts, heading weight, title face):
 *  core/theme-styles.ts styledThemeVars. Personal knobs: here. Pure. */
export function appearanceVars(
	a: ReturnType<typeof resolveAppearance>,
	theme: Theme,
): Record<string, string> {
	const vars = styledThemeVars(theme, a);
	// The ONE documented reading-size variable (typography round 4): prose,
	// inputs, and session titles all read it, so one setProperty moves them.
	vars["--lh-prose-size"] = `${a.proseFontSize}px`;
	// Code surfaces opt in to this token; never change prose or UI shaping.
	// "normal" permits the font's behavior rather than forcing glyph joining.
	vars["--lh-code-ligatures"] = a.codeLigatures ? "normal" : "none";
	// The session transcript's maximum width (rem). Absent = Full: the
	// stylesheet's `none` returns, exactly today's full-width column.
	if (a.transcriptMaxWidth !== null) vars["--lh-transcript-max"] = `${a.transcriptMaxWidth}rem`;
	return vars;
}

/** Pure: the previously-applied names ABSENT from the next var set —
 *  these get removeProperty so the factory stylesheet value returns.
 *  (Owner repro, fix wave: resets and toggle-backs never reverted because
 *  application only ever SET properties — the removal half was missing.)
 *  Exported for tests. */
export function staleVarNames(
	prevNames: readonly string[],
	nextVars: Record<string, string>,
): string[] {
	return prevNames.filter((n) => !(n in nextVars));
}

/** The body of PATCH /api/themes/[id] (core/theme-patch.ts). */
export interface ThemeEdit {
	name?: string;
	mode?: RenderedMode;
	style?: ThemeStyle;
	colors?: Partial<Record<ThemeColorKey, string>>;
	fonts?: { ui?: string | null; reading?: string | null };
	headingWeight?: number;
	sessionNameSerif?: boolean;
	reset?: ThemeResetPath[];
}

async function requestJson<T>(url: string, method: string, body?: unknown): Promise<T> {
	let res: Response;
	try {
		res = await fetch(url, {
			method,
			...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
		});
	} catch {
		throw new Error("network error");
	}
	const out = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new Error(out.error ?? `request failed (${res.status})`);
	return out;
}

interface AppearanceContextValue {
	/** Resolved appearance (the record's delta over the factory). */
	appearance: ReturnType<typeof resolveAppearance>;
	/** The raw record delta — what a section write composes onto. */
	delta: AppearanceSettings | undefined;
	/** The active theme's variant (the class on <html>). */
	resolvedMode: RenderedMode;
	/** The active theme (Default when the record's id is gone). */
	activeTheme: Theme;
	/** The active theme with every override applied — what is on screen. */
	colors: ThemeColors;
	/** Presets, then imported customs. */
	themes: Theme[];
	/** Re-read the catalog after an import or a removal. */
	refreshThemes: () => Promise<void>;
	/** Edit a theme live. Saves are serialized; editing a preset makes the
	 *  server copy it, and the copy becomes active here without a refetch.
	 *  Later queued saves aimed at that preset land on the copy. Resolves
	 *  to the saved theme; rejects with the server's message. */
	saveTheme: (id: string, edit: ThemeEdit) => Promise<Theme>;
	/** Remove an imported theme. When it was active the provider switches to
	 *  the server's fallback. Resolves to the active theme id afterwards. */
	deleteTheme: (id: string) => Promise<string>;
	/** Called by the settings page after a successful section PUT. */
	onAppearanceChange: (delta: AppearanceSettings | undefined) => void;
}

const DEFAULT_CONTEXT_THEME = resolveTheme(undefined);

const AppearanceContext = createContext<AppearanceContextValue>({
	appearance: resolveAppearance(undefined),
	delta: undefined,
	resolvedMode: DEFAULT_CONTEXT_THEME.mode,
	activeTheme: DEFAULT_CONTEXT_THEME,
	colors: DEFAULT_CONTEXT_THEME.colors,
	themes: [...BUILTIN_THEMES],
	refreshThemes: async () => {},
	saveTheme: async () => DEFAULT_CONTEXT_THEME,
	deleteTheme: async () => DEFAULT_CONTEXT_THEME.id,
	onAppearanceChange: () => {},
});

export function useAppearance() {
	return useContext(AppearanceContext);
}

export function AppearanceProvider({
	children,
	initialAppearance,
	initialTheme,
}: {
	children: React.ReactNode;
	/** The record's appearance delta, read server-side by the layout. */
	initialAppearance: AppearanceSettings | undefined;
	/** The active theme the layout resolved (a custom one included). */
	initialTheme: Theme;
}) {
	const [delta, setDelta] = useState<AppearanceSettings | undefined>(initialAppearance);
	const [themes, setThemes] = useState<Theme[]>(() =>
		initialTheme.builtin ? [...BUILTIN_THEMES] : [...BUILTIN_THEMES, initialTheme],
	);
	const appliedRef = useRef<string>("");
	const activeTheme = useMemo(
		() => resolveTheme(delta?.theme ?? FACTORY_SETTINGS.appearance.theme, themes.filter((t) => !t.builtin)),
		[delta?.theme, themes],
	);
	const appearance = useMemo(() => resolveAppearance(delta, activeTheme), [delta, activeTheme]);
	const mode = activeTheme.mode;
	const colors = useMemo(() => effectiveColors(activeTheme, appearance), [activeTheme, appearance]);

	const styleId = themeStyleId(activeTheme, appearance);

	// The mode lives on <html> as a class, for every `.dark`/`.light` rule
	// and variant (the style as `data-style`). A LAYOUT effect (the vars below apply earlier): descendants'
	// passive effects run after it, so anything reading computed tokens
	// (the graph canvas) sees the new mode, and the swap lands before paint.
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.classList.toggle("dark", mode === "dark");
		root.classList.toggle("light", mode === "light");
		root.dataset.style = styleId;
	}, [mode, initialTheme.mode, styleId, initialAppearance?.style]);

	// The vars apply on every change — stringified as the change signal.
	const vars = useMemo(() => appearanceVars(appearance, activeTheme), [appearance, activeTheme]);
	// A refreshed server layout can rewrite <html>'s class/style while the
	// mounted provider retains a newer local save. Reapply that live state
	// when the server-rendered palette changes, even within the same mode.
	const serverKey = JSON.stringify(styledThemeVars(initialTheme, initialAppearance));
	const key = useMemo(() => JSON.stringify([vars, serverKey]), [vars, serverKey]);
	// REMOVAL is half the job (owner repro, fix wave): a later write that
	// OMITS a var (empty font = factory, serif toggle back on) must clear
	// the previously-set inline value or the stale one wins forever. Every
	// name this effect has ever set is tracked; names absent from the new
	// set are removed so the stylesheet value returns.
	// An INSERTION effect: it runs before every layout effect of the
	// commit, descendants' included, so a descendant measuring text in a
	// layout effect (the adaptive question layout) already sees the new
	// font and sizes rather than the previous ones.
	const appliedNamesRef = useRef<Set<string>>(new Set());
	useInsertionEffect(() => {
		if (appliedRef.current === key) return;
		appliedRef.current = key;
		const root = document.documentElement;
		for (const name of staleVarNames([...appliedNamesRef.current], vars)) {
			root.style.removeProperty(name);
			appliedNamesRef.current.delete(name);
		}
		for (const [name, value] of Object.entries(vars)) {
			root.style.setProperty(name, value);
			appliedNamesRef.current.add(name);
		}
	}, [key, vars]);

	// A changed Start expanded switch becomes the state of every block of
	// its kind, replacing any keyboard toggle of that kind.
	const expandByDefault = appearance.expandByDefault;
	const appliedExpandRef = useRef(expandByDefault);
	useEffect(() => {
		for (const kind of DISCLOSURE_KINDS) {
			if (expandByDefault[kind] !== appliedExpandRef.current[kind]) applyExpandByDefault(kind, expandByDefault[kind]);
		}
		appliedExpandRef.current = expandByDefault;
	}, [expandByDefault]);

	// The desktop shell's native chrome (window background, Windows/Linux
	// control overlay) follows the theme — absent in a browser.
	const background = colors.background;
	useEffect(() => {
		window.lh?.setAppearance?.({ mode, background });
	}, [mode, background]);

	const refreshThemes = useCallback(async () => {
		try {
			const res = await fetch("/api/themes");
			if (!res.ok) return;
			const body = (await res.json()) as { themes?: Theme[] };
			if (Array.isArray(body.themes)) setThemes(body.themes);
		} catch {
			/* the presets stay — not worth a crash */
		}
	}, []);

	// One catalog read per app load (the imported customs).
	useEffect(() => {
		void refreshThemes();
	}, [refreshThemes]);

	const onAppearanceChange = useCallback((next: AppearanceSettings | undefined) => {
		// There is no startup settings GET to race this save: the layout
		// seeds the record synchronously into the provider's initial state.
		setDelta(next);
	}, []);

	useOptionalServerEvent("settings-changed", () => {
		void refreshThemes();
		void fetch("/api/settings")
			.then((res) => (res.ok ? res.json() : null))
			.then((body: { settings?: { appearance?: AppearanceSettings } | null } | null) => {
				if (body && "settings" in body) {
					onAppearanceChange(body.settings?.appearance);
				}
			})
			.catch(() => {
				/* keep current appearance when refetch fails */
			});
	});

	// Saves run one at a time. A save that creates a copy of a preset
	// records preset → copy so saves queued behind it hit the copy; the
	// record clears when the queue drains (callers then hold the new id).
	const queueRef = useRef<Promise<unknown>>(Promise.resolve());
	const pendingRef = useRef(0);
	const copiesRef = useRef(new Map<string, string>());
	const settle = () => {
		if (--pendingRef.current === 0) copiesRef.current.clear();
	};
	const upsertTheme = useCallback((theme: Theme) => {
		setThemes((prev) => (prev.some((t) => t.id === theme.id) ? prev.map((t) => (t.id === theme.id ? theme : t)) : [...prev, theme]));
	}, []);

	const saveTheme = useCallback(
		(id: string, edit: ThemeEdit) => {
			pendingRef.current++;
			const run = async () => {
				const target = copiesRef.current.get(id) ?? id;
				const out = await requestJson<{ theme: Theme; created: boolean }>(`/api/themes/${encodeURIComponent(target)}`, "PATCH", edit);
				upsertTheme(out.theme);
				if (out.created) {
					copiesRef.current.set(id, out.theme.id);
					setDelta((d) => ({ ...d, theme: out.theme.id }));
				}
				return out.theme;
			};
			const result = queueRef.current.then(run, run);
			queueRef.current = result.then(settle, settle);
			return result;
		},
		[upsertTheme],
	);

	const deleteTheme = useCallback(async (id: string) => {
		const out = await requestJson<{ theme: Theme; active: string }>(`/api/themes/${encodeURIComponent(id)}`, "DELETE");
		setThemes((prev) => prev.filter((t) => t.id !== id));
		setDelta((d) => (d?.theme === id ? { ...d, theme: out.active } : d));
		return out.active;
	}, []);

	const value = useMemo(
		() => ({ appearance, delta, resolvedMode: mode, activeTheme, colors, themes, refreshThemes, saveTheme, deleteTheme, onAppearanceChange }),
		[appearance, delta, mode, activeTheme, colors, themes, refreshThemes, saveTheme, deleteTheme, onAppearanceChange],
	);
	return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

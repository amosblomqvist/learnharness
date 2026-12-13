/**
 * THEMES (theme wave, 2026-11-04): the color vocabulary the user picks,
 * imports and exports, and its translation into the shadcn tokens the
 * components already consume. Pure and browser-safe: the layout (first
 * paint), the provider, the Settings section and the themes API share it.
 *
 * A theme is 12 colors plus the variant it renders as (dark/light), its
 * style, fonts, heading weight and session-name face (file format 2;
 * format-1 files, colors and mode only, upgrade on read). Built-in
 * presets live here; custom ones are JSON files under
 * config.THEMES_DIR (the ThemeStore port).
 *
 * A theme owns the whole look (phase 2): the settings record names the
 * active theme by id and keeps only personal settings (reading size,
 * ligatures, transcript width, …). Customising a preset saves a copy,
 * "<Preset> (custom)" with `basedOn` = the preset; presets never change.
 * See docs/themes.md.
 */


/** The variant on screen: the `dark`/`light` class on <html>. */
export type ThemeMode = "dark" | "light";

/** The 12 theme colors, in the order the Settings grid shows them. */
export const THEME_COLOR_KEYS = [
	"background",
	"accent",
	"surface",
	"bold",
	"border",
	"italic",
	"text",
	"code",
	"textMuted",
	"error",
	"success",
	"warning",
] as const;

/** One of the twelve theme colors. */
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
/** A validated #rgb / #rrggbb string: only isHex and parseHex make one. */
export type Hex = string & { readonly __hex: unique symbol };
/** The UI line color: a hex, or "auto" = the text color at 12%. */
export type LineColor = "auto" | Hex;
/** A full palette: every key a hex, `border` a LineColor. */
export type ThemeColors = Record<Exclude<ThemeColorKey, "border">, Hex> & { border: LineColor };

/** The style ids a theme can name; THEME_STYLES (theme-styles.ts) holds
 *  each one's tokens. */
export const THEME_STYLE_IDS = ["default", "brutalist", "glass"] as const;
export type ThemeStyle = (typeof THEME_STYLE_IDS)[number];

export function isThemeStyle(value: unknown): value is ThemeStyle {
	return (THEME_STYLE_IDS as readonly unknown[]).includes(value);
}

/** Length caps: a name shows in a card and a font name in a CSS value. */
export const THEME_NAME_MAX = 80;
export const FONT_NAME_MAX = 200;

/** The theme file format this build writes; newer files are refused. */
export const THEME_FILE_FORMAT = 2;
/** What a format-1 file and a preset get: the factory heading weight
 *  (900) and serif session names. */
export const DEFAULT_HEADING_WEIGHT = 900;
export const DEFAULT_SESSION_NAME_SERIF = true;

/** The file / JSON shape (import, export and THEMES_DIR), format 2. */
export interface ThemeFile {
	format: typeof THEME_FILE_FORMAT;
	name: string;
	mode: ThemeMode;
	colors: ThemeColors;
	style: ThemeStyle;
	/** CSS font-family values; null keeps the style's / stylesheet's. */
	fonts: { ui: string | null; reading: string | null };
	headingWeight: number;
	sessionNameSerif: boolean;
	/** The preset this theme was copied from, or null. */
	basedOn: string | null;
}

/** A theme in the catalog: a preset (`builtin`) or an imported file,
 *  addressed by its slug id. */
export interface Theme extends ThemeFile {
	id: string;
	builtin: boolean;
}

/** The theme a record without `appearance.theme` renders. */
export const DEFAULT_THEME_ID = "default";

/** #rgb / #rrggbb (case-insensitive). Mirrors settings.isHexColor without
 *  importing it (settings.ts imports this module's types). */
export function isHex(value: unknown): value is Hex {
	return typeof value === "string" && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value);
}

/** A hex literal known to be valid (presets, tests); throws otherwise. */
export function parseHex(value: string): Hex {
	if (!isHex(value)) throw new Error(`"${value}" is not a #hex color`);
	return value;
}

class ColorError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The palette, or a ColorError naming the first bad key (grid order).
 *  `v1BorderOverride` is null for format 2, else the format-1 flag: a
 *  format-1 border painted lines only as the user's override. */
function parseColors(c: Record<string, unknown>, v1BorderOverride: boolean | null): ThemeColors {
	const hex = (key: ThemeColorKey): Hex => {
		const v = c[key];
		if (isHex(v)) return v;
		throw new ColorError(`colors.${key} must be a #hex color`);
	};
	const line = (): LineColor => {
		if (v1BorderOverride !== null) {
			const h = hex("border");
			return v1BorderOverride ? h : "auto";
		}
		const v = c.border;
		if (v === "auto" || isHex(v)) return v;
		throw new ColorError('colors.border must be "auto" or a #hex color');
	};
	return {
		background: hex("background"), accent: hex("accent"), surface: hex("surface"), bold: hex("bold"),
		border: line(), italic: hex("italic"), text: hex("text"), code: hex("code"), textMuted: hex("textMuted"),
		error: hex("error"), success: hex("success"), warning: hex("warning"),
	};
}

function fontOrNull(value: unknown): value is string | null {
	return value === null || (typeof value === "string" && value.trim() !== "");
}

/** Validate a theme file, upgrading format 1 (no `format`): `{ ok: false,
 *  error }` names the first bad field so the import card can say what is
 *  wrong. Unknown keys drop. A format-1 border becomes "auto" unless the
 *  file carried `borderOverride: true`, which keeps its hex. */
export function parseThemeFile(raw: unknown, enforceCaps = true): { ok: true; theme: ThemeFile } | { ok: false, error: string } {
	if (!isObject(raw)) return { ok: false, error: "theme must be a JSON object" };
	const r = raw;
	if (r.format !== undefined && r.format !== 1 && r.format !== THEME_FILE_FORMAT) {
		return typeof r.format === "number" && r.format > THEME_FILE_FORMAT
			? { ok: false, error: `theme format ${r.format} is newer than this app supports (${THEME_FILE_FORMAT}); update LearnHarness` }
			: { ok: false, error: `format must be ${THEME_FILE_FORMAT}` };
	}
	const v1 = r.format !== THEME_FILE_FORMAT;
	if (typeof r.name !== "string" || !r.name.trim()) return { ok: false, error: "name must be a non-empty string" };
	if (enforceCaps && r.name.trim().length > THEME_NAME_MAX) return { ok: false, error: `name must be at most ${THEME_NAME_MAX} characters` };
	if (!themeIdFromName(r.name)) return { ok: false, error: "name must contain a letter or digit" };
	if (r.mode !== "dark" && r.mode !== "light") return { ok: false, error: 'mode must be "dark" or "light"' };
	if (!isObject(r.colors)) return { ok: false, error: "colors must be an object" };
	let colors: ThemeColors;
	try {
		colors = parseColors(r.colors, v1 ? r.borderOverride === true : null);
	} catch (e) {
		if (e instanceof ColorError) return { ok: false, error: e.message };
		throw e;
	}
	const base: Pick<ThemeFile, "format" | "name" | "mode" | "colors"> = { format: THEME_FILE_FORMAT, name: r.name.trim(), mode: r.mode, colors };
	if (v1) {
		return {
			ok: true,
			theme: {
				...base, style: "default", fonts: { ui: null, reading: null },
				headingWeight: DEFAULT_HEADING_WEIGHT, sessionNameSerif: DEFAULT_SESSION_NAME_SERIF, basedOn: null,
			},
		};
	}
	if (!isThemeStyle(r.style)) return { ok: false, error: `style must be one of: ${THEME_STYLE_IDS.join(", ")}` };
	if (!isObject(r.fonts)) return { ok: false, error: "fonts must be an object" };
	const { ui, reading } = r.fonts;
	if (!fontOrNull(ui)) return { ok: false, error: "fonts.ui must be a font name or null" };
	if (!fontOrNull(reading)) return { ok: false, error: "fonts.reading must be a font name or null" };
	if (enforceCaps && ui !== null && ui.length > FONT_NAME_MAX) return { ok: false, error: `fonts.ui must be at most ${FONT_NAME_MAX} characters` };
	if (enforceCaps && reading !== null && reading.length > FONT_NAME_MAX) return { ok: false, error: `fonts.reading must be at most ${FONT_NAME_MAX} characters` };
	const w = r.headingWeight;
	if (typeof w !== "number" || !Number.isInteger(w) || w < 100 || w > 900) {
		return { ok: false, error: "headingWeight must be an integer from 100 to 900" };
	}
	if (typeof r.sessionNameSerif !== "boolean") return { ok: false, error: "sessionNameSerif must be true or false" };
	if (r.basedOn !== null && !isThemeId(r.basedOn)) return { ok: false, error: "basedOn must be a theme id or null" };
	return {
		ok: true,
		theme: { ...base, style: r.style, fonts: { ui, reading }, headingWeight: w, sessionNameSerif: r.sessionNameSerif, basedOn: r.basedOn },
	};
}

/** The sanitizer form for files already on disk: the theme, or null when
 *  anything is off. Length caps apply only where a user writes. */
export function sanitizeThemeFile(raw: unknown): ThemeFile | null {
	const parsed = parseThemeFile(raw, false);
	return parsed.ok ? parsed.theme : null;
}

/** "Rosé Pine Moon" → "rose-pine-moon". Empty when nothing survives. */
export function themeIdFromName(name: string): string {
	return name
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, 64)
		.replace(/^-+|-+$/g, "");
}

/** The first free slot for `name`: "<name>" with its slug id, then
 *  "<name> 2" with "<id>-2", … `taken` decides which slots are in use. */
export function nextThemeSlot(name: string, taken: (slot: { id: string; name: string }) => boolean): { id: string; name: string } {
	const baseId = themeIdFromName(name);
	for (let n = 1; ; n++) {
		const suffix = n === 1 ? "" : `-${n}`;
		const slot = {
			id: `${baseId.slice(0, 64 - suffix.length).replace(/-+$/g, "")}${suffix}`,
			name: n === 1 ? name : `${name} ${n}`,
		};
		if (!taken(slot)) return slot;
	}
}

/** Valid theme ids: the slug grammar themeIdFromName produces. */
export function isThemeId(value: unknown): value is string {
	return typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;
}

/** A preset: the given palette with "auto" lines (presets never paint
 *  their `border` hex as lines) and the format-2 defaults. */
function builtin(name: string, mode: ThemeMode, c: Record<Exclude<ThemeColorKey, "border">, string>, id = themeIdFromName(name), look: Partial<Pick<ThemeFile, "style" | "fonts" | "headingWeight" | "sessionNameSerif">> = {}): Theme {
	const colors: ThemeColors = {
		background: parseHex(c.background), accent: parseHex(c.accent), surface: parseHex(c.surface), bold: parseHex(c.bold),
		border: "auto", italic: parseHex(c.italic), text: parseHex(c.text), code: parseHex(c.code), textMuted: parseHex(c.textMuted),
		error: parseHex(c.error), success: parseHex(c.success), warning: parseHex(c.warning),
	};
	return {
		id, builtin: true, format: THEME_FILE_FORMAT, name, mode, colors, style: look.style ?? "default", fonts: look.fonts ?? { ui: null, reading: null },
		headingWeight: look.headingWeight ?? DEFAULT_HEADING_WEIGHT, sessionNameSerif: look.sessionNameSerif ?? DEFAULT_SESSION_NAME_SERIF, basedOn: null,
	};
}

/** The presets, in grid order. Default = the app's original dark palette
 *  (app/globals.css carries it as literals; tests pin the two equal).
 *  Catppuccin: base/surface0/surface1, mauve accent, lavender/pink/peach
 *  emphasis; Latte takes mantle/surface0 instead, because surface0 on a
 *  light page reads as a heavy gray slab, and Frappé's bold is flamingo
 *  (owner, 2026-11-04).
 *  Rosé Pine: base/surface/highlight-med, iris accent, iris/rose/gold
 *  emphasis. Gruvbox Dark: medium (bg0/bg0_s/bg2) with the bright
 *  accents; orange accent, blue/purple/aqua emphasis. Ivory: warm ivory
 *  page, terracotta accent, blue/green/clay emphasis. Pastel: a gray-cream
 *  page with soft green, purple and orange inks. NvChad Onedark: base46's
 *  onedark. Brutalist / Brutalist Light: pure black or white page, gray
 *  surface, text-colored accent, desaturated status colors, on the
 *  `brutalist` style (square, mono, flat). Liquid Glass / Liquid Glass
 *  Dark: Apple system colors on the `glass` style, bold headings, sans
 *  session names. */
export const BUILTIN_THEMES: readonly Theme[] = [
	builtin("Default", "dark", {
		background: "#141414", surface: "#1c1c1c", text: "#e6e6e6", textMuted: "#8d8d8d",
		accent: "#8d8d8d", bold: "#e6e6e6", italic: "#e6e6e6", code: "#e6e6e6",
		error: "#ef4444", success: "#22c55e", warning: "#f59e0b",
	}, DEFAULT_THEME_ID),
	builtin("Catppuccin Latte", "light", {
		background: "#eff1f5", surface: "#e6e9ef", text: "#4c4f69", textMuted: "#6c6f85",
		accent: "#8839ef", bold: "#7287fd", italic: "#ea76cb", code: "#fe640b",
		error: "#d20f39", success: "#307820", warning: "#df8e1d",
	}),
	builtin("Catppuccin Frappé", "dark", {
		background: "#303446", surface: "#414559", text: "#c6d0f5", textMuted: "#a5adce",
		accent: "#ca9ee6", bold: "#eebebe", italic: "#f4b8e4", code: "#ef9f76",
		error: "#e78284", success: "#a6d189", warning: "#e5c890",
	}),
	builtin("Catppuccin Macchiato", "dark", {
		background: "#24273a", surface: "#363a4f", text: "#cad3f5", textMuted: "#a5adcb",
		accent: "#c6a0f6", bold: "#b7bdf8", italic: "#f5bde6", code: "#f5a97f",
		error: "#ed8796", success: "#a6da95", warning: "#eed49f",
	}),
	builtin("Catppuccin Mocha", "dark", {
		background: "#1e1e2e", surface: "#313244", text: "#cdd6f4", textMuted: "#a6adc8",
		accent: "#cba6f7", bold: "#b4befe", italic: "#f5c2e7", code: "#fab387",
		error: "#f38ba8", success: "#a6e3a1", warning: "#f9e2af",
	}),
	builtin("Rosé Pine", "dark", {
		background: "#191724", surface: "#1f1d2e", text: "#e0def4", textMuted: "#908caa",
		accent: "#c4a7e7", bold: "#c4a7e7", italic: "#ebbcba", code: "#f6c177",
		error: "#eb6f92", success: "#9ccfd8", warning: "#f6c177",
	}),
	builtin("Rosé Pine Dawn", "light", {
		background: "#faf4ed", surface: "#fffaf3", text: "#575279", textMuted: "#797593",
		accent: "#907aa9", bold: "#907aa9", italic: "#d7827e", code: "#ea9d34",
		error: "#b4637a", success: "#467881", warning: "#ea9d34",
	}),
	builtin("Gruvbox Dark", "dark", {
		background: "#282828", surface: "#32302f", text: "#ebdbb2", textMuted: "#a89984",
		accent: "#fe8019", bold: "#83a598", italic: "#d3869b", code: "#8ec07c",
		error: "#fb4934", success: "#b8bb26", warning: "#fabd2f",
	}),
	builtin("Ivory", "light", {
		background: "#faf9f5", surface: "#f0eee6", text: "#3d3d3a", textMuted: "#83827d",
		accent: "#d97757", bold: "#3266c9", italic: "#3f8f6b", code: "#c4613f",
		error: "#c43d3d", success: "#35785a", warning: "#b8822a",
	}),
	builtin("Pastel", "light", {
		background: "#f2f0e8", surface: "#e8e6dc", text: "#4a4842", textMuted: "#8a857a",
		accent: "#4f8a46", bold: "#4f8a46", italic: "#8a5cb5", code: "#b8623b",
		error: "#c0533f", success: "#41723a", warning: "#b8862c",
	}),
	builtin("NvChad Onedark", "dark", {
		background: "#1e222a", surface: "#282c34", text: "#abb2bf", textMuted: "#69717a",
		accent: "#61afef", bold: "#c882e7", italic: "#a3b8ef", code: "#e7c787",
		error: "#e06c75", success: "#98c379", warning: "#e7c787",
	}),
	builtin("Brutalist", "dark", {
		background: "#000000", surface: "#111111", text: "#ffffff", textMuted: "#9a9a9a",
		accent: "#ffffff", bold: "#ffffff", italic: "#d4d4d4", code: "#e5e5e5",
		error: "#e0736b", success: "#7fbf8a", warning: "#d9b25c",
	}, undefined, { style: "brutalist", headingWeight: 800, sessionNameSerif: false }),
	builtin("Brutalist Light", "light", {
		background: "#ffffff", surface: "#f2f2f2", text: "#000000", textMuted: "#666666",
		accent: "#000000", bold: "#000000", italic: "#333333", code: "#1a1a1a",
		error: "#a8322b", success: "#2f6b3a", warning: "#8a6212",
	}, undefined, { style: "brutalist", headingWeight: 800, sessionNameSerif: false }),
	builtin("Liquid Glass", "light", {
		background: "#f2f2f7", surface: "#ffffff", text: "#1d1d1f", textMuted: "#6e6e73",
		accent: "#007aff", bold: "#1d1d1f", italic: "#5856d6", code: "#af52de",
		error: "#ff3b30", success: "#248a3d", warning: "#c93400",
	}, undefined, { style: "glass", headingWeight: 700, sessionNameSerif: false }),
	builtin("Liquid Glass Dark", "dark", {
		background: "#1c1c1e", surface: "#2c2c2e", text: "#f5f5f7", textMuted: "#98989d",
		accent: "#0a84ff", bold: "#f5f5f7", italic: "#7d7aff", code: "#bf5af2",
		error: "#ff453a", success: "#30d158", warning: "#ff9f0a",
	}, undefined, { style: "glass", headingWeight: 700, sessionNameSerif: false }),
];

/** The app's original dark palette, and the fallback for a missing id. */
export const DEFAULT_THEME: Theme = BUILTIN_THEMES[0]!;

/** Preset ids are reserved: imports never take them, DELETE refuses them. */
export function isBuiltinThemeId(id: string): boolean {
	return BUILTIN_THEMES.some((t) => t.id === id);
}

/** The active theme: the record's id among builtins and customs, or
 *  Default when the id is absent or its file is gone. */
export function resolveTheme(id: string | null | undefined, customs: readonly Theme[] = []): Theme {
	if (!id) return DEFAULT_THEME;
	return BUILTIN_THEMES.find((t) => t.id === id) ?? customs.find((t) => t.id === id) ?? DEFAULT_THEME;
}

/** Shift every channel by `add`, clamped to 0–255 (always #rrggbb out). */
export function shiftHex(hex: string, add: number): string {
	const n = hex.length === 4
		? hex.slice(1).split("").map((c) => parseInt(c + c, 16))
		: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
	return `#${n.map((c) => Math.min(255, Math.max(0, c + add)).toString(16).padStart(2, "0")).join("")}`;
}

/** The CSS a "auto" line color paints: the text color at 12%. */
export const AUTO_LINE = "color-mix(in oklab, var(--foreground) 12%, transparent)";

/** The hover surface sits one step off `surface`: lighter on dark,
 *  darker on light (#1c1c1c → #2a2a2a, the original hand-picked hover). */
const HOVER_STEP = 14;

/** THE adapter: 12 theme colors → the CSS variables set on <html>.
 *  `--accent` stays the shadcn HOVER surface (derived from `surface`, so
 *  hovers never turn the highlight color); the theme's accent is
 *  `--lh-accent` (ring, toggles, the selected theme card). UI lines
 *  (`--border`, `--input`) are `border`: "auto" = the text color at 12%. */
export function themeVars(c: ThemeColors, mode: ThemeMode): Record<string, string> {
	const line = c.border === "auto" ? AUTO_LINE : c.border;
	return {
		"--background": c.background,
		"--foreground": c.text,
		"--card": c.surface,
		"--card-foreground": c.text,
		"--popover": c.surface,
		"--popover-foreground": c.text,
		"--primary": c.text,
		"--primary-foreground": c.background,
		"--secondary": c.surface,
		"--secondary-foreground": c.text,
		"--muted": c.surface,
		"--muted-foreground": c.textMuted,
		"--accent": shiftHex(c.surface, mode === "dark" ? HOVER_STEP : -HOVER_STEP),
		"--accent-foreground": c.text,
		"--destructive": c.error,
		"--border": line,
		"--input": line,
		"--ring": c.accent,
		"--lh-accent": c.accent,
		"--lh-line-strong": c.text,
		"--lh-ink-strong": c.bold,
		"--lh-ink-italic": c.italic,
		"--lh-ink-code": c.code,
		"--lh-error": c.error,
		"--lh-success": c.success,
		"--lh-warning": c.warning,
	};
}

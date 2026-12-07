/**
 * BRAND PACKS (college brand wave, 2026-11-28): one folder per college under
 * brands/<id>/ — brand.json + logo.svg (+ optional hero image) — selected at
 * BUILD time with STUDY_BRAND=<id> (unset = the base "study" pack;
 * "none" = branding off, the dormant theme picker returns). The build step
 * (scripts/brand/generate.mjs) validates the pack with parseBrand and emits
 * the generated modules the app reads. Pure and browser-safe.
 *
 * A pack's palettes reuse the theme vocabulary (THEME_COLOR_KEYS): one
 * light and one dark palette; the app follows the OS color scheme and the
 * student cannot change them (appearance is locked to reading size).
 */

import type { AppearanceSettings } from "./settings.ts";
import { THEME_COLOR_KEYS, type Theme, type ThemeColors, type ThemeMode } from "./themes.ts";

/** The product name every build shows (owner ruling: colleges get a
 *  domain, never a different product name). */
export const PRODUCT_NAME = "Study";

/** STUDY_BRAND value that turns branding off (development only). */
export const BRAND_NONE = "none";
/** STUDY_BRAND default: the base pack. */
export const DEFAULT_BRAND_ID = "study";

/** The three font roles a pack assigns (any Google Fonts family). */
export interface BrandFonts {
	/** Headings and session titles. */
	heading: string;
	/** Interface chrome and teaching prose. */
	body: string;
	/** Code. */
	mono: string;
}

/** brand.json, validated. */
export interface BrandPack {
	/** Folder name; lowercase slug. */
	id: string;
	/** Full college name; null for the base "study" pack. */
	college: string | null;
	/** Host the build is served from (metadataBase), e.g. study.northfield.ac.in. */
	domain: string | null;
	/** Hero headline on the empty home. */
	greeting: string;
	/** Hero line under the greeting. */
	tagline: string;
	fonts: BrandFonts;
	/** Base corner radius in px; the sm/md/lg/xl ladder derives from it. */
	radius: number;
	palettes: Record<ThemeMode, ThemeColors>;
	/** Optional small label above the greeting (a tilted sticker in a
	 *  skinned build); null = none. */
	badge: string | null;
	/** Optional starter cards on the empty home (max BRAND_STARTERS_MAX).
	 *  Empty = the plain welcome banner. */
	starters: BrandStarter[];
}

/** Icons a starter card may use (lucide names the home renders). */
export const BRAND_STARTER_ICONS = ["graduation-cap", "dumbbell", "lightbulb", "calendar-check", "file-text", "book-open", "sparkles", "brain"] as const;
/** Fill colours a starter card may use (a skin maps them to hexes). */
export const BRAND_STARTER_COLORS = ["yellow", "pink", "sky", "lavender", "green", "orange"] as const;
export const BRAND_STARTERS_MAX = 6;

/** One home starter card: clicking it switches the home's mode and puts
 *  `prompt` in the topic box (editable, never auto-sent). */
export interface BrandStarter {
	/** Shown as "/command"; lowercase slug. */
	command: string;
	/** One line under the command. */
	description: string;
	/** Draft placed in the topic box. */
	prompt: string;
	mode: "teach" | "practice";
	icon: (typeof BRAND_STARTER_ICONS)[number];
	color: (typeof BRAND_STARTER_COLORS)[number];
}

/** The pack this build was generated for, plus where its images are
 *  served from (public/brand/, copied by the build step). */
export interface ActiveBrand extends BrandPack {
	/** Served path of the pack's logo.svg. */
	logoSrc: string;
	/** Served path of the optional hero image; null when the pack has none. */
	heroSrc: string | null;
}

/** A branded build's light/dark pick, per browser (the sidebar toggle).
 *  Absent = follow the OS scheme. Read before first paint by app/layout.tsx. */
export const BRAND_MODE_STORAGE_KEY = "study:brand-mode";

/** The stored pick, or null when unset or unreadable. */
export function parseBrandMode(value: unknown): ThemeMode | null {
	return value === "light" || value === "dark" ? value : null;
}

/** Hero image file names the build step accepts, in lookup order. */
export const BRAND_HERO_FILES = ["hero.svg", "hero.webp", "hero.jpg", "hero.png"] as const;

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,63}$/;
/** Radius bounds (px): 0 = square corners; 24 keeps the ladder sane. */
export const BRAND_RADIUS_MIN = 0;
export const BRAND_RADIUS_MAX = 24;

function nonEmpty(v: unknown, max: number): v is string {
	return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}

/** Validate brand.json: `{ ok: false, error }` names the first bad field
 *  (the validator and the build print it verbatim). Unknown keys drop. */
export function parseBrand(raw: unknown): { ok: true; brand: BrandPack } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "brand.json must be a JSON object" };
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !SLUG.test(r.id) || r.id.length > 64 || r.id === BRAND_NONE) {
		return { ok: false, error: 'id must be a lowercase slug (a-z, 0-9, "-"), not "none"' };
	}
	if (r.college !== null && !nonEmpty(r.college, 120)) return { ok: false, error: "college must be a non-empty string (max 120) or null" };
	if (r.domain !== null && (typeof r.domain !== "string" || !HOST.test(r.domain))) {
		return { ok: false, error: "domain must be a lowercase host name like study.college.ac.in, or null" };
	}
	if (!nonEmpty(r.greeting, 120)) return { ok: false, error: "greeting must be a non-empty string (max 120)" };
	if (!nonEmpty(r.tagline, 200)) return { ok: false, error: "tagline must be a non-empty string (max 200)" };
	if (!r.fonts || typeof r.fonts !== "object" || Array.isArray(r.fonts)) return { ok: false, error: "fonts must be an object" };
	const f = r.fonts as Record<string, unknown>;
	const fonts = {} as BrandFonts;
	for (const role of ["heading", "body", "mono"] as const) {
		const name = f[role];
		if (typeof name !== "string" || !FONT_NAME.test(name)) return { ok: false, error: `fonts.${role} must be a Google Fonts family name` };
		fonts[role] = name;
	}
	if (typeof r.radius !== "number" || !Number.isInteger(r.radius) || r.radius < BRAND_RADIUS_MIN || r.radius > BRAND_RADIUS_MAX) {
		return { ok: false, error: `radius must be a whole number of px from ${BRAND_RADIUS_MIN} to ${BRAND_RADIUS_MAX}` };
	}
	if (!r.palettes || typeof r.palettes !== "object" || Array.isArray(r.palettes)) return { ok: false, error: "palettes must be an object" };
	const p = r.palettes as Record<string, unknown>;
	const palettes = {} as Record<ThemeMode, ThemeColors>;
	for (const mode of ["light", "dark"] as const) {
		const pal = p[mode];
		if (!pal || typeof pal !== "object" || Array.isArray(pal)) return { ok: false, error: `palettes.${mode} must be an object` };
		const c = pal as Record<string, unknown>;
		const colors = {} as ThemeColors;
		for (const key of THEME_COLOR_KEYS) {
			const v = c[key];
			if (typeof v !== "string" || !HEX.test(v)) return { ok: false, error: `palettes.${mode}.${key} must be a #hex color` };
			colors[key] = v;
		}
		palettes[mode] = colors;
	}
	if (r.badge !== undefined && r.badge !== null && !nonEmpty(r.badge, 40)) return { ok: false, error: "badge must be a non-empty string (max 40), null, or absent" };
	const starters: BrandStarter[] = [];
	if (r.starters !== undefined) {
		if (!Array.isArray(r.starters) || r.starters.length > BRAND_STARTERS_MAX) return { ok: false, error: `starters must be an array of at most ${BRAND_STARTERS_MAX} cards` };
		for (const [i, raw] of r.starters.entries()) {
			const s = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
			const at = `starters[${i}]`;
			if (typeof s.command !== "string" || !SLUG.test(s.command) || s.command.length > 24) return { ok: false, error: `${at}.command must be a lowercase slug (max 24)` };
			if (!nonEmpty(s.description, 80)) return { ok: false, error: `${at}.description must be a non-empty string (max 80)` };
			if (!nonEmpty(s.prompt, 200)) return { ok: false, error: `${at}.prompt must be a non-empty string (max 200)` };
			if (s.mode !== "teach" && s.mode !== "practice") return { ok: false, error: `${at}.mode must be "teach" or "practice"` };
			if (!(BRAND_STARTER_ICONS as readonly unknown[]).includes(s.icon)) return { ok: false, error: `${at}.icon must be one of ${BRAND_STARTER_ICONS.join(", ")}` };
			if (!(BRAND_STARTER_COLORS as readonly unknown[]).includes(s.color)) return { ok: false, error: `${at}.color must be one of ${BRAND_STARTER_COLORS.join(", ")}` };
			starters.push({
				command: s.command,
				description: (s.description as string).trim(),
				prompt: (s.prompt as string).trim(),
				mode: s.mode,
				icon: s.icon as BrandStarter["icon"],
				color: s.color as BrandStarter["color"],
			});
		}
	}
	return {
		ok: true,
		brand: {
			id: r.id,
			college: r.college === null ? null : (r.college as string).trim(),
			domain: r.domain as string | null,
			greeting: (r.greeting as string).trim(),
			tagline: (r.tagline as string).trim(),
			fonts,
			radius: r.radius,
			palettes,
			badge: typeof r.badge === "string" ? r.badge.trim() : null,
			starters,
		},
	};
}

/** The radius ladder from the base: sm = half, md = base, lg = 1.5×,
 *  xl = 2× (the app's original 4/8/12/16 is radius 8). Rounded to px. */
export function brandRadii(radius: number): Record<"sm" | "md" | "lg" | "xl", number> {
	return { sm: Math.round(radius / 2), md: radius, lg: Math.round(radius * 1.5), xl: radius * 2 };
}

/** The pack's palette for one mode, as a Theme the existing appearance
 *  pipeline (themeVars, graph canvas, mermaid, desktop chrome) consumes. */
export function brandTheme(brand: BrandPack, mode: ThemeMode): Theme {
	return { id: `brand-${brand.id}-${mode}`, name: brand.college ?? PRODUCT_NAME, mode, colors: { ...brand.palettes[mode] }, builtin: true };
}

/** THE LOCK: a branded build keeps only the reading size from the record;
 *  every other appearance key (theme, color overrides, fonts, ligatures,
 *  serif titles, heading weight) falls back to the factory value. */
export function lockedAppearance(appearance: AppearanceSettings | undefined): AppearanceSettings | undefined {
	const size = appearance?.proseFontSize;
	return typeof size === "number" ? { proseFontSize: size } : undefined;
}

/** THE SERVER LOCK: a branded build's appearance write may carry only the
 *  reading size. Null = allowed; otherwise the error names the locked keys. */
export function brandLockError(next: AppearanceSettings): string | null {
	const locked = Object.entries(next)
		.filter(([key, value]) => key !== "proseFontSize" && value !== undefined)
		.map(([key]) => key);
	return locked.length > 0 ? `appearance is set by the brand pack; only proseFontSize can change (locked: ${locked.join(", ")})` : null;
}

/** A locked write lands on the stored section without touching the dormant
 *  theme keys (they return if the build goes STUDY_BRAND=none). */
export function mergeLockedAppearance(stored: AppearanceSettings | undefined, next: AppearanceSettings): AppearanceSettings {
	const out: AppearanceSettings = { ...stored };
	if (next.proseFontSize === undefined) delete out.proseFontSize;
	else out.proseFontSize = next.proseFontSize;
	return out;
}

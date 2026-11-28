/**
 * /dev/brands — the brand pack preview gallery (college brand wave,
 * 2026-11-28). DEVELOPMENT ONLY (404 in production builds): every pack
 * under brands/ side by side, light and dark — palette swatches, the type
 * trio, controls at the pack's radius, the logo and the hero copy — read
 * straight from the pack files, so a pack can be reviewed before building
 * with STUDY_BRAND=<id>. Fonts of packs other than the active one are
 * previewed through Google Fonts' CSS (dev only).
 */
import fs from "node:fs";
import path from "node:path";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ACTIVE_BRAND, brandRadii, parseBrand, themeVars, THEME_COLOR_KEYS, type BrandPack, type ThemeMode } from "@/src/core";

export const metadata = { title: "Brand packs" };

interface PackPreview {
	id: string;
	brand: BrandPack | null;
	error: string | null;
	logoDataUri: string | null;
}

function readPacks(): PackPreview[] {
	const root = path.join(process.cwd(), "brands");
	if (!fs.existsSync(root)) return [];
	return fs
		.readdirSync(root, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort()
		.map((id) => {
			try {
				const parsed = parseBrand(JSON.parse(fs.readFileSync(path.join(root, id, "brand.json"), "utf8")));
				const logoPath = path.join(root, id, "logo.svg");
				const logo = fs.existsSync(logoPath) ? fs.readFileSync(logoPath, "utf8") : null;
				return {
					id,
					brand: parsed.ok ? parsed.brand : null,
					error: parsed.ok ? null : parsed.error,
					logoDataUri: logo ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(logo)}` : null,
				};
			} catch (error) {
				return { id, brand: null, error: error instanceof Error ? error.message : String(error), logoDataUri: null };
			}
		});
}

function googleFontsHref(packs: PackPreview[]): string | null {
	const families = [...new Set(packs.flatMap((p) => (p.brand ? [p.brand.fonts.heading, p.brand.fonts.body, p.brand.fonts.mono] : [])))];
	if (families.length === 0) return null;
	return `https://fonts.googleapis.com/css2?${families.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}`).join("&")}&display=swap`;
}

function ModePanel({ brand, mode, logo }: { brand: BrandPack; mode: ThemeMode; logo: string | null }) {
	const c = brand.palettes[mode];
	const r = brandRadii(brand.radius);
	const style = {
		...themeVars(c, mode),
		background: c.background,
		color: c.text,
		borderRadius: `${r.lg}px`,
		fontFamily: `"${brand.fonts.body}", ui-sans-serif, system-ui, sans-serif`,
		colorScheme: mode,
	} as React.CSSProperties;
	return (
		<div style={style} className="flex flex-1 flex-col gap-4 border p-5" data-testid={`brand-panel-${brand.id}-${mode}`}>
			<div className="flex items-center gap-3">
				{logo ? (
					// A pack's static SVG, inlined as a data URI for the preview.
					// eslint-disable-next-line @next/next/no-img-element
					<img src={logo} alt="" className="size-10" />
				) : null}
				<div>
					<div style={{ fontFamily: `"${brand.fonts.heading}", serif`, fontSize: 22, color: c.text }}>{brand.greeting}</div>
					<div style={{ color: c.textMuted, fontSize: 14 }}>{brand.tagline}</div>
				</div>
			</div>
			<p style={{ fontSize: 15, lineHeight: 1.5 }}>
				Teaching prose in {brand.fonts.body}, with <strong style={{ color: c.bold }}>bold</strong>,{" "}
				<em style={{ color: c.italic }}>italic</em> and{" "}
				<code style={{ color: c.code, fontFamily: `"${brand.fonts.mono}", ui-monospace, monospace` }}>inline code</code>.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" style={{ background: c.accent, color: c.background, borderRadius: r.md, padding: "6px 14px", fontSize: 13 }}>
					Start a session
				</button>
				<button type="button" style={{ background: c.surface, color: c.text, border: `1px solid ${c.border}`, borderRadius: r.md, padding: "6px 14px", fontSize: 13 }}>
					Secondary
				</button>
				<input
					readOnly
					value="Ask anything…"
					style={{ background: c.surface, color: c.textMuted, border: `1px solid ${c.border}`, borderRadius: r.md, padding: "6px 10px", fontSize: 13 }}
				/>
			</div>
			<div className="flex flex-wrap gap-1.5">
				{THEME_COLOR_KEYS.map((key) => (
					<div key={key} title={`${key} ${c[key]}`} className="flex flex-col items-center gap-1" style={{ fontSize: 10, color: c.textMuted }}>
						<span style={{ background: c[key], border: `1px solid ${c.border}`, borderRadius: r.sm }} className="block size-7" />
						{key}
					</div>
				))}
			</div>
		</div>
	);
}

export default async function BrandGalleryPage() {
	if (process.env.NODE_ENV === "production") notFound();
	await connection();
	const packs = readPacks();
	const fontsHref = googleFontsHref(packs);
	return (
		<main className="mx-auto flex w-full max-w-6xl flex-col gap-8 overflow-y-auto px-6 py-8">
			{fontsHref ? <link rel="stylesheet" href={fontsHref} /> : null}
			<header>
				<h1 className="font-title text-2xl">Brand packs</h1>
				<p className="text-sm text-muted-foreground">
					Development preview of every pack in <code>brands/</code>. This build uses{" "}
					<strong>{ACTIVE_BRAND ? ACTIVE_BRAND.id : "none (branding off)"}</strong>. Build another with{" "}
					<code>STUDY_BRAND=&lt;id&gt; npm run dev</code>.
				</p>
			</header>
			{packs.map((pack) => (
				<section key={pack.id} className="flex flex-col gap-3" data-testid={`brand-pack-${pack.id}`}>
					<h2 className="text-lg">
						{pack.brand?.college ?? "Study (base)"} <span className="text-sm text-muted-foreground">· {pack.id}</span>
					</h2>
					{pack.brand ? (
						<>
							<p className="text-xs text-muted-foreground">
								Fonts: {pack.brand.fonts.heading} / {pack.brand.fonts.body} / {pack.brand.fonts.mono} · radius {pack.brand.radius}px
								{pack.brand.domain ? ` · ${pack.brand.domain}` : ""}
							</p>
							<div className="flex flex-col gap-4 md:flex-row">
								<ModePanel brand={pack.brand} mode="light" logo={pack.logoDataUri} />
								<ModePanel brand={pack.brand} mode="dark" logo={pack.logoDataUri} />
							</div>
						</>
					) : (
						<p className="text-sm text-error">brands/{pack.id}/brand.json: {pack.error}</p>
					)}
				</section>
			))}
		</main>
	);
}

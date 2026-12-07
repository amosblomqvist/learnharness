/**
 * BRAND PACKS (college brand wave, 2026-11-28): brand.json validation, the
 * appearance lock, build-time generation, the scaffold/validator tools,
 * the welcome banner, the branded first-paint boot and the desktop userData
 * migration. The suite runs unbranded (scripts/run-tests.mjs generates
 * STUDY_BRAND=none), so every branded path here passes a pack explicitly.
 */
import React from "react";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const {
	parseBrand,
	brandRadii,
	brandTheme,
	lockedAppearance,
	brandLockError,
	mergeLockedAppearance,
	PRODUCT_NAME,
	THEME_COLOR_KEYS,
} = await import("../src/core/index.ts");
const generate = await import("../scripts/brand/generate.mjs");
const { validatePack, listPacks } = await import("../scripts/brand/validate.mjs");
const { scaffoldPack } = await import("../scripts/brand/scaffold.mjs");
const { BrandHero } = await import("../components/brand-hero.tsx");
const { KnowledgeSummary } = await import("../components/minimal-home.tsx");
const { readThemeBoot } = await import("../src/server/index.ts");
const require = createRequire(import.meta.url);
const { migrateUserData, MARKER } = require("../electron/data-migration.cjs");

type ActiveBrand = import("../src/core/index.ts").ActiveBrand;
const ROOT = path.resolve(import.meta.dirname, "..");
const readPack = (id: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "brands", id, "brand.json"), "utf8"));
const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function activeBrand(id: string): ActiveBrand {
	const parsed = parseBrand(readPack(id));
	assert.ok(parsed.ok);
	return { ...parsed.brand, logoSrc: "/brand/logo.svg", heroSrc: null };
}

describe("parseBrand", () => {
	it("accepts every shipped pack", () => {
		for (const id of ["study", "northfield", "iim-mumbai"]) {
			const parsed = parseBrand(readPack(id));
			assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
			assert.equal(parsed.brand.id, id);
		}
	});

	const cases: Array<[string, (b: Record<string, any>) => void, RegExp]> = [
		["non-object", () => {}, /JSON object/],
		["bad id", (b) => { b.id = "North Field"; }, /^id /],
		["reserved id", (b) => { b.id = "none"; }, /^id /],
		["empty college", (b) => { b.college = " "; }, /^college /],
		["bad domain", (b) => { b.domain = "https://study.x.ac.in"; }, /^domain /],
		["missing greeting", (b) => { delete b.greeting; }, /^greeting /],
		["missing tagline", (b) => { b.tagline = ""; }, /^tagline /],
		["bad font", (b) => { b.fonts.body = "Inter; color:red"; }, /^fonts\.body /],
		["fractional radius", (b) => { b.radius = 6.5; }, /^radius /],
		["radius too big", (b) => { b.radius = 40; }, /^radius /],
		["missing dark palette", (b) => { delete b.palettes.dark; }, /^palettes\.dark /],
		["bad hex", (b) => { b.palettes.light.accent = "navy"; }, /^palettes\.light\.accent /],
	];
	for (const [name, mutate, error] of cases) {
		it(`rejects ${name}, naming the field`, () => {
			const raw = name === "non-object" ? [] : readPack("northfield");
			mutate(raw);
			const parsed = parseBrand(raw);
			assert.equal(parsed.ok, false);
			assert.match((parsed as { error: string }).error, error);
		});
	}

	it("drops unknown keys", () => {
		const parsed = parseBrand({ ...readPack("study"), extra: true });
		assert.ok(parsed.ok);
		assert.equal("extra" in parsed.brand, false);
	});
});

describe("brand helpers", () => {
	it("derives the original 4/8/12/16 ladder from radius 8", () => {
		assert.deepEqual(brandRadii(8), { sm: 4, md: 8, lg: 12, xl: 16 });
		assert.deepEqual(brandRadii(0), { sm: 0, md: 0, lg: 0, xl: 0 });
	});

	it("presents a palette as a theme for the existing pipeline", () => {
		const brand = activeBrand("northfield");
		const dark = brandTheme(brand, "dark");
		assert.equal(dark.mode, "dark");
		assert.deepEqual(dark.colors, brand.palettes.dark);
		assert.equal(dark.name, "Northfield Institute of Technology");
		assert.equal(brandTheme(activeBrand("study"), "light").name, PRODUCT_NAME);
	});

	it("locks appearance to the reading size", () => {
		assert.deepEqual(lockedAppearance({ theme: "gruvbox-dark", proseFontSize: 18, codeLigatures: true }), { proseFontSize: 18 });
		assert.equal(lockedAppearance({ theme: "gruvbox-dark" }), undefined);
		assert.equal(lockedAppearance(undefined), undefined);
	});

	it("rejects locked keys on write and merges the size without touching dormant keys", () => {
		assert.equal(brandLockError({ proseFontSize: 18 }), null);
		assert.equal(brandLockError({ proseFontSize: undefined }), null);
		assert.match(brandLockError({ proseFontSize: 18, theme: "ivory", fontFamily: "Inter" }) ?? "", /locked: theme, fontFamily/);
		const stored = { theme: "ivory", proseFontSize: 14 };
		assert.deepEqual(mergeLockedAppearance(stored, { proseFontSize: 20 }), { theme: "ivory", proseFontSize: 20 });
		assert.deepEqual(mergeLockedAppearance(stored, {}), { theme: "ivory" });
		assert.deepEqual(stored, { theme: "ivory", proseFontSize: 14 }, "the stored record is not mutated");
	});
});

describe("brand generation", () => {
	it("selects the explicit id, then STUDY_BRAND, then the base pack", () => {
		assert.equal(generate.selectedBrandId(["northfield"], { STUDY_BRAND: "x" } as unknown as NodeJS.ProcessEnv), "northfield");
		assert.equal(generate.selectedBrandId([], { STUDY_BRAND: " none " } as unknown as NodeJS.ProcessEnv), "none");
		assert.equal(generate.selectedBrandId([], {} as NodeJS.ProcessEnv), "study");
	});

	it("emits every output for a pack", () => {
		const out = generate.buildBrandOutputs("northfield");
		const text = (key: string) => String(out.get(key));
		assert.match(text(generate.GENERATED.core), /"id": "northfield"/);
		assert.match(text(generate.GENERATED.core), /"logoSrc": "\/brand\/logo\.svg"/);
		assert.match(text(generate.GENERATED.fonts), /import \{ Libre_Baskerville, Inter, IBM_Plex_Mono \} from "next\/font\/google"/);
		// next/font's compiler rejects quoted keys ("Unexpected object key type").
		assert.match(text(generate.GENERATED.fonts), /= Libre_Baskerville\(\{ subsets: \["latin"\], variable: "--font-brand-0", display: "swap"/);
		assert.doesNotMatch(text(generate.GENERATED.fonts), /\(\{\s*"/);
		const css = text(generate.GENERATED.css);
		assert.match(css, /:root\.light \{[^}]*--background: #f5f6f9;/);
		assert.match(css, /:root\.dark \{[^}]*--background: #0f1626;/);
		assert.match(css, /--lh-radius-md: 6px;/);
		assert.match(css, /--font-title: var\(--font-brand-0\)/);
		assert.match(text(generate.GENERATED.favicon), /<svg/);
		assert.match(text(generate.GENERATED.electron), /"productName": "Study"/);
		for (const icon of ["icon.png", "icon-1024.png", "icon.ico"]) {
			const buf = out.get(`${generate.GENERATED.iconDir}/${icon}`);
			assert.ok(Buffer.isBuffer(buf) && buf.length > 1000, icon);
		}
	});

	it("shares one font loader when a family fills two roles", () => {
		const brand = { ...activeBrand("study"), fonts: { heading: "Inter", body: "Inter", mono: "JetBrains Mono" } };
		const loaders = generate.fontLoaders(brand);
		assert.deepEqual(loaders.map((l: { family: string }) => l.family), ["Inter", "JetBrains Mono"]);
		const plexOnly = generate.fontLoaders({ ...brand, fonts: { heading: "IBM Plex Mono", body: "IBM Plex Mono", mono: "IBM Plex Mono" } });
		assert.deepEqual((plexOnly[0]!.options as { weight?: string[] }).weight, ["400", "500", "600", "700"], "non-variable fonts get explicit weights");
	});

	it("turns branding off with STUDY_BRAND=none", () => {
		const out = generate.buildBrandOutputs("none");
		assert.match(String(out.get(generate.GENERATED.core)), /ACTIVE_BRAND: ActiveBrand \| null = null/);
		assert.equal(out.get(generate.GENERATED.favicon), null);
		assert.equal(out.get(generate.GENERATED.iconDir), null);
		assert.doesNotMatch(String(out.get(generate.GENERATED.css)), /--background/);
	});

	it("appends a pack's skin.css after the palettes, and only for that pack", () => {
		const iim = String(generate.buildBrandOutputs("iim-mumbai").get(generate.GENERATED.css));
		const skinAt = iim.indexOf("brands/iim-mumbai/skin.css");
		assert.ok(skinAt > iim.indexOf(":root.dark {"), "skin comes after the dark palette");
		assert.match(iim.slice(skinAt), /\[data-slot="button"\]/);
		assert.doesNotMatch(String(generate.buildBrandOutputs("northfield").get(generate.GENERATED.css)), /skin\.css|--sk-/);
	});

	it("rejects an unsafe skin", () => {
		assert.equal(generate.skinProblem(".a { color: red; }"), null);
		assert.equal(generate.skinProblem(`.a { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"); }`), null);
		const problem = (css: string) => generate.skinProblem(css) ?? "";
		assert.match(problem('@import "x.css";'), /@import/);
		assert.match(problem(".a { background: url(https://example.com/a.png); }"), /remote url/);
		assert.match(problem(".a { background: url('//cdn.example/a.png'); }"), /remote url/);
		assert.match(problem(".a { width: expression(alert(1)); }"), /script-like/);
		const root = tmp("brand-skin-");
		try {
			fs.mkdirSync(path.join(root, "brands", "alpha"), { recursive: true });
			fs.writeFileSync(path.join(root, "brands", "alpha", "brand.json"), JSON.stringify({ ...readPack("study"), id: "alpha" }));
			fs.copyFileSync(path.join(ROOT, "brands", "study", "logo.svg"), path.join(root, "brands", "alpha", "logo.svg"));
			fs.writeFileSync(path.join(root, "brands", "alpha", "skin.css"), '@import "evil.css";');
			assert.throws(() => generate.loadBrand("alpha", root), /brands\/alpha\/skin\.css: @import/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("fails clearly for a missing pack, a folder mismatch and an unknown font", () => {
		assert.throws(() => generate.buildBrandOutputs("nope"), /no folder brands\/nope/);
		const root = tmp("brand-root-");
		try {
			fs.mkdirSync(path.join(root, "brands", "alpha"), { recursive: true });
			fs.writeFileSync(path.join(root, "brands", "alpha", "brand.json"), JSON.stringify({ ...readPack("study"), id: "beta" }));
			fs.copyFileSync(path.join(ROOT, "brands", "study", "logo.svg"), path.join(root, "brands", "alpha", "logo.svg"));
			assert.throws(() => generate.loadBrand("alpha", root), /must match its folder name/);
			fs.writeFileSync(path.join(root, "brands", "alpha", "brand.json"), JSON.stringify({ ...readPack("study"), id: "alpha", fonts: { heading: "Not A Real Font", body: "Inter", mono: "Inter" } }));
			assert.throws(() => generate.loadBrand("alpha", root), /fonts\.heading "Not A Real Font"/);
			fs.writeFileSync(path.join(root, "brands", "alpha", "brand.json"), JSON.stringify({ ...readPack("study"), id: "alpha" }));
			fs.writeFileSync(path.join(root, "brands", "alpha", "logo.svg"), '<svg onload="alert(1)"></svg>');
			assert.throws(() => generate.loadBrand("alpha", root), /scripts or event handlers/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("brand tools", () => {
	it("validates every shipped pack", () => {
		assert.deepEqual(listPacks(), ["iim-mumbai", "northfield", "study"]);
		for (const id of listPacks()) assert.deepEqual(validatePack(id), [], id);
	});

	it("scaffolds a new college from the base pack", () => {
		const root = tmp("brand-scaffold-");
		try {
			fs.cpSync(path.join(ROOT, "brands", "study"), path.join(root, "brands", "study"), { recursive: true });
			scaffoldPack("riverside", "Riverside College", root);
			const made = JSON.parse(fs.readFileSync(path.join(root, "brands", "riverside", "brand.json"), "utf8"));
			assert.equal(made.id, "riverside");
			assert.equal(made.college, "Riverside College");
			assert.equal(made.domain, null);
			assert.equal(made.greeting, "Welcome to Study, Riverside College");
			assert.ok(fs.existsSync(path.join(root, "brands", "riverside", "logo.svg")));
			assert.throws(() => scaffoldPack("riverside", "Again", root), /already exists/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("branded home", () => {
	it("renders the welcome banner from the pack", () => {
		const html = renderToStaticMarkup(<BrandHero brand={{ ...activeBrand("northfield"), heroSrc: "/brand/hero.jpg" }} />);
		assert.match(html, /Welcome to Study, Northfield/);
		assert.match(html, /Learn by doing\./);
		assert.match(html, /src="\/brand\/logo\.svg"/);
		assert.match(html, /alt="Northfield Institute of Technology"/);
		assert.match(html, /src="\/brand\/hero\.jpg"/);
		assert.match(html, /Start a session to begin learning\./);
	});

	it("parses the optional badge and starter cards, and defaults them", () => {
		const base = readPack("study");
		const plain = parseBrand(base);
		assert.ok(plain.ok);
		assert.equal(plain.brand.badge, null);
		assert.deepEqual(plain.brand.starters, []);
		const card = { command: "teach-me", description: "Teach me", prompt: "Teach me a topic:", mode: "teach", icon: "lightbulb", color: "yellow" };
		const rich = parseBrand({ ...base, badge: " Hi ", starters: [card] });
		assert.ok(rich.ok);
		assert.equal(rich.brand.badge, "Hi");
		assert.deepEqual(rich.brand.starters, [card]);
		const bad = (patch: object, re: RegExp) => {
			const r = parseBrand({ ...base, starters: [{ ...card, ...patch }] });
			assert.ok(!r.ok && re.test(r.error), JSON.stringify(patch));
		};
		bad({ command: "Teach Me" }, /starters\[0\]\.command/);
		bad({ mode: "quiz" }, /starters\[0\]\.mode/);
		bad({ icon: "rocket" }, /starters\[0\]\.icon/);
		bad({ color: "red" }, /starters\[0\]\.color/);
		const tooMany = parseBrand({ ...base, starters: Array.from({ length: 7 }, (_, i) => ({ ...card, command: `c${i}` })) });
		assert.ok(!tooMany.ok && /at most 6/.test(tooMany.error));
	});

	it("renders the workshop layout when the pack has starters", () => {
		const html = renderToStaticMarkup(<BrandHero brand={{ ...activeBrand("iim-mumbai"), heroSrc: "/brand/hero.svg" }} />);
		assert.match(html, /data-layout="workshop"/);
		assert.match(html, /data-testid="brand-hero-art"[^>]*src="\/brand\/hero\.svg"/);
		assert.match(html, /data-testid="brand-badge"[^>]*>Your study workshop</);
		assert.match(html, /What are we learning next\?/);
		assert.equal(html.match(/data-testid="brand-starter"/g)?.length, 5);
		assert.match(html, /data-command="teach-me"[^>]*data-color="yellow"[^>]*class="[^"]*sm:col-span-2/);
		assert.doesNotMatch(html, /Start a session to begin learning\./);
	});

	it("rejects a hero.svg with scripts", () => {
		const root = tmp("brand-hero-");
		try {
			fs.mkdirSync(path.join(root, "brands", "alpha"), { recursive: true });
			fs.writeFileSync(path.join(root, "brands", "alpha", "brand.json"), JSON.stringify({ ...readPack("study"), id: "alpha" }));
			fs.copyFileSync(path.join(ROOT, "brands", "study", "logo.svg"), path.join(root, "brands", "alpha", "logo.svg"));
			fs.writeFileSync(path.join(root, "brands", "alpha", "hero.svg"), "<svg><script>x()</script></svg>");
			assert.throws(() => generate.loadBrand("alpha", root), /hero\.svg must not contain scripts/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("shows the banner instead of the hint while the graph is empty", () => {
		const counts = { propositions: 0, chains: 0, teachSessions: 2, practiceSessions: 0, importedNotes: 0 };
		const branded = renderToStaticMarkup(<KnowledgeSummary {...counts} brand={activeBrand("study")} />);
		assert.match(branded, /data-testid="brand-hero"/);
		assert.match(branded, /Welcome to Study/);
		const withGraph = renderToStaticMarkup(<KnowledgeSummary {...counts} propositions={3} brand={activeBrand("study")} />);
		assert.doesNotMatch(withGraph, /brand-hero/);
		const unbranded = renderToStaticMarkup(<KnowledgeSummary {...counts} teachSessions={0} brand={null} />);
		assert.doesNotMatch(unbranded, /brand-hero/);
		assert.match(unbranded, /Start a session to begin learning\./);
	});
});

describe("branded first paint", () => {
	it("renders no inline palette and keeps only the reading size", () => {
		const boot = readThemeBoot(activeBrand("northfield"));
		assert.equal(boot.branded, true);
		assert.deepEqual(boot.vars, {});
		assert.equal(boot.theme.id, "brand-northfield-light");
		assert.ok(boot.appearance === undefined || Object.keys(boot.appearance).every((k) => k === "proseFontSize"));
		assert.equal(readThemeBoot(null).branded, false);
	});

	it("covers every theme color key in both palettes", () => {
		const brand = activeBrand("study");
		for (const mode of ["light", "dark"] as const) {
			assert.deepEqual(Object.keys(brand.palettes[mode]).sort(), [...THEME_COLOR_KEYS].sort());
		}
	});
});

describe("desktop userData migration", () => {
	it("copies the LearnHarness folder once, skipping locks and caches", () => {
		const base = tmp("brand-migrate-");
		try {
			const from = path.join(base, "LearnHarness");
			const to = path.join(base, "Study");
			fs.mkdirSync(path.join(from, "data", "chats"), { recursive: true });
			fs.writeFileSync(path.join(from, "data", "chats", "c1.json"), "{}");
			fs.writeFileSync(path.join(from, "auth.json"), "{}");
			fs.mkdirSync(path.join(from, "Cache"));
			fs.writeFileSync(path.join(from, "SingletonLock"), "");
			assert.equal(migrateUserData(from, to), "migrated");
			assert.ok(fs.existsSync(path.join(to, "data", "chats", "c1.json")));
			assert.ok(fs.existsSync(path.join(to, "auth.json")));
			assert.ok(fs.existsSync(path.join(to, MARKER)));
			assert.equal(fs.existsSync(path.join(to, "Cache")), false);
			assert.equal(fs.existsSync(path.join(to, "SingletonLock")), false);
			assert.ok(fs.existsSync(path.join(from, "auth.json")), "the old folder is untouched");
			assert.equal(migrateUserData(from, to), "skipped-existing", "never runs twice");
			assert.equal(migrateUserData(path.join(base, "missing"), path.join(base, "Fresh")), "skipped-missing");
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});
});

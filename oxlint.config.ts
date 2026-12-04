import { defineConfig, type OxlintOverride } from "oxlint";

/**
 * Oxlint has one job here: ENFORCE THE IMPORT LAW (the shell/core
 * architecture, docs/architecture.md), plus the Next.js recommended rules.
 * Everything else stays out of the way — this is not a style linter
 * (formatting is oxfmt's job).
 *
 *   components/**  →  "@/src/core"  (the pure core barrel) — ONLY
 *   app/**         →  "@/src/core" + "@/src/server" (the server barrel) — ONLY
 *   src/core/**    →  never imports src/agent, src/server, src/store (pure
 *                    core: adapters implement core/ports.ts, never the reverse)
 *   src/agent/**   →  never imports src/server, src/store (dependencies —
 *                    the storage ports, the composition — arrive via
 *                    factories/closures from the chat-handler)
 *
 * tests/ and scripts/ are internal — unrestricted.
 *
 * Oxlint has no import/no-restricted-paths, so the zones use
 * no-restricted-imports. It matches the import TEXT, not the resolved file,
 * so every zone lists both spellings that reach src/: the `@/src/...` alias
 * and relative `../` paths at every depth. Only static imports and
 * re-exports are checked (`typeof import("...")` types are not), as before.
 */

/** `../`, `../../`, … deep enough for the deepest file in the repo. */
const UP = Array.from({ length: 10 }, (_, i) => "../".repeat(i + 1));
/** Every specifier prefix that names the repo's src/ directory. */
const SRC = ["@/src", ...UP.map((up) => `${up}src`)];

/** Gitignore-style group: anything under src/ except the listed barrels. */
const srcExcept = (barrels: string[]) =>
	SRC.flatMap((src) => [`${src}/**`, ...barrels.flatMap((b) => [`!${src}/${b}`, `!${src}/${b}/index.ts`])]);

/** Regex for an import of one of `dirs` inside src/, by alias or relative path. */
const srcDirs = (dirs: string[]) => `^(@/src/|(\\.\\./)+(src/)?)(${dirs.join("|")})(/|$)`;

const zone = (files: string, pattern: { group: string[] } | { regex: string }, message: string): OxlintOverride => ({
	files: [files],
	rules: {
		"no-restricted-imports": ["error", { patterns: [{ ...pattern, message: `${message} (architecture: docs/architecture.md).` }] }],
	},
});

export default defineConfig({
	plugins: ["nextjs"],
	// Only the rules below: no default correctness set.
	categories: { correctness: "off" },
	// electron/** — the desktop shell: plain Node, no framework, outside the
	// import law (same rationale as scripts/).
	ignorePatterns: [".next/**", "node_modules/**", "data/**", "next-env.d.ts", "scripts/**", "electron/**", "dist/**"],
	rules: {
		// The Next.js recommended set, at the same severities as
		// @next/eslint-plugin-next's `recommended` config. Oxlint has no
		// port of no-location-assign-relative-destination.
		"nextjs/google-font-display": "warn",
		"nextjs/google-font-preconnect": "warn",
		"nextjs/next-script-for-ga": "warn",
		"nextjs/no-async-client-component": "warn",
		"nextjs/no-before-interactive-script-outside-document": "warn",
		"nextjs/no-css-tags": "warn",
		"nextjs/no-head-element": "warn",
		// Pages-router rule; this app has no pages/ directory (ESLint's version
		// was a no-op without one, oxlint's flags <a> in tests).
		"nextjs/no-html-link-for-pages": "off",
		"nextjs/no-img-element": "warn",
		"nextjs/no-page-custom-font": "warn",
		"nextjs/no-styled-jsx-in-document": "warn",
		"nextjs/no-sync-scripts": "warn",
		"nextjs/no-title-in-document-head": "warn",
		"nextjs/no-typos": "warn",
		"nextjs/no-unwanted-polyfillio": "warn",
		"nextjs/inline-script-id": "error",
		"nextjs/no-assign-module-variable": "error",
		"nextjs/no-document-import-in-page": "error",
		"nextjs/no-duplicate-head": "error",
		"nextjs/no-head-import-in-document": "error",
		"nextjs/no-script-component-in-head": "error",
	},
	overrides: [
		zone("components/**", { group: srcExcept(["core"]) }, 'Browser shell imports ONLY the pure core barrel: `from "@/src/core"`'),
		zone(
			"app/**",
			{ group: srcExcept(["core", "server"]) },
			"app/ (transport + server components) imports ONLY the barrels: `@/src/core` and `@/src/server`",
		),
		zone(
			"src/core/**",
			{ regex: srcDirs(["agent", "server", "store"]) },
			"Pure core never imports IO layers (agent/server/store): adapters implement core/ports.ts, and the composition root (src/server/stores.ts) passes them in",
		),
		zone(
			"src/agent/**",
			{ regex: srcDirs(["server", "store"]) },
			"The agent layer receives its dependencies (storage ports via factories/closures) — it never imports the server layer or store adapters",
		),
	],
});

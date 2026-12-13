import { defineConfig, globalIgnores } from "eslint/config";
import js from "@eslint/js";
import globals from "globals";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";
import reactHooks from "eslint-plugin-react-hooks";
import lhPlugin from "./eslint-rules/index.mjs";

/**
 * ESLint enforces written project rules, not taste. Formatting and general
 * style stay out of the way. The rules:
 *
 *   1. THE IMPORT LAW (the shell/core architecture, docs/architecture.md),
 *      below.
 *   2. React hooks: rules-of-hooks + exhaustive-deps (components/, app/ —
 *      the only React code). The React Compiler rules stay off.
 *   3. lh/pill-class: fully rounded text elements use `.lh-pill`
 *      (docs/pill-buttons.md). Local plugin in eslint-rules/.
 *   4. lh/theme-tokens: no Tailwind palette or literal colors in class lists
 *      and JSX style objects; theme tokens only (docs/themes.md).
 *      lh/surface-roles: no backdrop filters or translucent card/popover/
 *      background/black fills; the surface roles own them (docs/themes.md).
 *   5. scripts/: Node scripts get `js.configs.recommended` only (outside the
 *      import law and UI rules).
 *
 * Existing violations of 2-5 are frozen in eslint-suppressions.json (ESLint
 * bulk suppressions): new ones fail. After fixing some, shrink the baseline
 * with `npm run lint:prune-suppressions`.
 *
 * The import law:
 *
 *   components/**  →  "@/src/core"  (the pure core barrel) — ONLY
 *   app/**         →  "@/src/core" + "@/src/server" (the server barrel) — ONLY
 *   src/core/**    →  never imports src/agent, src/server, src/store (pure
 *                    core: adapters implement core/ports.ts, never the reverse)
 *   src/agent/**   →  never imports src/server, src/store (dependencies —
 *                    the storage ports, the composition — arrive via
 *                    factories/closures from the chat-handler)
 *
 * tests/ is internal — unrestricted.
 */

export default defineConfig([
	// electron/** — the desktop shell: plain Node, no framework, outside the
	// import law (same rationale as scripts/).
	globalIgnores([".next/**", "**/.next/**", ".claude/worktrees/**", "node_modules/**", "data/**", "next-env.d.ts", "dist/**"]),
	{
		linterOptions: { reportUnusedDisableDirectives: "error" },
	},
	{
		files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"],
		ignores: ["scripts/**", "electron/**"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "@next/next": nextPlugin, import: importPlugin },
		settings: {
			"import/resolver": { typescript: { alwaysTryTypes: true } },
		},
		rules: {
			...nextPlugin.configs.recommended.rules,
			"import/no-restricted-paths": [
				"error",
				{
					zones: [
						{
							target: "./components",
							from: "./src",
							// NOTE: the plugin resolves `except` relative to the zone's `from` path.
							except: ["./core/index.ts"],
							message:
								"Browser shell imports ONLY the pure core barrel: `from \"@/src/core\"` (architecture: docs/architecture.md).",
						},
						{
							target: "./app",
							from: "./src",
							except: ["./core/index.ts", "./server/index.ts"],
							message:
								"app/ (transport + server components) imports ONLY the barrels: `@/src/core` and `@/src/server` (architecture: docs/architecture.md).",
						},
						{
							target: "./src/core",
							from: ["./src/agent", "./src/server", "./src/store"],
							message:
								"Pure core never imports IO layers (agent/server/store): adapters implement core/ports.ts, and the composition root (src/server/stores.ts) passes them in (architecture: docs/architecture.md).",
						},
						{
							target: "./src/agent",
							from: ["./src/server", "./src/store"],
							message:
								"The agent layer receives its dependencies (storage ports via factories/closures) — it never imports the server layer or store adapters (architecture: docs/architecture.md).",
						},
					],
				},
			],
		},
	},
	{
		// Type-position import() is not an ImportDeclaration, so no-restricted-paths
		// misses it: the same barrels are enforced on TSImportType here.
		files: ["components/**/*.{js,jsx,ts,tsx}"],
		rules: {
			"no-restricted-syntax": [
				"error",
				{
					selector: "TSImportType[source.value=/^(@\\x2fsrc\\x2f(?!core$)|(\\.\\.?\\x2f)+src\\x2f)/]",
					message:
						"Browser shell imports ONLY the pure core barrel: `import(\"@/src/core\")` (architecture: docs/architecture.md).",
				},
			],
		},
	},
	{
		files: ["app/**/*.{js,jsx,ts,tsx}"],
		rules: {
			"no-restricted-syntax": [
				"error",
				{
					selector: "TSImportType[source.value=/^(@\\x2fsrc\\x2f(?!core$|server$)|(\\.\\.?\\x2f)+src\\x2f)/]",
					message:
						"app/ imports ONLY the barrels `@/src/core` and `@/src/server`, also in import() types (architecture: docs/architecture.md).",
				},
			],
		},
	},
	{
		files: ["components/**/*.{js,jsx,ts,tsx}", "app/**/*.{js,jsx,ts,tsx}"],
		plugins: { "react-hooks": reactHooks },
		rules: {
			"react-hooks/rules-of-hooks": "error",
			"react-hooks/exhaustive-deps": "error",
		},
	},
	{
		files: ["{components,app,src,lib,plugins,examples}/**/*.{js,jsx,mjs,ts,tsx}"],
		plugins: { lh: lhPlugin },
		rules: {
			"lh/pill-class": "error",
			"lh/theme-tokens": "error",
			"lh/surface-roles": "error",
		},
	},
	{
		files: ["scripts/**/*.{js,mjs}"],
		languageOptions: {
			ecmaVersion: "latest",
			sourceType: "module",
			globals: globals.node,
		},
		...js.configs.recommended,
	},
	{
		files: ["scripts/smoke-*.mjs"],
		languageOptions: { globals: globals.browser },
	},
	{
		files: ["electron/**/*.{js,cjs,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { lh: lhPlugin },
		rules: {
			"lh/electron-browser-window": "error",
			"lh/electron-open-external": [
				"error",
				{
					allow: [{ file: "electron/main.cjs", functions: ["openExternalLink", "openExternalFromMain"] }],
					mainOnly: ["openExternalFromMain"],
				},
			],
			"no-restricted-syntax": [
				"error",
				{
					selector: "Property[key.name='nodeIntegration'][value.value=true], Property[key.value='nodeIntegration'][value.value=true]",
					message: "Electron security: nodeIntegration must not be true (docs/electron-security.md).",
				},
				{
					selector: "Property[key.name='contextIsolation'][value.value=false], Property[key.value='contextIsolation'][value.value=false]",
					message: "Electron security: contextIsolation must not be false (docs/electron-security.md).",
				},
				{
					selector: "Property[key.name='webSecurity'][value.value=false], Property[key.value='webSecurity'][value.value=false]",
					message: "Electron security: webSecurity must not be false (docs/electron-security.md).",
				},
				{
					selector: "Property[key.name='sandbox'][value.value=false], Property[key.value='sandbox'][value.value=false]",
					message: "Electron security: sandbox must not be false (docs/electron-security.md).",
				},
			],
		},
	},
]);

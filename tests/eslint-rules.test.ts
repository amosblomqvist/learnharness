/**
 * Local ESLint rules (eslint-rules/): lh/pill-class (docs/pill-buttons.md),
 * lh/theme-tokens and lh/surface-roles (docs/themes.md). Valid cases include the deliberate
 * non-matches: icon circles, dots, sliders, theme tokens, var(--…).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import tsParser from "@typescript-eslint/parser";
import { ESLint, RuleTester } from "eslint";

import electronBrowserWindow from "../eslint-rules/electron-browser-window.mjs";
import electronOpenExternal from "../eslint-rules/electron-open-external.mjs";
import pillClass from "../eslint-rules/pill-class.mjs";
import surfaceRoles from "../eslint-rules/surface-roles.mjs";
import themeTokens from "../eslint-rules/theme-tokens.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
	languageOptions: {
		parser: tsParser,
		parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
	},
});

tester.run("lh/pill-class", pillClass, {
	valid: [
		// The mandated form.
		`<button className="lh-pill flex items-center gap-1.5 border text-xs" data-icon="start" />`,
		`<span className={cn("lh-pill [--pill:1.5rem] [--bw:0px]", active && "bg-muted")} />`,
		// Icon-only circles, dots, spinners, sliders, toggles: out of scope.
		`<span className="size-1.5 rounded-full bg-current" />`,
		`<div className="flex size-10 items-center justify-center rounded-full bg-muted/30" />`,
		`<button className="shrink-0 rounded-full p-0.5 text-muted-foreground" />`,
		`<span className="inline-block size-4 animate-spin rounded-full border border-current" />`,
		`<div className="relative h-1 w-full rounded-full bg-border/80" />`,
		`<div className="relative h-4.5 w-8 shrink-0 rounded-full border" />`,
		// Square-sized round button with padding is still a circle.
		`<button className="size-8 rounded-full px-1" />`,
		`<button className="aspect-square rounded-full px-2" />`,
		// Segmented-control track: uniform p-*, the items carry the text.
		`<div className="flex h-7 items-center gap-0.5 rounded-full border p-0.5" />`,
		// Padding without full rounding.
		`<button className="rounded-md px-3 py-1" />`,
		`<button className="rounded-full px-0" />`,
		// Variants that target another element or a pseudo-element.
		`<input className="[&::-webkit-slider-thumb]:rounded-full px-2" />`,
		`<div className="*:rounded-full px-3" />`,
		`<div className="[&>span]:rounded-full px-3" />`,
		// Interpolated fragments never form a whole utility.
		"<span className={`rounded-${shape} px-2`} />",
		// Not a class context.
		`const label = "rounded-full px-2";`,
		// A wrapping pill uses min-height (docs/pill-buttons.md, the --py row).
		`<button className="lh-pill min-h-8 flex-wrap border" />`,
		// Trailing round button: concentric end padding with calc() (the doc's remove-button rule).
		`<span className="lh-pill pr-[calc((var(--pill)-1rem)/2-var(--bw))]" />`,
		`<span className={cn("lh-pill", onRemove && "pr-[calc((var(--pill)-1rem)/2-var(--bw))]")} />`,
		`<span className="lh-pill pe-[calc((var(--pill)-1rem)/2-var(--bw))]" />`,
		`<span className="lh-pill pr-[calc((var(--pill)_-_1rem)_/_2_-_var(--bw))]" />`,
		// Equal padding needs text: icon-only, empty and container pills stay valid (docs/pill-buttons.md).
		`<div className="flex h-7 items-center gap-0.5 rounded-full border p-0.5"><button>All</button></div>`,
		`<button className="rounded-full p-2"><Icon /></button>`,
		`<span className="rounded-full p-2" />`,
		`<button className="rounded-full p-0">Save</button>`,
	],
	invalid: [
		{ code: `<button className="rounded-full px-3 py-1 text-xs" />`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className={cn("rounded-full border", "pl-2 pr-3")} />`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className={cn("border", active ? "rounded-full ps-2" : "")} />`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className={clsx({ "rounded-full px-2": on })} />`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className="sm:rounded-full hover:px-2" />`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className="rounded-[9999px] px-4" />`, errors: [{ messageId: "useLhPill" }] },
		{ code: "<span className={`rounded-full px-2 ${tone}`} />", errors: [{ messageId: "useLhPill" }] },
		{ code: `const badge = cva("rounded-full px-2 text-xs");`, errors: [{ messageId: "useLhPill" }] },
		{ code: "badge.className = `rounded-full px-2 py-0.5 ${tone}`;", errors: [{ messageId: "useLhPill" }] },
		{ code: `el.classList.add("rounded-full", "px-2");`, errors: [{ messageId: "useLhPill" }] },
		// lh-pill owns height, padding and radius.
		{ code: `<button className="lh-pill h-7 border" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className={cn("lh-pill", "px-3")} />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill rounded-md" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill p-2" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill pl-3" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill pr-2" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill pt-1" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<button className="lh-pill pb-2" />`, errors: [{ messageId: "pillOverride" }] },
		// Only the documented trailing-button formula may use calc() padding.
		{ code: `<span className="lh-pill pr-[calc(2px)]" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<span className="lh-pill pe-[calc(0px)]" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<span className="lh-pill pr-[max(4rem,calc(1px))]" />`, errors: [{ messageId: "pillOverride" }] },
		{ code: `<span className="lh-pill hover:pr-[calc(30px)]" />`, errors: [{ messageId: "pillOverride" }] },
		{
			code: `<span className="lh-pill hover:pr-[calc((var(--pill)-1rem)/2-var(--bw))]" />`,
			errors: [{ messageId: "pillOverride" }],
		},
		// A callback inside a className is checked on its own, once.
		{ code: `<div className={items.map((i) => cn("rounded-full px-2", i))} />`, errors: [{ messageId: "useLhPill" }] },
		// Equal padding on an element that holds text.
		{ code: `<button className="rounded-full p-2">Save</button>`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<button className="rounded-full py-1 text-xs">Study</button>`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className="rounded-full pt-1 pb-1">Go {count}</span>`, errors: [{ messageId: "useLhPill" }] },
		{ code: `<span className={cn("rounded-full", "p-2")}>Go</span>`, errors: [{ messageId: "useLhPill" }] },
	],
});

tester.run("lh/theme-tokens", themeTokens, {
	valid: [
		// Theme tokens (app/globals.css @theme inline).
		`<div className="bg-card text-muted-foreground border-border ring-ring bg-primary text-primary-foreground" />`,
		`<div className="text-destructive bg-success/10 text-warning border-line-strong bg-sidebar bg-accent" />`,
		`<div className="bg-background/80 hover:bg-muted fill-current stroke-current" />`,
		// Keywords.
		`<div className="bg-white text-black bg-transparent border-current text-inherit" />`,
		// Tokens through var().
		`<div className="bg-[var(--surface)] text-(--accent) shadow-[0_0_0_1px_var(--border)]" />`,
		`<div className="bg-[color-mix(in_oklab,var(--accent)_20%,transparent)]" />`,
		`<div className="bg-[rgb(var(--tone))]" />`,
		// Non-color arbitrary values and non-color utilities sharing a prefix.
		`<div className="text-[13px] border-[1.5px] shadow-xs text-red shadow-lg" />`,
		`<div style={{ color: "var(--foreground)", background: "transparent", width: 12 }} />`,
		`<div style={{ fill: "currentColor", borderColor: active ? "var(--accent)" : "inherit" }} />`,
		// Strings outside class contexts and style attributes.
		`const ramp = ["#ef4444", "bg-red-500"];`,
		`<path d="M0 0" data-tone="bg-red-500" />`,
		// Interpolated shade.
		"<div className={`bg-${tone}-500`} />",
		// Style keywords that are not colors, and theme tokens.
		`<div style={{ color: "transparent", background: "currentColor", borderColor: "inherit" }} />`,
		`<div style={{ fontFamily: "Inter, sans-serif", border: "1px solid var(--border)" }} />`,
		// SVG paint: none, currentColor, inherit, transparent and tokens.
		`<path fill="none" stroke="currentColor" />`,
		`<stop stopColor="var(--accent)" fill={active ? "currentColor" : "var(--muted)"} />`,
		`<path stroke="inherit" fill="transparent" d="M0 0" />`,
		// Named-color words in style properties that do not hold a color.
		`<div style={{ fontFamily: "Tan Sans, Gold", gridArea: "red", animationName: "pink" }} />`,
		`<div style={{ gridTemplateAreas: "'red blue'", transitionProperty: "color", content: "'white'" }} />`,
	],
	invalid: [
		{ code: `<div className="bg-zinc-800" />`, errors: [{ messageId: "paletteClass" }] },
		{ code: `<div className="hover:text-red-500/80" />`, errors: [{ messageId: "paletteClass" }] },
		{
			code: `<div className={cn("border-emerald-500/30", ok ? "bg-emerald-500/10" : "fill-yellow-400/25")} />`,
			errors: [{ messageId: "paletteClass" }, { messageId: "paletteClass" }, { messageId: "paletteClass" }],
		},
		{ code: `<div className="from-slate-50 via-sky-950 to-stone-100" />`, errors: 3 },
		{ code: `<div className="ring-offset-gray-200 divide-neutral-700 border-x-blue-300" />`, errors: 3 },
		{ code: `<div className="bg-[#fff]" />`, errors: [{ messageId: "paletteClass" }] },
		{ code: `<div className="shadow-[0_0_0_1px_rgba(0,0,0,.2)]" />`, errors: [{ messageId: "paletteClass" }] },
		{ code: `<div className="text-[color:oklch(0.7_0.1_200)]" />`, errors: [{ messageId: "paletteClass" }] },
		{ code: `const v = cva("bg-card", { variants: { tone: { bad: "text-rose-600" } } });`, errors: 1 },
		{ code: `el.className = "p-2 bg-blue-500";`, errors: 1 },
		{ code: "<div className={`p-2 ${x} text-amber-300`} />", errors: 1 },
		{ code: `<div style={{ color: "#ff0000" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<path style={{ fill: "rgb(148,148,148)" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ background: on ? "hsl(0 0% 50%)" : "rgba(0,0,0,.5)" }} />`, errors: 2 },
		{ code: "<div style={{ boxShadow: `0 0 0 1px #abc` }} />", errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ color: "oklch(0.7 0.1 200)" as string }} />`, errors: 1 },
		// CSS named colors in style objects.
		{ code: `<div style={{ color: "red" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ background: "White" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ border: "1px solid red" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ backgroundColor: on ? "navy" : "none" }} />`, errors: [{ messageId: "styleColor" }] },
		{ code: `<div style={{ outline: "2px dashed gold", boxShadow: "0 0 2px black" }} />`, errors: 2 },
		{ code: `<svg style={{ fill: "red", stroke: "blue", stopColor: "white" }} />`, errors: 3 },
		{ code: `<div style={{ textDecorationColor: "pink", caretColor: "tan", accentColor: "lime" }} />`, errors: 3 },
		// Literal colors are reported in any property.
		{ code: `<div style={{ "--tone": "#fff" }} />`, errors: [{ messageId: "styleColor" }] },
		// Literal colors in SVG paint attributes.
		{ code: `<path fill="#abc" />`, errors: [{ messageId: "paintColor" }] },
		{ code: `<path stroke="red" />`, errors: [{ messageId: "paintColor" }] },
		{ code: `<stop stopColor="rgb(0 0 0)" />`, errors: [{ messageId: "paintColor" }] },
		{ code: `<path fill={on ? "blue" : "none"} />`, errors: [{ messageId: "paintColor" }] },
	],
});

const SECURE_PREFS = `webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }`;

tester.run("lh/surface-roles", surfaceRoles, {
	valid: [
		// The roles own translucency and backdrop filters.
		`<div className="rounded-xl border lh-surface-floating px-1 py-1" />`,
		`<div className="fixed inset-0 lh-scrim" />`,
		// Opaque fills, other tokens' tints and hover states stay utilities.
		`<div className="rounded-xl border bg-card shadow-xl" />`,
		`<div className="bg-muted/40 hover:bg-accent/50 bg-foreground/10" />`,
		`<div className="lh-surface-raised hover:bg-background" />`,
		// Not a class context.
		`const label = "bg-card/85 backdrop-blur";`,
		// Shadow sizes and arbitrary shadow values.
		`<div className="shadow shadow-md hover:shadow-xl dark:shadow-none shadow-inner shadow-[0_1px_2px_rgba(0,0,0,0.2)]" />`,
		`<Dialog backdropProps={{ className: "lh-scrim" }} />`,
		`const props = { className: "rounded-xl bg-card shadow-lg" };`,
		`const props = { title: "bg-card/85" };`,
		// Other style keys.
		`<div style={{ filter: "blur(2px)", background: "var(--card)" }} />`,
	],
	invalid: [
		{
			code: `<Dialog backdropProps={{ className: "bg-background/80" }} />`,
			errors: [{ messageId: "surfaceClass", data: { utility: "bg-background/80" } }],
		},
		{
			code: `const props = { "className": cn("fixed", "backdrop-blur") };`,
			errors: [{ messageId: "surfaceClass", data: { utility: "backdrop-blur" } }],
		},
		{ code: `<div className="shadow-black/20" />`, errors: [{ messageId: "shadowColor", data: { utility: "shadow-black/20" } }] },
		{ code: `<div className="hover:!shadow-primary/30" />`, errors: [{ messageId: "shadowColor", data: { utility: "shadow-primary/30" } }] },
		{ code: `<div className="dark:shadow-[#000]" />`, errors: [{ messageId: "shadowColor", data: { utility: "shadow-[#000]" } }] },
		{
			code: `<div className="rounded-xl border bg-card/85 shadow-lg backdrop-blur" />`,
			errors: [
				{ messageId: "surfaceClass", data: { utility: "bg-card/85" } },
				{ messageId: "surfaceClass", data: { utility: "backdrop-blur" } },
			],
		},
		{
			code: `<div className={cn("fixed inset-0", open ? "bg-background/80 backdrop-blur-sm" : "bg-black/60")} />`,
			errors: [
				{ messageId: "surfaceClass", data: { utility: "bg-background/80" } },
				{ messageId: "surfaceClass", data: { utility: "backdrop-blur-sm" } },
				{ messageId: "surfaceClass", data: { utility: "bg-black/60" } },
			],
		},
		{ code: `<div className="hover:bg-popover/95" />`, errors: [{ messageId: "surfaceClass", data: { utility: "bg-popover/95" } }] },
		{ code: `<div className="sm:backdrop-saturate-150" />`, errors: [{ messageId: "surfaceClass", data: { utility: "backdrop-saturate-150" } }] },
		{ code: `<div className="[backdrop-filter:blur(2px)]" />`, errors: [{ messageId: "surfaceClass", data: { utility: "[backdrop-filter:blur(2px)]" } }] },
		// An interpolated alpha is still a translucent surface.
		{ code: "<div className={`bg-card/${alpha}`} />", errors: [{ messageId: "surfaceClass", data: { utility: "bg-card/" } }] },
		{ code: `<div className="bg-card/[0.85]" />`, errors: [{ messageId: "surfaceClass", data: { utility: "bg-card/[0.85]" } }] },
		{ code: `el.className = "bg-background/85 backdrop-blur-xs";`, errors: 2 },
		{ code: `const menu = <MenuShell menuClass={cn("rounded-xl", "bg-card/95")} />;`, errors: [{ messageId: "surfaceClass", data: { utility: "bg-card/95" } }] },
		{
			code: `<div style={{ backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }} />`,
			errors: [
				{ messageId: "backdropStyle", data: { key: "backdropFilter" } },
				{ messageId: "backdropStyle", data: { key: "WebkitBackdropFilter" } },
			],
		},
	],
});

tester.run("lh/electron-browser-window", electronBrowserWindow, {
	valid: [
		`new BrowserWindow({ ${SECURE_PREFS} });`,
		`new BrowserWindow({ show: false, width: 800, ${SECURE_PREFS} });`,
		`new BrowserWindow({ webPreferences: { preload: p, "contextIsolation": true, sandbox: true, "nodeIntegration": false, } });`,
		`new electron.BrowserWindow({ ${SECURE_PREFS} });`,
		// A spread before webPreferences cannot override it.
		`new BrowserWindow({ ...base, ${SECURE_PREFS} });`,
		// Duplicate keys: the last one wins at runtime.
		`new BrowserWindow({ webPreferences: { contextIsolation: false, contextIsolation: true, sandbox: true, nodeIntegration: false } });`,
		// Not a window.
		`new Other({ show: false });`,
	],
	invalid: [
		{ code: `new BrowserWindow({ show: false });`, errors: [{ messageId: "insecureWindow" }] },
		{ code: `new BrowserWindow();`, errors: [{ messageId: "insecureWindow" }] },
		{ code: `new BrowserWindow(options);`, errors: [{ messageId: "insecureWindow" }] },
		{
			code: `new BrowserWindow({ webPreferences: { contextIsolation: true, sandbox: true } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		{
			code: `new BrowserWindow({ webPreferences: { contextIsolation: false, sandbox: true, nodeIntegration: false } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		{
			code: `new BrowserWindow({ webPreferences: { ...base } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		// Any spread inside webPreferences may override the secure keys.
		{
			code: `new BrowserWindow({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, ...extra } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		{
			code: `new BrowserWindow({ webPreferences: { ...base, contextIsolation: true, sandbox: true, nodeIntegration: false } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		// A spread after webPreferences may replace it.
		{ code: `new BrowserWindow({ ${SECURE_PREFS}, ...overrides });`, errors: [{ messageId: "insecureWindow" }] },
		// Duplicate keys: the last one wins at runtime.
		{
			code: `new BrowserWindow({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, sandbox: false } });`,
			errors: [{ messageId: "insecureWindow" }],
		},
		{ code: `new BrowserWindow({ ${SECURE_PREFS}, webPreferences: {} });`, errors: [{ messageId: "insecureWindow" }] },
		{ code: `new electron.BrowserWindow({ show: false });`, errors: [{ messageId: "insecureWindow" }] },
	],
});

const MAIN_ALLOW = [{ allow: [{ file: "electron/main.cjs", functions: ["openExternalLink"] }] }];
const MAIN_ALLOW_BOTH = [{ allow: [{ file: "electron/main.cjs", functions: ["openExternalLink", "openExternalFromMain"] }] }];

tester.run("lh/electron-open-external", electronOpenExternal, {
	valid: [
		{
			code: `function openExternalLink(url) { void shell.openExternal(url); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
		},
		{
			code: `const openExternalLink = (url) => shell.openExternal(url);`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
		},
		{
			code: `const f = function openExternalLink(url) { return electron.shell.openExternal(url); };`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
		},
		{
			code: `function openExternalFromMain(target) { return shell.openExternal(target); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
		},
		{
			code: `const opts = { openExternal: openExternalFromMain };`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
		},
		// Windows-style separator in allow config normalizes to match POSIX filename.
		{
			code: `function openExternalLink(url) { void shell.openExternal(url); }`,
			filename: "electron/main.cjs",
			options: [{ allow: [{ file: "electron\\main.cjs", functions: ["openExternalLink"] }] }],
		},
		// Anonymous arrow inside an allowed function inherits the nearest named function.
		{
			code: `function openExternalLink(urls) { urls.forEach((u) => shell.openExternal(u)); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
		},
		// Destructured openExternal inside an allowed function.
		{
			code: `const { openExternal } = shell; function openExternalLink(u) { openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
		},
		// Parameter named openExternal is not a shell destructuring (DI callback patterns).
		{
			code: `function createChatGPT({ openExternal }) { openExternal(url); }`,
			filename: "electron/chatgpt.cjs",
			options: MAIN_ALLOW_BOTH,
		},
		{
			code: `async function start(options, target) { await options.openExternal(target); }`,
			filename: "electron/subscriptions.cjs",
			options: MAIN_ALLOW_BOTH,
		},
		{
			code: `async function openWebSubscriptionBrowser(action, origin, { openExternal }) { await openExternal(target); }`,
			filename: "electron/web-subscription-browser.cjs",
			options: MAIN_ALLOW_BOTH,
		},
		// Unrelated objects with openExternal are not flagged.
		{
			code: `const helper = { openExternal: (u) => u }; helper.openExternal(url);`,
			filename: "electron/other.cjs",
			options: MAIN_ALLOW_BOTH,
		},
	],
	invalid: [
		// Top-level call.
		{
			code: `shell.openExternal("https://example.com");`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Unlisted function.
		{
			code: `function handleClick(url) { shell.openExternal(url); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Same allowed function name in a different file.
		{
			code: `function openExternalLink(url) { shell.openExternal(url); }`,
			filename: "electron/other.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Named inner function inside an allowed function does not inherit the outer allow.
		{
			code: `function openExternalLink(url) { function inner() { shell.openExternal(url); } inner(); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function openExternalLink(url) { const inner = () => shell.openExternal(url); inner(); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// electron.shell.openExternal outside allow list.
		{
			code: `function other(url) { electron.shell.openExternal(url); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 1: non-call reference to shell.openExternal (even inside an allowed function).
		{
			code: `function openExternalLink() { return { openExternal: shell.openExternal }; }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 2: property named openExternal in another file does not inherit main.cjs allow.
		{
			code: `ipcMain.handle("open", (_e, url) => ({ openExternal: () => shell.openExternal(url) }).openExternal());`,
			filename: "electron/other.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 3: alias of shell via assignment or require destructuring.
		{
			code: `const s = shell; function other(x) { s.openExternal(x); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `const { shell: s } = require("electron"); function other(x) { s.openExternal(x); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 4: .call / .apply / .bind on shell.openExternal (even inside an allowed function).
		{
			code: `function openExternalLink(u) { shell.openExternal.call(shell, u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function openExternalLink(u) { shell.openExternal.apply(shell, [u]); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function openExternalLink() { return shell.openExternal.bind(shell); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Destructured openExternal from shell / electron.shell / import from "shell".
		{
			code: `const { openExternal } = shell; function other(u) { openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `const { openExternal } = shell; function openExternalLink(u) { return { openExternal }; }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `const { openExternal: openExt } = require("electron").shell; openExt(u);`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `import { openExternal } from "shell"; function other(u) { openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 5: globalThis.shell / global.shell / window.shell.
		{
			code: `function other(u) { globalThis.shell.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function other(u) { global.shell.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function other(u) { window.shell.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 6: static TemplateLiteral keys.
		{
			code: "function other(u) { shell[`openExternal`](u); }",
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: "const { [`openExternal`]: openExt } = shell; openExt(u);",
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 7: SequenceExpression and LogicalExpression wrapping shell.
		{
			code: `function other(u) { (0, shell).openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function other(u, x) { (shell || x).openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `function other(u, x) { (x ?? shell).openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 8: rest element of a shell destructuring.
		{
			code: `const { ...rest } = shell; function other(u) { rest.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 9: dynamic import("electron").then(...) and await import("electron").
		{
			code: `import("electron").then((e) => e.shell.openExternal(u));`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		{
			code: `async function other(u) { const e = await import("electron"); e.shell.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
		// Bypass 10: function named openExternal is no longer on the allow list.
		{
			code: `function openExternal(u) { shell.openExternal(u); }`,
			filename: "electron/main.cjs",
			options: MAIN_ALLOW_BOTH,
			errors: [{ messageId: "disallowed" }],
		},
	],
});

describe("eslint.config.mjs import law", () => {
	async function lintRule(code: string, filePath: string, ruleId: string) {
		const eslint = new ESLint();
		const [result] = await eslint.lintText(code, { filePath });
		return (result?.messages ?? []).filter((m) => m.ruleId === ruleId);
	}

	it("forbids type-position import() outside the allowed barrels", async () => {
		const cases: [string, string, number][] = [
			[`export type A = import("@/src/core").Foo;`, "components/x.tsx", 0],
			[`export type A = import("@/src/core/plugin-ui").Foo;`, "components/x.tsx", 1],
			[`export type A = import("../src/core/plugin-submissions.ts").Foo;`, "components/x.tsx", 1],
			[`export type A = import("./session-view-readers").Foo;`, "components/x.tsx", 0],
			[`export type A = import("@earendil-works/pi-ai").Foo;`, "components/x.tsx", 0],
			[`export type A = import("@/src/core").Foo;`, "app/x.tsx", 0],
			[`export type A = import("@/src/server").Foo;`, "app/x.tsx", 0],
			[`export type A = import("@/src/server/stores").Foo;`, "app/x.tsx", 1],
			[`export type A = import("@/src/store/x").Foo;`, "app/x.tsx", 1],
		];
		for (const [code, filePath, expected] of cases) {
			const messages = await lintRule(code, filePath, "no-restricted-syntax");
			assert.equal(messages.length, expected, `${filePath}: ${code}`);
		}
	});

	it("covers the .cjs files of the agent layer", async () => {
		const messages = await lintRule(
			`const stores = require("../server/stores");`,
			"src/agent/antigravity-provider.cjs",
			"import/no-restricted-paths",
		);
		assert.equal(messages.length, 1);
	});
});

describe("eslint.config.mjs .jsx coverage", () => {
	it("applies lh/pill-class and lh/theme-tokens to .jsx files", async () => {
		const eslint = new ESLint();
		const results = await eslint.lintText(
			`export function Pill() { return <button className="rounded-full px-3 bg-red-500" />; }\n`,
			{ filePath: "components/Example.jsx" },
		);
		const ruleIds = (results[0]?.messages ?? []).map((m) => m.ruleId);
		assert.ok(ruleIds.includes("lh/pill-class"), `Expected lh/pill-class in ${JSON.stringify(ruleIds)}`);
		assert.ok(ruleIds.includes("lh/theme-tokens"), `Expected lh/theme-tokens in ${JSON.stringify(ruleIds)}`);
	});
});

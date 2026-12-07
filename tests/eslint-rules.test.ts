/**
 * Local ESLint rules (eslint-rules/): lh/pill-class (docs/pill-buttons.md)
 * and lh/theme-tokens (docs/themes.md). Valid cases include the deliberate
 * non-matches: icon circles, dots, sliders, theme tokens, var(--…).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import tsParser from "@typescript-eslint/parser";
import { ESLint, RuleTester } from "eslint";

import pillClass from "../eslint-rules/pill-class.mjs";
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
	],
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

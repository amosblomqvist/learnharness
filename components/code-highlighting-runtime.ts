// Loaded on demand by the host. All consumers share the same bundled assets;
// only native transcripts reuse a mutable TextMate registry across calls.
import { bundledLanguages, createHighlighter, createHighlighterCoreSync, type BundledLanguage, type BundledTheme, type LanguageRegistration } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { PluginCodeHighlightRange, PluginHighlightCodeResult } from "@/src/core";

export async function createCodeRuntime(themes: { light: BundledTheme; dark: BundledTheme }) {
	const highlighter = await createHighlighter({
		themes: [themes.light, themes.dark], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }),
	});
	const palettes = [highlighter.getTheme(themes.light), highlighter.getTheme(themes.dark)];
	const registrations = new Map<string, LanguageRegistration>();
	const injections = new Set<LanguageRegistration>();
	const known = new WeakSet<LanguageRegistration>();
	const literalPatterns = new Map<string, string>();
	const staticRegexps = new Map<string, RegExp>();
	const privateSeen = new Set<BundledLanguage>();

	function recordPatterns(value: object) {
		for (const [key, child] of Object.entries(value)) {
			if (child && typeof child === "object") recordPatterns(child);
			else if (typeof child === "string" && (key === "match" || key === "begin" || key === "end" || key === "while")) literalPatterns.set(child, child);
		}
	}

	function grammarAssets(language: BundledLanguage | "text") {
		const include = new Set<LanguageRegistration>();
		function add(asset: LanguageRegistration | undefined) {
			if (!asset || include.has(asset)) return;
			include.add(asset);
			if (!known.has(asset)) { recordPatterns(asset); known.add(asset); }
			for (const name of asset.embeddedLanguages ?? asset.embeddedLangs ?? []) add(registrations.get(name));
			for (const name of asset.embeddedLangsLazy ?? []) add(registrations.get(name));
		}
		if (language !== "text") {
			add(registrations.get(language));
			for (const injection of injections) add(injection);
		}
		return [...new Set(registrations.values())].filter(asset => include.has(asset));
	}

	// TextMate's registries retain more than the regex engine's Map: rules can
	// keep end/while scanners and scope caches derived from the source. Never
	// put private source through the persistent native registry. Shiki clones
	// the raw grammar rules when creating a registry; only bundled registrations,
	// palettes, and compiled *literal bundled patterns* can outlive a call.
	function privately<T>(language: BundledLanguage | "text", run: (privateHighlighter: ReturnType<typeof createHighlighterCoreSync>) => T, budget?: number): T {
		class RequestRegexCache extends Map<string, RegExp | Error> {
			override get(key: string) { return staticRegexps.get(key) ?? super.get(key); }
			override set(key: string, value: RegExp | Error) {
				const literal = literalPatterns.get(key);
				if (!(value instanceof RegExp) || literal === undefined) return super.set(key, value);
				if (staticRegexps.size >= 2_048) staticRegexps.delete(staticRegexps.keys().next().value!);
				staticRegexps.set(literal, value);
				return this;
			}
		}
		const cache = new RequestRegexCache();
		const javascript = createJavaScriptRegexEngine({ forgiving: true, cache });
		const end = budget === undefined ? undefined : performance.now() + budget;
		const wall = budget === undefined ? undefined : Date.now() + budget;
		const check = () => {
			if (end !== undefined && (performance.now() >= end || Date.now() >= wall!)) throw new Error("Code highlighting exceeded its time budget");
		};
		const engine = {
			...javascript,
			createScanner(patterns: Parameters<typeof javascript.createScanner>[0]) {
				check();
				// Use the original bundled string as compilation input as well as
				// the cache key, even if a backreference expands to the same text.
				const scanner = javascript.createScanner(patterns.map(pattern => typeof pattern === "string" ? literalPatterns.get(pattern) ?? pattern : pattern));
				return {
					findNextMatchSync(...args: Parameters<typeof scanner.findNextMatchSync>) {
						check();
						const match = scanner.findNextMatchSync(...args);
						check();
						return match;
					},
					dispose: scanner.dispose?.bind(scanner),
				};
			},
		};
		const privateHighlighter = createHighlighterCoreSync({ themes: palettes, langs: grammarAssets(language), engine });
		try {
			const result = run(privateHighlighter);
			check();
			return result;
		} finally {
			privateHighlighter.dispose();
			cache.clear();
		}
	}

	return {
		hasLanguage: (language: BundledLanguage) => registrations.has(language),
		async loadLanguage(language: BundledLanguage) {
			const { default: assets } = await bundledLanguages[language]();
			await highlighter.loadLanguage(...assets);
			for (const asset of assets) {
				if (registrations.has(asset.name)) continue;
				registrations.set(asset.name, asset);
				for (const alias of asset.aliases ?? []) registrations.set(alias, asset);
				if (asset.injectTo?.length) injections.add(asset);
			}
		},
		transcriptTokens(text: string, language: BundledLanguage | "text") {
			const { tokens, fg, bg } = highlighter.codeToTokens(text, { lang: language, themes });
			return { tokens, fg, bg };
		},
		privateMarkdownTokens(text: string, language: BundledLanguage | "text") {
			if (language !== "text") privateSeen.add(language);
			return privately(language, privateHighlighter => {
				const { tokens, fg, bg } = privateHighlighter.codeToTokens(text, { lang: language, themes });
				// Do not hand React the array associated with Shiki's WeakMap of
				// continuation grammar states. Only these display tokens are needed.
				return { tokens: [...tokens], fg, bg };
			});
		},
		pluginRanges(text: string, language: BundledLanguage, maxTokens: number): PluginHighlightCodeResult {
			// TextMate's finite per-line cutoff can stop early without Shiki
			// surfacing that flag. Use a smaller whole-call deadline measured
			// between scanner operations and recheck after tokenization. This
			// also stops token-dense input from spending its budget on every line.
			// A single synchronous regex cannot be preempted.
			const budget = privateSeen.has(language) ? 40 : 150;
			privateSeen.add(language);
			const tokens = privately(language, privateHighlighter => privateHighlighter.codeToTokensWithThemes(text, { lang: language, themes, tokenizeTimeLimit: 500 }), budget);

			const ranges: PluginCodeHighlightRange[] = [];
			const parts = text.split(/(\r?\n)/);
			if (tokens.length * 2 - 1 !== parts.length) return { status: "plain", reason: "unavailable" };
			let offset = 0, count = 0;
			for (const [index, line] of tokens.entries()) {
				const end = offset + parts[index * 2]!.length;
				for (const { offset: from, content, variants } of line) {
					if (++count > maxTokens) return { status: "plain", reason: "too-large" };
					const to = from + content.length;
					// Require full, exact coverage before exposing *any* of the ranges.
					// The only skipped source is the line terminators, not tabs or CRs
					// that are part of the text. Shiki offsets and JS slices are UTF-16.
					if (from !== offset || to > end || to <= from || text.slice(from, to) !== content) {
						return { status: "plain", reason: "unavailable" };
					}
					const light = variants.light?.color || null, dark = variants.dark?.color || null;
					if (light || dark) ranges.push({ from, to, light, dark });
					offset = to;
				}
				if (offset !== end) return { status: "plain", reason: "unavailable" };
				offset += parts[index * 2 + 1]?.length ?? 0;
			}
			return { status: "highlighted", ranges };
		},
	};
}

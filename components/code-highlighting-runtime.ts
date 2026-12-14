// Loaded on demand by the host. The only consumers are the Streamdown adapter
// and the plugin range service; neither manages its own highlighter or grammar.
import { createHighlighter, type BundledLanguage, type BundledTheme } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { PluginCodeHighlightRange, PluginHighlightCodeResult } from "@/src/core";

export async function createCodeRuntime(themes: { light: BundledTheme; dark: BundledTheme }) {
	const javascript = createJavaScriptRegexEngine({ forgiving: true });
	const seen = new Set<BundledLanguage>();
	let deadline: { monotonic: number; wall: number } | undefined;
	function checkDeadline() {
		if (deadline && (performance.now() >= deadline.monotonic || Date.now() >= deadline.wall)) {
			throw new Error("Code highlighting exceeded its time budget");
		}
	}
	const highlighter = await createHighlighter({
		themes: [themes.light, themes.dark], langs: [],
		engine: {
			...javascript,
			createScanner(patterns) {
				checkDeadline();
				const scanner = javascript.createScanner(patterns);
				return {
					findNextMatchSync(...args) {
						checkDeadline();
						const match = scanner.findNextMatchSync(...args);
						checkDeadline();
						return match;
					},
					dispose: scanner.dispose?.bind(scanner),
				};
			},
		},
	});
	return {
		hasLanguage: (language: BundledLanguage) => highlighter.getLoadedLanguages().includes(language),
		loadLanguage: async (language: BundledLanguage) => { await highlighter.loadLanguage(language); },
		transcriptTokens(text: string, language: BundledLanguage | "text") {
			if (language !== "text") seen.add(language);
			const { tokens, fg, bg } = highlighter.codeToTokens(text, { lang: language, themes });
			return { tokens, fg, bg };
		},
		pluginRanges(text: string, language: BundledLanguage, maxTokens: number): PluginHighlightCodeResult {
			// TextMate's finite per-line cutoff can stop early without Shiki
			// surfacing that flag. Use a smaller whole-call deadline measured
			// between scanner operations and recheck after tokenization. This
			// also stops token-dense input from spending its budget on every line.
			// A single synchronous regex cannot be preempted.
			const budget = seen.has(language) ? 40 : 150;
			seen.add(language);
			const start = performance.now();
			deadline = { monotonic: start + budget, wall: Date.now() + budget };
			let tokens;
			try {
				tokens = highlighter.codeToTokensWithThemes(text, { lang: language, themes, tokenizeTimeLimit: 500 });
				checkDeadline();
			} finally {
				deadline = undefined;
			}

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

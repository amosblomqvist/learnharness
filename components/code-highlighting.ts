import { bundledLanguages, bundledLanguagesInfo } from "shiki/langs";
import type { BundledLanguage } from "shiki";
import type { CodeHighlighterPlugin } from "streamdown";
import type { PluginHighlightCodeProps, PluginHighlightCodeResult, PluginWidgetOptions } from "@/src/core";

// Only the catalog's IDs/aliases and import functions are used eagerly. The
// regex engine, palettes and grammars are loaded only for a highlight request.
const languages = Object.keys(bundledLanguages) as BundledLanguage[];
const aliases = new Map<string, BundledLanguage>();
for (const { id, aliases: names } of bundledLanguagesInfo) {
	const grammar = id as BundledLanguage; // Shiki types its catalog metadata ID as string.
	aliases.set(id, grammar);
	for (const name of names ?? []) aliases.set(name, grammar);
}
const plainLanguages = new Set(["", "plain", "text", "plaintext", "txt"]);
type Language = BundledLanguage | "text";
type Runtime = Awaited<ReturnType<typeof import("./code-highlighting-runtime").createCodeRuntime>>;
const themes = { light: "github-light", dark: "github-dark" } as const;
const MAX_PLUGIN_PENDING = 4;
const GRAMMAR_WAIT_MS = 5_000;

let runtime: Runtime | undefined;
let initializing: Promise<Runtime> | undefined;
function getRuntime() {
	return initializing ??= import("./code-highlighting-runtime").then(module => module.createCodeRuntime(themes)).then(
		value => (runtime = value),
		error => { initializing = undefined; throw error; },
	);
}

interface GrammarLoad { pending: Promise<Runtime | null>; pluginWait?: Promise<Runtime | null> }
const preparing = new Map<Language, GrammarLoad>();
let pluginLoads = 0;

/** Internal preparation seam shared by both consumers. It never receives source. */
export const codeRuntime = {
	prepare(language: Language, plugin: boolean): Promise<Runtime | null> {
		if (runtime && (language === "text" || runtime.hasLanguage(language))) return Promise.resolve(runtime);
		let load = preparing.get(language);
		if (!load) {
			if (plugin && pluginLoads >= MAX_PLUGIN_PENDING) return Promise.resolve(null);
			if (plugin) pluginLoads++;
			const finish = (value: Runtime | null) => {
				preparing.delete(language);
				if (plugin) pluginLoads--;
				return value;
			};
			const pending = getRuntime().then(async value => {
				if (language !== "text" && !value.hasLanguage(language)) await value.loadLanguage(language);
				return value;
			}).then(finish, () => finish(null));
			load = { pending };
			preparing.set(language, load);
		}
		if (!plugin) return load.pending;
		// Bound plugin waiters, not the import or transcript callbacks. Keep
		// deduplication and the load slot until the actual load settles.
		const { pending } = load;
		return load.pluginWait ??= new Promise(resolve => {
			const timer = setTimeout(() => resolve(null), GRAMMAR_WAIT_MS);
			void pending.then(value => { clearTimeout(timer); resolve(value); });
		});
	},
};

const MAX_SOURCE = 24_000, MAX_LINES = 400, MAX_LINE = 2_000, MAX_TOKENS = 4_000;
function exceedsSourceBudget(text: string) {
	if (text.length > MAX_SOURCE) return true;
	let lineStart = 0, lines = 1;
	for (const match of text.matchAll(/\r?\n/g)) {
		if (match.index - lineStart > MAX_LINE || ++lines > MAX_LINES) return true;
		lineStart = match.index + match[0].length;
	}
	return text.length - lineStart > MAX_LINE;
}

function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		void work.then(
			value => { signal.removeEventListener("abort", abort); resolve(value); },
			error => { signal.removeEventListener("abort", abort); reject(error); },
		);
	});
}

// Separate ready jobs by a browser task and a paint opportunity. rAF alone
// can wait forever in a hidden document; the timer is also a fallback if a
// visible page becomes hidden while waiting for its frame.
function afterPaint(run: () => void) {
	if (typeof document === "undefined" || typeof requestAnimationFrame !== "function" || document.visibilityState !== "visible") {
		setTimeout(run, 0);
		return;
	}
	let task: ReturnType<typeof setTimeout> | undefined;
	const finish = () => {
		cancelAnimationFrame(frame);
		clearTimeout(fallback);
		clearTimeout(task);
		run();
	};
	const frame = requestAnimationFrame(() => { task = setTimeout(finish, 0); });
	const fallback = setTimeout(finish, 50);
}

const ready: (() => void)[] = [];
let taskScheduled = false;
function scheduleReady() {
	if (!ready.length || taskScheduled) return;
	taskScheduled = true;
	afterPaint(() => {
		ready.shift()?.();
		// The released continuation runs synchronously in its microtask.
		// Start the next paint wait after that work, not while it is running.
		queueMicrotask(() => { taskScheduled = false; scheduleReady(); });
	});
}

function waitForTurn(signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		signal.throwIfAborted();
		const turn = () => { signal.removeEventListener("abort", abort); resolve(); };
		const abort = () => {
			const index = ready.indexOf(turn);
			if (index !== -1) ready.splice(index, 1);
			reject(signal.reason);
		};
		ready.push(turn);
		signal.addEventListener("abort", abort, { once: true });
		scheduleReady();
	});
}

let pluginRequests = 0;
export async function highlightPluginCode(props: PluginHighlightCodeProps, options: PluginWidgetOptions, lifetime: AbortSignal): Promise<PluginHighlightCodeResult> {
	const { text, language } = props;
	if (typeof text !== "string" || typeof language !== "string") throw new TypeError("Code highlighting requires text and language strings.");
	const signal = AbortSignal.any([lifetime, options.signal]);
	signal.throwIfAborted();
	if (text === "") return { status: "highlighted", ranges: [] };
	if (language.length > 64 || exceedsSourceBudget(text)) return { status: "plain", reason: "too-large" };
	const name = language.trim().toLowerCase();
	if (plainLanguages.has(name)) return { status: "highlighted", ranges: [] };
	const grammar = aliases.get(name);
	if (!grammar) return { status: "plain", reason: "unsupported-language" };
	if (pluginRequests >= MAX_PLUGIN_PENDING) return { status: "plain", reason: "unavailable" };

	pluginRequests++;
	try {
		const engine = await waitFor(codeRuntime.prepare(grammar, true), signal);
		signal.throwIfAborted();
		if (!engine) return { status: "plain", reason: "unavailable" };
		await waitForTurn(signal);
		signal.throwIfAborted();
		const result = engine.pluginRanges(text, grammar, MAX_TOKENS);
		signal.throwIfAborted();
		return result;
	} catch {
		signal.throwIfAborted();
		return { status: "plain", reason: "unavailable" };
	} finally {
		pluginRequests--;
	}
}

type HighlightResult = NonNullable<ReturnType<CodeHighlighterPlugin["highlight"]>>;
const transcriptCache = new Map<string, HighlightResult>();

type TokenSnapshot = { grammar: Language; text: string; result: HighlightResult };
interface TranscriptHandoff {
	take(grammar: Language, text: string): HighlightResult | undefined;
	begin(): ((snapshot: TokenSnapshot) => void) | undefined;
	isCurrent(): () => boolean;
}

function createMarkdownCodeAdapter(cache: boolean, handoff?: TranscriptHandoff): CodeHighlighterPlugin {
	return {
		name: "shiki", type: "code-highlighter",
		getThemes: () => [themes.light, themes.dark],
		getSupportedLanguages: () => [...languages],
		supportsLanguage: language => aliases.has(language.trim().toLowerCase()),
		highlight({ code: text, language }, callback) {
			const grammar = aliases.get(language.trim().toLowerCase()) ?? "text";
			const key = cache && text.length <= 8_192 ? JSON.stringify([grammar, text]) : null;
			if (key !== null) {
				const cached = transcriptCache.get(key);
				if (cached) {
					transcriptCache.delete(key);
					transcriptCache.set(key, cached);
					return cached;
				}
			}
			const transferred = handoff?.take(grammar, text);
			if (transferred) return transferred;
			const remember = text.length <= 32_768 ? handoff?.begin() : undefined;
			const isCurrent = handoff?.isCurrent();
			const plain = () => ({ tokens: text.split("\n").map(content => [{ content }]) });
			void codeRuntime.prepare(grammar, false).then(engine => {
				if (!engine) return plain();
				const result = cache ? engine.transcriptTokens(text, grammar) : engine.privateMarkdownTokens(text, grammar);
				const slots = key !== null || remember ? result.tokens.reduce((sum, line) => sum + Math.max(1, line.length), 0) : 0;
				if (key !== null && slots <= 2_048) {
					if (!transcriptCache.has(key) && transcriptCache.size >= 24) transcriptCache.delete(transcriptCache.keys().next().value!);
					transcriptCache.set(key, result);
				} else if (slots <= 12_288) remember?.({ grammar, text, result });
				return result;
			}).catch(plain).then(result => { if (!isCurrent || isCurrent()) callback?.(result); });
			return null;
		},
	};
}

export const transcriptCode = createMarkdownCodeAdapter(true);

/** A streaming MessageResponse can outlive Streamdown's code-body remount on
 * finish. Hold at most one larger result in that live owner, not in the window
 * cache. A finished owner gets a brief window to reuse the exact snapshot,
 * including repeated lookups by Streamdown while mounting the final fence. */
export function createLiveTranscriptCode() {
	let streaming = false, epoch = 0, order = 0;
	let entry: (TokenSnapshot & { order: number }) | undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	function clear() { clearTimeout(expiry); entry = undefined; }
	const code = createMarkdownCodeAdapter(true, {
		take(grammar, text) {
			if (entry?.grammar !== grammar || entry.text !== text) return;
			return entry.result;
		},
		isCurrent() {
			const generation = epoch;
			return () => epoch === generation;
		},
		begin() {
			if (!streaming) return;
			const generation = epoch, request = ++order;
			return snapshot => {
				if (streaming && epoch === generation && (!entry || request > entry.order)) entry = { ...snapshot, order: request };
			};
		},
	});
	return {
		code,
		setStreaming(next: boolean) {
			if (next === streaming) return;
			streaming = next;
			epoch++;
			if (streaming) clear();
			else if (entry) expiry = setTimeout(clear, 1_000);
		},
		dispose() { streaming = false; epoch++; clear(); },
	};
}

// HostMarkdown can contain plugin-provided source. Share only bundled grammar
// assets, never the transcript's source/token or mutable grammar caches.
export const uncachedMarkdownCode = createMarkdownCodeAdapter(false);

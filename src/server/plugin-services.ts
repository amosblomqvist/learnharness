import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import { pdfExtract } from "../agent/subagents/pdf-ops.ts";
import { runPdfReaderAgent } from "../agent/subagents/pdf-reader.ts";
import { runResearcherAgent } from "../agent/subagents/researcher.ts";
import { parseSources } from "../agent/subagents/runner.ts";
import { fetchAndExtract } from "../agent/tools/web.ts";
import type { PluginCallPurpose, PluginModelSpec } from "../core/plugin-agents.ts";
import type { PluginBackendDocumentService, PluginSubagentService, PluginWebService } from "../core/plugins.ts";
import type { SearchProvider, SearchStatus } from "../core/search.ts";
import type { UserSettings } from "../core/settings.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { MAX_DOCUMENT_PDF_PAGES } from "./plugin-documents.ts";

/** Confine a plugin-supplied file path to a regular file strictly inside `dataDirectory`. */
export function confineDataPath(dataDirectory: string, inputPath: string): string {
	if (typeof inputPath !== "string" || !inputPath.trim()) {
		throw new Error("Path must be a non-empty string");
	}
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDirectory, inputPath);
	const preRel = path.relative(path.resolve(/* turbopackIgnore: true */ dataDirectory), resolved);
	if (preRel === "" || preRel.startsWith("..") || path.isAbsolute(preRel)) {
		throw new Error(`Path escapes plugin data directory: ${inputPath}`);
	}
	const realDataDir = fs.realpathSync(dataDirectory);
	const realTarget = fs.realpathSync(resolved);
	const rel = path.relative(realDataDir, realTarget);
	if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`Path escapes plugin data directory: ${inputPath}`);
	}
	if (!fs.statSync(realTarget).isFile()) {
		throw new Error(`Path is not a regular file: ${inputPath}`);
	}
	return realTarget;
}

export interface PluginWebServiceDeps {
	signal: AbortSignal;
	searchStatus: () => SearchStatus;
	searchProvider: () => SearchProvider | null;
	fetchAndExtract?: typeof fetchAndExtract;
}

export function createPluginWebService(deps: PluginWebServiceDeps): PluginWebService {
	const combine = (caller?: AbortSignal) => (caller ? AbortSignal.any([deps.signal, caller]) : deps.signal);
	return {
		status() {
			deps.signal.throwIfAborted();
			return deps.searchStatus();
		},
		async search(query, count, options) {
			const signal = combine(options?.signal);
			signal.throwIfAborted();
			if (typeof query !== "string" || !query.trim()) {
				throw new Error("Search query must be a non-empty string");
			}
			const resolvedCount = count ?? 5;
			if (!Number.isInteger(resolvedCount) || resolvedCount < 1 || resolvedCount > 20) {
				throw new Error("Search count must be an integer between 1 and 20");
			}
			const provider = deps.searchProvider();
			if (!provider) {
				throw new Error(deps.searchStatus().reason || "Web search is unavailable");
			}
			return await provider.search(query.trim(), resolvedCount, { signal });
		},
		async fetch(url, options) {
			const signal = combine(options?.signal);
			signal.throwIfAborted();
			if (typeof url !== "string" || !url.trim()) {
				throw new Error("Fetch URL must be a non-empty string");
			}
			let parsed: URL;
			try {
				parsed = new URL(url);
			} catch {
				throw new Error(`Invalid URL: ${url}`);
			}
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				throw new Error(`Unsupported URL protocol: ${parsed.protocol} (only http: and https: are allowed)`);
			}
			return await (deps.fetchAndExtract ?? fetchAndExtract)(url, { signal, rejectPdf: true });
		},
	};
}

export interface PluginSubagentServiceDeps {
	signal: AbortSignal;
	dataDirectory: string;
	readSettings: () => UserSettings | null;
	engineFor: (model: PluginModelSpec, purpose: PluginCallPurpose) => Promise<PiEngine>;
	onUsage: (model: PluginModelSpec, usage: Usage) => void;
	searchProvider: () => SearchProvider | null;
	runPdfReaderAgent?: typeof runPdfReaderAgent;
	runResearcherAgent?: typeof runResearcherAgent;
}

export function createPluginSubagentService(deps: PluginSubagentServiceDeps): PluginSubagentService {
	const combine = (caller?: AbortSignal) => (caller ? AbortSignal.any([deps.signal, caller]) : deps.signal);
	return {
		async readPdf(input) {
			const abortSignal = combine(input?.signal);
			abortSignal.throwIfAborted();
			if (!input || typeof input.question !== "string") {
				throw new Error("PDF question must be a string");
			}
			const confinedPath = confineDataPath(deps.dataDirectory, input.path);
			const spec = resolveRoleSpec("pdfReader", deps.readSettings());
			if (!spec) {
				throw new Error("No model configured for pdfReader role");
			}
			const engine = await deps.engineFor(spec, "background");
			abortSignal.throwIfAborted();
			return await (deps.runPdfReaderAgent ?? runPdfReaderAgent)(
				{ path: confinedPath, question: input.question },
				{
					engine,
					resolvePath: () => confinedPath,
					abortSignal,
					onUsage: (u) => deps.onUsage(spec, u),
				},
			);
		},
		async research(input) {
			const abortSignal = combine(input?.signal);
			abortSignal.throwIfAborted();
			if (!input || typeof input.question !== "string" || !input.question.trim()) {
				throw new Error("Research question must be a non-empty string");
			}
			const spec = resolveRoleSpec("researcher", deps.readSettings());
			if (!spec) {
				throw new Error("No model configured for researcher role");
			}
			const engine = await deps.engineFor(spec, "background");
			abortSignal.throwIfAborted();
			const pdfDir = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ os.tmpdir(), "lh-plugin-research-"));
			const fetchedUrls: string[] = [];
			try {
				const prompt = [
					`Research question: ${input.question.trim()}`,
					"Produce your final brief in the required format.",
				].join("\n\n");
				const brief = await (deps.runResearcherAgent ?? runResearcherAgent)(prompt, {
					engine,
					search: deps.searchProvider,
					pdfDir,
					abortSignal,
					onUsage: (u) => deps.onUsage(spec, u),
					onToolStart: (toolName, args) => {
						const toolInput = args as { url?: string } | undefined;
						if (typeof toolInput?.url === "string" && (toolName === "web_fetch" || toolName === "web_fetch_pdf")) {
							fetchedUrls.push(toolInput.url);
						}
					},
				});
				abortSignal.throwIfAborted();
				if (!brief.trim()) {
					throw new Error("Researcher produced no text");
				}
				return { brief: brief.trim(), sources: parseSources(brief.trim(), fetchedUrls) };
			} finally {
				fs.rmSync(pdfDir, { recursive: true, force: true });
			}
		},
	};
}

export interface PluginDocumentServiceDeps {
	signal: AbortSignal;
	dataDirectory: string;
	pdfExtract?: typeof pdfExtract;
}

export function createPluginDocumentService(deps: PluginDocumentServiceDeps): PluginBackendDocumentService {
	const combine = (caller?: AbortSignal) => (caller ? AbortSignal.any([deps.signal, caller]) : deps.signal);
	return {
		async extractPdfText(inputPath, options) {
			const signal = combine(options?.signal);
			signal.throwIfAborted();
			const confinedPath = confineDataPath(deps.dataDirectory, inputPath);
			const pages = options?.pages ?? "all";
			if (typeof pages !== "string" || !pages.trim()) {
				throw new Error("Page spec must be a non-empty string");
			}
			return await (deps.pdfExtract ?? pdfExtract)(confinedPath, pages, { signal, maxPages: MAX_DOCUMENT_PDF_PAGES });
		},
	};
}

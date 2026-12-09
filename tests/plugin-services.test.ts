import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { pdfExtract } from "../src/agent/subagents/pdf-ops.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { SearchProvider, SearchStatus } from "../src/core/search.ts";
import type { UserSettings } from "../src/core/settings.ts";
import { MAX_DOCUMENT_PDF_PAGES } from "../src/server/plugin-documents.ts";
import { createPluginHost } from "../src/server/plugin-host.ts";
import {
	confineDataPath,
	createPluginDocumentService,
	createPluginSubagentService,
	createPluginWebService,
} from "../src/server/plugin-services.ts";

const SAMPLE_PDF = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");

function fakeEngine(): PiEngine {
	return {
		model: { id: "test-model", provider: "openai", api: "openai-responses" } as PiEngine["model"],
		level: "off",
		streamFn: (() => {
			throw new Error("streamFn should not be called directly in stubbed tests");
		}) as PiEngine["streamFn"],
	};
}

function fakeUsage(): Usage {
	return {
		input: 10,
		output: 20,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 30,
		cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
	};
}

function configuredSettings(): UserSettings {
	return {
		version: 1,
		models: {
			strong: { model: { provider: "openai", id: "gpt-4o" } },
			cheap: { model: { provider: "openai", id: "gpt-4o-mini" } },
			vision: { model: { provider: "openai", id: "gpt-4o" } },
		},
	};
}

test("web service: status, search validation/provider/signal, fetch protocol/rejectPdf/signal", async () => {
	const controller = new AbortController();
	const status: SearchStatus = { available: true, engine: "tavily", reason: "Tavily active" };
	let activeProvider: SearchProvider | null = {
		id: "tavily",
		async search(query, count, options) {
			assert.equal(query, "calculus");
			assert.equal(count, 5);
			assert.ok(options?.signal);
			assert.equal(options.signal.aborted, false);
			return [{ title: "Result", url: "https://example.com", snippet: "Snippet" }];
		},
	};
	let fetchCall: { url: string; signal?: AbortSignal; rejectPdf?: boolean } | undefined;
	const web = createPluginWebService({
		signal: controller.signal,
		searchStatus: () => status,
		searchProvider: () => activeProvider,
		async fetchAndExtract(url, options) {
			fetchCall = { url, signal: options?.signal, rejectPdf: options?.rejectPdf };
			return `# Extracted\n${url}`;
		},
	});

	assert.deepEqual(web.status(), status);
	const hits = await web.search("  calculus  ");
	assert.equal(hits.length, 1);

	await assert.rejects(web.search(""), /non-empty string/);
	await assert.rejects(web.search("   "), /non-empty string/);
	await assert.rejects(web.search("ok", 0), /integer between 1 and 20/);
	await assert.rejects(web.search("ok", 21), /integer between 1 and 20/);
	await assert.rejects(web.search("ok", 1.5), /integer between 1 and 20/);

	activeProvider = null;
	status.available = false;
	status.engine = null;
	status.reason = "no search engine configured";
	await assert.rejects(web.search("ok"), /no search engine configured/);

	await assert.rejects(web.fetch(""), /non-empty string/);
	await assert.rejects(web.fetch("not a url"), /Invalid URL/);
	await assert.rejects(web.fetch("file:///etc/passwd"), /Unsupported URL protocol/);
	await assert.rejects(web.fetch("ftp://example.com/a"), /Unsupported URL protocol/);

	const caller = new AbortController();
	const fetched = await web.fetch("https://example.com/article", { signal: caller.signal });
	assert.match(fetched, /# Extracted/);
	assert.equal(fetchCall?.url, "https://example.com/article");
	assert.equal(fetchCall?.rejectPdf, true);
	assert.ok(fetchCall?.signal);
	assert.equal(fetchCall?.signal.aborted, false);

	caller.abort();
	await assert.rejects(web.fetch("https://example.com/article", { signal: caller.signal }), /abort/i);

	controller.abort();
	assert.throws(() => web.status(), /abort/i);
});

test("confineDataPath rejects traversal, symlinks escaping root, directories, and missing files", t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-confine-"));
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lh-outside-"));
	t.after(() => {
		fs.rmSync(root, { recursive: true, force: true });
		fs.rmSync(outside, { recursive: true, force: true });
	});

	const dataDir = path.join(root, "data");
	fs.mkdirSync(path.join(dataDir, "nested"), { recursive: true });
	const insideFile = path.join(dataDir, "nested", "doc.pdf");
	fs.writeFileSync(insideFile, "pdf");

	const outsideFile = path.join(outside, "secret.pdf");
	fs.writeFileSync(outsideFile, "secret");
	fs.symlinkSync(outsideFile, path.join(dataDir, "escape-link.pdf"));
	fs.symlinkSync(outside, path.join(dataDir, "escape-dir"));

	assert.equal(confineDataPath(dataDir, "nested/doc.pdf"), fs.realpathSync(insideFile));
	assert.throws(() => confineDataPath(dataDir, ""), /non-empty string/);
	assert.throws(() => confineDataPath(dataDir, "."), /escapes plugin data directory/);
	assert.throws(() => confineDataPath(dataDir, "../outside/secret.pdf"), /escapes plugin data directory/);
	assert.throws(() => confineDataPath(dataDir, outsideFile), /escapes plugin data directory/);
	assert.throws(() => confineDataPath(dataDir, "escape-link.pdf"), /escapes plugin data directory/);
	assert.throws(() => confineDataPath(dataDir, "escape-dir/secret.pdf"), /escapes plugin data directory/);
	assert.throws(() => confineDataPath(dataDir, "nested"), /not a regular file/);
});

test("subagents.readPdf confines path before agent, checks pdfReader slot, passes resolvePath and records usage", async t => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-subagent-pdf-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dataDir, "lesson.pdf"), fs.readFileSync(SAMPLE_PDF));

	const controller = new AbortController();
	let settings: UserSettings | null = null;
	let agentCalled = false;
	const recordedUsage: Array<{ modelId: string; totalTokens: number }> = [];

	const subagents = createPluginSubagentService({
		signal: controller.signal,
		dataDirectory: dataDir,
		readSettings: () => settings,
		async engineFor(model, purpose) {
			assert.equal(purpose, "background");
			assert.equal(model.id, "gpt-4o");
			return fakeEngine();
		},
		onUsage(model, usage) {
			recordedUsage.push({ modelId: model.id, totalTokens: usage.totalTokens });
		},
		searchProvider: () => null,
		async runPdfReaderAgent(input, opts) {
			agentCalled = true;
			const expected = fs.realpathSync(path.join(dataDir, "lesson.pdf"));
			assert.equal(input.path, expected);
			assert.equal(opts?.resolvePath?.("../outside.pdf"), expected);
			assert.ok(opts?.abortSignal);
			opts?.onUsage?.(fakeUsage());
			return {
				path: input.path,
				question: input.question,
				brief: "Summary (p. 1).",
				pagesRead: [1],
				pagesConsulted: [1],
			};
		},
	});

	await assert.rejects(subagents.readPdf({ path: "../outside.pdf", question: "q" }), /escapes plugin data directory/);
	assert.equal(agentCalled, false);

	await assert.rejects(subagents.readPdf({ path: "lesson.pdf", question: "q" }), /pdfReader/);
	assert.equal(agentCalled, false);

	settings = configuredSettings();
	const result = await subagents.readPdf({ path: "lesson.pdf", question: "What is on page 1?" });
	assert.equal(agentCalled, true);
	assert.equal(result.brief, "Summary (p. 1).");
	assert.deepEqual(recordedUsage, [{ modelId: "gpt-4o", totalTokens: 30 }]);
});

test("subagents.research creates and cleans up temp pdfDir, tracks sources, and records usage", async t => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-subagent-res-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

	const controller = new AbortController();
	let settings: UserSettings | null = configuredSettings();
	let seenPdfDir: string | undefined;
	const recordedUsage: number[] = [];
	let shouldFail = false;

	const subagents = createPluginSubagentService({
		signal: controller.signal,
		dataDirectory: dataDir,
		readSettings: () => settings,
		async engineFor(_model, purpose) {
			assert.equal(purpose, "background");
			return fakeEngine();
		},
		onUsage(_model, usage) {
			recordedUsage.push(usage.totalTokens);
		},
		searchProvider: () => null,
		async runResearcherAgent(_prompt, opts) {
			seenPdfDir = opts?.pdfDir;
			assert.ok(seenPdfDir && fs.existsSync(seenPdfDir));
			assert.match(path.basename(seenPdfDir), /^lh-plugin-research-/);
			opts?.onToolStart?.("web_fetch", { url: "https://example.com/guide" });
			opts?.onUsage?.(fakeUsage());
			if (shouldFail) throw new Error("boom");
			return "## Summary\nLearned [Example Guide](https://example.com/guide).";
		},
	});

	await assert.rejects(subagents.research({ question: "  " }), /non-empty string/);

	const res = await subagents.research({ question: "Explain derivatives" });
	assert.ok(seenPdfDir && !fs.existsSync(seenPdfDir), "temp pdfDir must be removed after success");
	assert.equal(res.sources.length, 1);
	assert.equal(res.sources[0]?.url, "https://example.com/guide");
	assert.deepEqual(recordedUsage, [30]);

	shouldFail = true;
	await assert.rejects(subagents.research({ question: "Explain derivatives" }), /boom/);
	assert.ok(seenPdfDir && !fs.existsSync(seenPdfDir), "temp pdfDir must be removed after failure");

	settings = null;
	await assert.rejects(subagents.research({ question: "Explain derivatives" }), /researcher/);
});

test("documents.extractPdfText confines path, defaults pages to 'all', enforces MAX_DOCUMENT_PDF_PAGES, and honors AbortSignal", async t => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-doc-service-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dataDir, "sample.pdf"), fs.readFileSync(SAMPLE_PDF));

	const controller = new AbortController();
	let captured: { filePath: string; pages: string; maxPages?: number; signal?: AbortSignal } | undefined;
	const docs = createPluginDocumentService({
		signal: controller.signal,
		dataDirectory: dataDir,
		async pdfExtract(filePath, pageSpec, options) {
			captured = { filePath, pages: pageSpec, maxPages: options?.maxPages, signal: options?.signal };
			return await pdfExtract(filePath, pageSpec, options);
		},
	});

	await assert.rejects(docs.extractPdfText("../escape.pdf"), /escapes plugin data directory/);

	const text = await docs.extractPdfText("sample.pdf");
	assert.equal(captured?.pages, "all");
	assert.equal(captured?.maxPages, MAX_DOCUMENT_PDF_PAGES);
	assert.match(text, /--- Page 1 ---/);
	assert.match(text, /--- Page 3 ---/);

	await assert.rejects(pdfExtract(SAMPLE_PDF, "all", { maxPages: 2 }), /exceeding maximum of 2 pages/);

	const caller = new AbortController();
	caller.abort();
	await assert.rejects(docs.extractPdfText("sample.pdf", { signal: caller.signal }), /abort/i);
});

test("plugin-host guards web, subagents, and documents with requireLive() after deactivation", async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-host-svc-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const pluginsDir = path.join(root, "plugins");
	const pluginDir = path.join(pluginsDir, "svc-test", "dist");
	fs.mkdirSync(pluginDir, { recursive: true });
	fs.writeFileSync(
		path.join(pluginDir, "manifest.json"),
		JSON.stringify({ apiVersion: 1, id: "svc-test", name: "Svc Test", version: "1.0.0", minAppVersion: "0.1.0", backend: "backend.cjs" }),
	);
	fs.writeFileSync(
		path.join(pluginDir, "backend.cjs"),
		`exports.activate = (ctx) => { ctx.handle("ctx", () => ctx); };`,
	);

	const host = createPluginHost({
		directory: pluginsDir,
		appVersion: "1.0.0",
		createServices({ signal, dataDirectory }) {
			return {
				learning: {} as PluginBackendContext["learning"],
				inference: {} as PluginBackendContext["inference"],
				agents: { dispose() {} } as unknown as PluginBackendContext["agents"],
				workers: { dispose() {} } as unknown as PluginBackendContext["workers"],
				createBackgroundTool() {
					throw new Error("unused");
				},
				web: createPluginWebService({
					signal,
					searchStatus: () => ({ available: false, engine: null, reason: "missing key" }),
					searchProvider: () => null,
				}),
				documents: createPluginDocumentService({ signal, dataDirectory }),
			};
		},
	});

	await host.initialize();
	await host.setCommunityEnabled(true);
	await host.setEnabled("svc-test", true);
	const ctx = (await host.call("svc-test", "ctx")) as PluginBackendContext;
	assert.deepEqual(ctx.web.status(), { available: false, engine: null, reason: "missing key" });

	await host.setEnabled("svc-test", false);
	assert.throws(() => ctx.web.status(), /no longer active/);
	await assert.rejects(ctx.web.search("q"), /no longer active/);
	await assert.rejects(ctx.web.fetch("https://example.com"), /no longer active/);
	await assert.rejects(ctx.subagents.readPdf({ path: "a.pdf", question: "q" }), /no longer active/);
	await assert.rejects(ctx.subagents.research({ question: "q" }), /no longer active/);
	await assert.rejects(ctx.documents.extractPdfText("a.pdf"), /no longer active/);
	await host.dispose();
});

import React, { act, useRef, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { parseHTML } from "linkedom";
import { PluginsProvider, PluginWidgets, createPluginWindowOwner } from "../components/plugins.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { PluginSessionContext } from "../components/plugin-renderers.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SidePanelHost, SurfaceRegion, usePageSurfaceBoundary, useSurfaceSessionActions } from "../components/plugin-surfaces.tsx";
import { findComposerCompletionMatch, useComposerCompletion, type ComposerCompletionMatch } from "../components/plugin-composer-completion.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { FilePathChip } from "../components/file-path-chip.tsx";
import { createPluginHost } from "../src/server/plugin-host.ts";
import { buildCorePlugins } from "../scripts/build-core-plugins.mjs";
import type {
	PluginComposerCompletionItem,
	PluginFrontendModule,
	PluginInfo,
	PluginMarkdownLinkPreprocessContext,
	PluginMarkdownLinkProps,
	PluginSessionCitationInput,
	PluginSidePanelProps,
	PluginSideQuestionInput,
	PluginWidgetHandle,
} from "../src/core/index.ts";
import { preprocessPdfCitations } from "../plugins/pdf-viewer/src/citations.ts";

const pdfPluginInfo: PluginInfo = {
	id: "pdf-viewer",
	origin: "core",
	enabled: true,
	status: "active",
	revision: "pdf-viewer-test-1",
	manifest: {
		apiVersion: 1,
		id: "pdf-viewer",
		name: "PDF Viewer",
		version: "0.1.0",
		minAppVersion: "0.8.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	},
};

async function createDomHarness(frontend: PluginFrontendModule, enabled = true) {
	const dom = parseHTML("<html><head></head><body><div id='test-root'></div></body></html>");
	const keys = [
		"window",
		"self",
		"document",
		"HTMLElement",
		"Element",
		"Node",
		"Event",
		"CustomEvent",
		"MouseEvent",
		"MutationObserver",
		"requestAnimationFrame",
		"cancelAnimationFrame",
		"IS_REACT_ACT_ENVIRONMENT",
	] as const;
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		MouseEvent: dom.window.MouseEvent ?? dom.window.Event,
		MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
	});
	const info: PluginInfo = { ...pdfPluginInfo, enabled, status: enabled ? "active" : "disabled" };
	window.__lhPluginWindow = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [info], directory: "/fixture/plugins" }),
		importModule: async () => frontend,
		pathname: () => "/chat/session-1",
		navigate() {},
	});
	const owner = window.__lhPluginWindow;
	const root = createRoot(document.querySelector("#test-root")!);
	const router = {
		bfcacheId: "fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push() {},
		replace() {},
		async prefetch() {},
	};
	const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });

	return {
		dom,
		owner,
		async render(children: ReactNode) {
			await act(async () => {
				root.render(
					<AppRouterContext.Provider value={router}>
						<PathnameContext.Provider value="/chat/session-1">
							<InteractionLayersProvider>
								<ServerEventsProvider connect={connect}>
									<PluginsProvider>{children}<PluginWidgets /></PluginsProvider>
								</ServerEventsProvider>
							</InteractionLayersProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>,
				);
			});
		},
		async close() {
			try {
				await act(async () => {
					root.unmount();
				});
				await owner.manager.dispose();
			} finally {
				for (const key of keys) {
					const descriptor = saved.get(key);
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else Reflect.deleteProperty(globalThis, key);
				}
			}
		},
	};
}

function SessionHostShell({
	children,
	onInsertCitation,
	onOpenSideQuestion,
}: {
	children: ReactNode;
	onInsertCitation?: (input: PluginSessionCitationInput) => boolean;
	onOpenSideQuestion?: (input: PluginSideQuestionInput) => boolean;
}) {
	const bodyRef = useRef<HTMLDivElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "session-1", bodyRef });
	useSurfaceSessionActions(target, {
		insertCitation: onInsertCitation,
		openSideQuestion: onOpenSideQuestion,
	});
	return (
		<PluginSessionContext.Provider value={{ sessionId: "session-1", surfaceTarget: target }}>
			<div ref={bodyRef} className="relative flex min-h-0 flex-1">
				<div data-testid="session-conversation">{children}</div>
				<SidePanelHost target={target} />
				<SurfaceRegion target={target} />
			</div>
		</PluginSessionContext.Provider>
	);
}

describe("pdf-viewer core plugin & host extension points", () => {
	it("registers pdf-viewer in core-plugins.json, stays disabled by default, and activates/cleans up cleanly", async () => {
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const catalog = JSON.parse(fs.readFileSync(path.join(repoRoot, "core-plugins.json"), "utf8")) as string[];
		assert.ok(catalog.includes("pdf-viewer"), "pdf-viewer is listed in core-plugins.json");

		const distDir = path.join(repoRoot, "plugins", "pdf-viewer", "dist");
		assert.ok(fs.existsSync(path.join(distDir, "manifest.json")), "built plugins/pdf-viewer/dist/manifest.json exists");
		assert.ok(fs.existsSync(path.join(distDir, "main.js")), "built plugins/pdf-viewer/dist/main.js exists");
		assert.ok(fs.existsSync(path.join(distDir, "backend.cjs")), "built plugins/pdf-viewer/dist/backend.cjs exists");
		assert.ok(fs.existsSync(path.join(distDir, "styles.css")), "built plugins/pdf-viewer/dist/styles.css exists");
		assert.ok(fs.existsSync(path.join(distDir, "assets", "pdf.worker.min.js")), "bundled pdf.worker.min.js exists");

		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdf-plugin-host-"));
		const coreDir = path.join(tmp, "core-plugins");
		const coreDataDir = path.join(tmp, "core-plugin-data");
		const communityDir = path.join(tmp, "plugins");
		fs.mkdirSync(path.join(coreDir, "pdf-viewer"), { recursive: true });
		fs.mkdirSync(communityDir, { recursive: true });
		fs.cpSync(distDir, path.join(coreDir, "pdf-viewer"), { recursive: true });

		const samplePdf = path.join(tmp, "sample.pdf");
		fs.writeFileSync(samplePdf, Buffer.from("%PDF-1.4\n%%EOF\n"));
		const otherSessionPdf = path.join(tmp, "other-session.pdf");
		fs.writeFileSync(otherSessionPdf, Buffer.from("%PDF-1.4\n%%EOF\n"));

		const host = createPluginHost({
			directory: communityDir,
			core: { directory: coreDir, dataDirectory: coreDataDir, ids: ["pdf-viewer"] },
			appVersion: "0.8.0",
			createServices() {
				return {
					learning: {
						directory: tmp,
						listSessions: () => [{ id: "session-1" }, { id: "session-2" }] as never,
						getSession: (id) =>
							id === "session-1"
								? ({
										id: "session-1",
										title: "PDF test",
										createdAt: "2026-12-03T00:00:00.000Z",
										updatedAt: "2026-12-03T00:00:00.000Z",
										version: 1,
										messages: [{ id: "m1", role: "user", content: [{ type: "text", text: `Read \`${samplePdf}\`` }], timestamp: 1 }],
									} as never)
								: id === "session-2"
									? ({
											id: "session-2",
											title: "Other session",
											createdAt: "2026-12-03T00:00:00.000Z",
											updatedAt: "2026-12-03T00:00:00.000Z",
											version: 1,
											messages: [{ id: "m2", role: "user", content: [{ type: "text", text: `Read \`${otherSessionPdf}\`` }], timestamp: 2 }],
										} as never)
									: null,
						graph: () => ({ nodes: [], edges: [], chains: [], checkpoints: [], coverage: [], sources: [], positions: {} } as never),
						readGraphFile: () => [] as never,
					},
					inference: {
						catalog: async () => ({ models: [] } as never),
						stream: () => ({ async *[Symbol.asyncIterator]() {} }),
						complete: async () => { throw new Error("not called"); },
					},
					agents: {} as never,
					workers: {} as never,
					createBackgroundTool: () => { throw new Error("not called"); },
				};
			},
		});

		try {
			await host.initialize();
			const initial = host.list().find((p) => p.id === "pdf-viewer");
			assert.ok(initial);
			assert.equal(initial.origin, "core");
			assert.equal(initial.enabled, false, "core plugin starts disabled by default");
			assert.equal(initial.status, "disabled");
			assert.equal(host.agentContributions({ chatId: "session-1", agent: "prober" }, []).instructions.length, 0);

			// Enable plugin -> backend activates, injects citation instructions, serves safe PDFs and annotations
			await host.setEnabled("pdf-viewer", true);
			const active = host.list().find((p) => p.id === "pdf-viewer");
			assert.equal(active?.status, "active");

			for (const agent of ["prober", "teacher", "practice", "side"] as const) {
				const contrib = host.agentContributions({ chatId: "session-1", agent }, []);
				assert.ok(
					contrib.instructions.some((text) => text.includes("#pdf-cite?")),
					`${agent} receives PDF citation instructions when enabled`,
				);
			}

			const sessionPdfs = (await host.call("pdf-viewer", "get-session-pdfs", { sessionId: "session-1" })) as {
				pdfs: Array<{ path: string; label: string }>;
			};
			assert.equal(sessionPdfs.pdfs.length, 1);
			assert.equal(sessionPdfs.pdfs[0]!.label, "sample.pdf");

			const mentionable = (await host.call("pdf-viewer", "list-mentionable-pdfs", { sessionId: "session-1" })) as {
				pdfs: Array<{ path: string; label: string }>;
			};
			assert.deepEqual(
				mentionable.pdfs.map((p) => p.label),
				["sample.pdf"],
				"@ mentions stay strictly scoped to the active session",
			);

			const pdfBytes = (await host.call("pdf-viewer", "read-pdf", { path: samplePdf })) as {
				base64: string;
				fileName: string;
			};
			assert.equal(pdfBytes.fileName, "sample.pdf");
			assert.equal(Buffer.from(pdfBytes.base64, "base64").toString("utf8"), "%PDF-1.4\n%%EOF\n");

			await host.call("pdf-viewer", "save-annotations", {
				documentKey: samplePdf,
				annotations: [{ id: "a1", pageNumber: 1, comment: "key theorem" }],
			});
			const loadedAnn = (await host.call("pdf-viewer", "get-annotations", { documentKey: samplePdf })) as {
				annotations: Array<{ id: string; comment: string }>;
			};
			assert.equal(loadedAnn.annotations.length, 1);
			assert.equal(loadedAnn.annotations[0]!.comment, "key theorem");

			// Disable plugin -> instructions are revoked cleanly
			await host.setEnabled("pdf-viewer", false);
			assert.equal(host.agentContributions({ chatId: "session-1", agent: "prober" }, []).instructions.length, 0);
		} finally {
			await host.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("keeps core UI untouched when disabled, and wires markdown links, file chips, and side panels when enabled", async () => {
		// 1. Disabled: no link pills, FilePathChip stays a plain span, no side panel
		const disabledHarness = await createDomHarness({ activate() {} }, false);
		try {
			await disabledHarness.render(
				<SessionHostShell>
					<FilePathChip path="/study/paper.pdf" />
					<MessageResponse>{"See [paper.pdf, p. 4](#pdf-cite?file=paper.pdf&page=4&quote=CARE: 95 datasets)."}</MessageResponse>
				</SessionHostShell>,
			);
			assert.equal(document.querySelector('[data-testid="pdf-citation-pill"]'), null);
			assert.equal(document.querySelector("button"), null, "FilePathChip stays non-interactive when plugin is disabled");
			assert.equal(document.querySelector("[data-plugin-side-panel]"), null);
		} finally {
			await disabledHarness.close();
		}

		// 2. Enabled: markdown preprocessor + link mount + file opener + openSidePanel + insertCitation + openSideQuestion all compose cleanly
		const openedFiles: string[] = [];
		const insertedCitations: PluginSessionCitationInput[] = [];
		const openedSideQuestions: PluginSideQuestionInput[] = [];
		const mountedLinks: PluginMarkdownLinkProps[] = [];
		const preprocessContexts: Array<PluginMarkdownLinkPreprocessContext | undefined> = [];
		let panelHandle: PluginWidgetHandle<PluginSidePanelProps> | undefined;
		let citationResult = false;
		let sideQuestionResult = false;
		const enabledHarness = await createDomHarness({
			activate(ctx) {
				ctx.registerMarkdownLink({
					hrefPrefix: "#pdf-cite?",
					preprocess: (md, context) => {
						preprocessContexts.push(context);
						return preprocessPdfCitations(md);
					},
					mount(container, link) {
						mountedLinks.push(link);
						const btn = container.ownerDocument.createElement("button");
						btn.type = "button";
						btn.setAttribute("data-testid", "pdf-citation-pill");
						btn.textContent = link.text;
						btn.addEventListener("click", () => {
							if (!link.surfaceTarget) return;
							const controller = new AbortController();
							panelHandle = ctx.ui.openSidePanel(
								link.surfaceTarget,
								{
									title: "PDF Viewer",
									content(panelEl) {
										panelEl.setAttribute("data-testid", "pdf-side-panel-content");
										panelEl.textContent = `Opened ${link.href}`;
									},
								},
								{ signal: controller.signal },
							);
							citationResult = ctx.ui.insertCitation(link.surfaceTarget, {
								text: "CARE: 95 datasets",
								sourceLabel: "paper.pdf, p. 4",
								sourcePath: "/study/paper.pdf",
								sourceRef: "#pdf-cite?file=paper.pdf&page=4",
							});
							sideQuestionResult = ctx.ui.openSideQuestion(link.surfaceTarget, {
								text: "CARE: 95 datasets",
								sourceLabel: "paper.pdf, p. 4",
								sourcePath: "/study/paper.pdf",
								sourceRef: "#pdf-cite?file=paper.pdf&page=4",
							});
						});
						container.appendChild(btn);
						return () => btn.remove();
					},
				});
				ctx.registerFileOpener({
					extensions: [".pdf"],
					label: "Open in PDF Viewer",
					open(fileCtx) {
						openedFiles.push(fileCtx.path);
					},
				});
			},
		}, true);

		try {
			await enabledHarness.render(
				<SessionHostShell
					onInsertCitation={(input) => {
						insertedCitations.push(input);
						return true;
					}}
					onOpenSideQuestion={(input) => {
						openedSideQuestions.push(input);
						return true;
					}}
				>
					<FilePathChip path="/study/paper.pdf" />
					<MessageResponse>{"See [paper.pdf, p. 4](#pdf-cite?file=paper.pdf&page=4&quote=CARE: 95 datasets)."}</MessageResponse>
				</SessionHostShell>,
			);

			const pill = document.querySelector<HTMLButtonElement>('[data-testid="pdf-citation-pill"]');
			assert.ok(pill, "unescaped #pdf-cite link preprocessed and mounted as an interactive button");
			assert.equal(mountedLinks.length, 1);
			assert.equal(mountedLinks[0]!.sessionId, "session-1");
			assert.ok(mountedLinks[0]!.surfaceTarget, "session surfaceTarget passed to link renderer");
			assert.ok(
				preprocessContexts.some((ctx) => ctx?.sessionId === "session-1"),
				"markdown preprocessor receives active sessionId context",
			);

			// Clicking the pill opens a non-covering side panel beside the conversation
			await act(async () => {
				pill.dispatchEvent(new enabledHarness.dom.window.Event("click", { bubbles: true }));
			});
			const panel = document.querySelector<HTMLElement>('[data-plugin-side-panel="pdf-viewer"]');
			assert.ok(panel, "side panel mounted beside the conversation");
			assert.ok(document.querySelector('[data-testid="plugin-side-panel-resize"]'), "host resize handle rendered");
			assert.equal(
				document.querySelector('[data-testid="session-conversation"]')?.hasAttribute("inert"),
				false,
				"side panel does not mark the conversation inert",
			);
			assert.equal(citationResult, true, "ctx.ui.insertCitation delegates to live session host");
			assert.equal(sideQuestionResult, true, "ctx.ui.openSideQuestion delegates to live session host");
			assert.equal(insertedCitations.length, 1);
			assert.equal(insertedCitations[0]!.sourceLabel, "paper.pdf, p. 4");
			assert.equal(openedSideQuestions.length, 1);
			assert.equal(openedSideQuestions[0]!.sourcePath, "/study/paper.pdf");

			// Clicking the PDF FilePathChip invokes the registered file opener
			const chipBtn = document.querySelector<HTMLButtonElement>('button[aria-label^="Open in PDF Viewer"]');
			assert.ok(chipBtn, "PDF FilePathChip upgraded to clickable button");
			await act(async () => {
				chipBtn.dispatchEvent(new enabledHarness.dom.window.Event("click", { bubbles: true }));
			});
			assert.deepEqual(openedFiles, ["/study/paper.pdf"]);

			// Disposing the handle removes the side panel cleanly
			await act(async () => {
				panelHandle?.dispose();
			});
			assert.equal(document.querySelector('[data-plugin-side-panel="pdf-viewer"]'), null);
		} finally {
			await enabledHarness.close();
		}
	});

	it("matches composer triggers safely and wires registerComposerCompleter with zero overhead when disabled", async () => {
		assert.deepEqual(findComposerCompletionMatch("@paper", 6, ["@"]), { trigger: "@", query: "paper", start: 0, end: 6 });
		assert.deepEqual(findComposerCompletionMatch("compare @deep learn", 19, ["@"]), { trigger: "@", query: "deep learn", start: 8, end: 19 });
		assert.equal(findComposerCompletionMatch("user@example.com", 16, ["@"]), null, "mid-word trigger ignored");
		assert.equal(findComposerCompletionMatch("`@paper.pdf", 11, ["@"]), null, "inside unclosed backtick ignored");
		assert.equal(findComposerCompletionMatch("line1\n@paper", 12, ["@"])?.start, 6);
		assert.equal(findComposerCompletionMatch("@ spaced", 8, ["@"]), null, "leading space after trigger ignored");

		function CompletionProbe({
			value,
			caret,
			onApplied,
		}: {
			value: string;
			caret: number;
			onApplied: (match: ComposerCompletionMatch, item: PluginComposerCompletionItem) => void;
		}) {
			const anchorRef = useRef<HTMLDivElement>(null);
			const completion = useComposerCompletion({
				anchorRef,
				value,
				caret,
				focused: true,
				onApply: onApplied,
			});
			return (
				<div
					ref={anchorRef}
					tabIndex={0}
					data-testid="completion-anchor"
					data-has-completers={String(completion.hasCompleters)}
					data-open={String(completion.open)}
				>
					{completion.menu}
				</div>
			);
		}

		// Disabled plugin -> no completers registered, no listbox
		const disabledHarness = await createDomHarness({ activate() {} }, false);
		try {
			await disabledHarness.render(
				<SessionHostShell>
					<CompletionProbe value="see @paper" caret={10} onApplied={() => {}} />
				</SessionHostShell>,
			);
			const probe = document.querySelector("[data-has-completers]");
			assert.equal(probe?.getAttribute("data-has-completers"), "false");
			assert.equal(document.querySelector('[role="listbox"]'), null);
		} finally {
			await disabledHarness.close();
		}

		// Enabled plugin -> completer receives query + sessionId and renders selectable option
		const seenQueries: Array<{ query: string; sessionId?: string }> = [];
		const applied: Array<{ match: ComposerCompletionMatch; item: PluginComposerCompletionItem }> = [];
		const enabledHarness = await createDomHarness({
			activate(ctx) {
				ctx.registerComposerCompleter({
					id: "pdf-mentions",
					trigger: "@",
					label: "PDF documents",
					items(q) {
						seenQueries.push({ query: q.query, sessionId: q.sessionId });
						return [
							{
								id: "/study/paper.pdf",
								label: "Attention Is All You Need",
								detail: "paper.pdf",
								insert: { kind: "filePath", path: "/study/paper.pdf" },
							},
						];
					},
				});
			},
		}, true);
		const focusedTargets: Element[] = [];
		const origFocus = enabledHarness.dom.window.HTMLElement.prototype.focus;
		enabledHarness.dom.window.HTMLElement.prototype.focus = function (this: Element, ...args: unknown[]) {
			focusedTargets.push(this);
			return origFocus?.apply(this, args as []);
		};
		try {
			await enabledHarness.render(
				<SessionHostShell>
					<CompletionProbe
						value="compare @att"
						caret={12}
						onApplied={(match, item) => applied.push({ match, item })}
					/>
				</SessionHostShell>,
			);
			// Flush async items() microtask
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
			});
			assert.ok(seenQueries.some((q) => q.query === "att" && q.sessionId === "session-1"));
			const option = document.querySelector<HTMLButtonElement>('[role="option"]');
			assert.ok(option, "composer completion option rendered");
			assert.equal(
				focusedTargets.some((el) => Boolean(el.closest('[data-testid="plugin-composer-completion-menu"]'))),
				false,
				"opening completion popup must never steal focus from the composer",
			);
			assert.match(option.textContent ?? "", /Attention Is All You Need/);
			await act(async () => {
				option.dispatchEvent(new enabledHarness.dom.window.Event("pointerdown", { bubbles: true }));
			});
			assert.equal(applied.length, 1);
			assert.deepEqual(applied[0]!.match, { trigger: "@", query: "att", start: 8, end: 12 });
			assert.deepEqual(applied[0]!.item.insert, { kind: "filePath", path: "/study/paper.pdf" });
		} finally {
			await enabledHarness.close();
		}
	});
});

// Keep buildCorePlugins imported so test verifies core build helper signature compatibility
assert.equal(typeof buildCorePlugins, "function");

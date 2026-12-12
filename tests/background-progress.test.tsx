import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { normalizeContext, type Api, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

import {
	deriveBuiltinJobProgress,
	deriveExtractionProgress,
	derivePluginWorkerProgress,
	formatLiveHint,
	formatProgressUnit,
	stageLabelsFor,
	type JobProgress,
	type JobRecord,
} from "../src/core/index.ts";
import { subscribe } from "../src/core/events.ts";
import {
	clearLiveJobProgress,
	createStreamProgressTracker,
	getLiveJobProgress,
	setLiveJobProgress,
} from "../src/agent/subagents/live-progress.ts";
import {
	configureWorkerRequestAdmission,
	createWorkerRequestScope,
	type WorkerAdmissionObserver,
} from "../src/agent/worker-request-admission.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { abortJob, listJobs } from "../src/server/jobs.ts";
import { PATHS } from "../config.ts";
import { ActivitySection, type ActivityFeed } from "../components/activity-dock.tsx";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { JobsContext } from "../components/jobs-context.ts";

(globalThis as { React?: typeof React }).React = React;

const NOW = Date.parse("2026-12-08T12:00:00.000Z");

describe("background progress pure derivations", () => {
	it("computes deterministic monotonic percentages for single and multi-chunk extractions", () => {
		const phases = ["queued", "extracting", "waiting", "auditing", "merging"] as const;
		const single = phases.map((p) => deriveExtractionProgress(p));
		assert.ok(single.every((p) => p.determinate && typeof p.percent === "number"));
		for (let i = 1; i < single.length; i++) {
			assert.ok(single[i]!.percent! > single[i - 1]!.percent!, `single chunk percent must advance at ${phases[i]}`);
		}
		assert.equal(single[0]!.stageIndex, 0);
		assert.equal(single[4]!.stageIndex, 4);
		assert.equal(single[4]!.stageCount, 5);

		const chunk1Extract = deriveExtractionProgress("extracting", { i: 1, n: 3 });
		const chunk2Extract = deriveExtractionProgress("extracting", { i: 2, n: 3 });
		const chunk3Merge = deriveExtractionProgress("merging", { i: 3, n: 3 });
		assert.deepEqual(chunk2Extract.unit, { kind: "chunks", current: 2, total: 3 });
		assert.ok(chunk1Extract.percent! < chunk2Extract.percent!);
		assert.ok(chunk2Extract.percent! < chunk3Merge.percent!);
		assert.ok(chunk3Merge.percent! >= 95 && chunk3Merge.percent! <= 99);

		// Live submit_findings bumps extracting progress slightly within the stage.
		const baseExtract = deriveExtractionProgress("extracting");
		const submittingExtract = deriveExtractionProgress("extracting", undefined, {
			state: "tool-calling",
			toolName: "submit_findings",
			chars: 2048,
			step: 1,
		});
		assert.ok(submittingExtract.percent! > baseExtract.percent!);
	});

	it("derives honest non-determinate stage progress for built-in and plugin agents", () => {
		const demoWriting = deriveBuiltinJobProgress("demo", "write_demo: 8.2 KB");
		assert.equal(demoWriting.determinate, false);
		assert.equal(demoWriting.percent, undefined);
		assert.equal(demoWriting.stageIndex, 0);
		assert.equal(demoWriting.stageCount, 3);

		const demoTesting = deriveBuiltinJobProgress("demo", "run_demo: 1 console error");
		assert.equal(demoTesting.stageIndex, 1);

		const demoClean = deriveBuiltinJobProgress("demo", "run_demo: clean");
		assert.equal(demoClean.stageIndex, 2);

		const visualScratch = deriveBuiltinJobProgress("visual", "render_svg: inspecting render");
		assert.equal(visualScratch.stageCount, 3);
		assert.equal(visualScratch.stageIndex, 1);

		const visualAnnotated = deriveBuiltinJobProgress("visual", "crop_page: 640×480 px", { hasImageOrPdf: true });
		assert.equal(visualAnnotated.stageCount, 4);
		assert.equal(visualAnnotated.stageIndex, 0);

		const pluginWithMax = derivePluginWorkerProgress("running", "tool: submit_result", 2, 5);
		assert.equal(pluginWithMax.determinate, false);
		assert.equal(pluginWithMax.stageIndex, 2);
		assert.deepEqual(pluginWithMax.unit, { kind: "turns", current: 2, total: 5 });

		assert.deepEqual(stageLabelsFor("job", "demo", 3), ["Writing", "Testing", "Finalizing"]);
	});

	it("formats units and live streaming hints cleanly", () => {
		assert.equal(formatProgressUnit({ kind: "pages", current: 4, total: 12 }), "4/12 pages");
		assert.equal(formatProgressUnit({ kind: "sources", current: 3 }), "3 sources");
		assert.equal(formatProgressUnit({ kind: "turns", current: 2, total: 6 }), "turn 2/6");

		assert.equal(formatLiveHint({ state: "queued", queuePosition: 2 }), "Waiting for worker slot (#2)…");
		assert.equal(formatLiveHint({ state: "thinking", chars: 1250 }), "Thinking (1.3k chars)…");
		assert.equal(
			formatLiveHint({ state: "tool-calling", toolName: "write_demo", chars: 6554 }),
			"Writing demo HTML (6.4 KB)…",
		);
		assert.equal(
			formatLiveHint({ state: "tool-running", toolName: "run_demo" }),
			"Running headless test…",
		);
	});
});

describe("live progress store and stream tracker", () => {
	it("translates AssistantMessageEvent deltas and admission transitions into live snapshots", () => {
		const seen: Array<{ state: string; toolName?: string; chars?: number; queuePosition?: number; immediate: boolean }> = [];
		const tracker = createStreamProgressTracker((live, immediate) => {
			seen.push({
				state: live.state,
				toolName: live.toolName,
				chars: live.chars,
				queuePosition: live.queuePosition,
				immediate,
			});
		});

		const basePartial = {
			role: "assistant",
			api: "fixture",
			provider: "fixture",
			model: "test",
			timestamp: 1,
			stopReason: "pending",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "toolCall", id: "tc1", name: "write_demo", arguments: {} }],
		} as unknown as AssistantMessage;

		tracker.onAdmission({ status: "queued", position: 3 });
		tracker.onAdmission({ status: "admitted" });
		tracker.onStreamEvent({ type: "start", partial: basePartial });
		tracker.onStreamEvent({ type: "thinking_start", contentIndex: 0, partial: basePartial });
		tracker.onStreamEvent({ type: "thinking_delta", contentIndex: 0, delta: "a".repeat(200), partial: basePartial });
		tracker.onStreamEvent({ type: "toolcall_start", contentIndex: 0, partial: basePartial });
		tracker.onStreamEvent({ type: "toolcall_delta", contentIndex: 0, delta: "<html>".repeat(50), partial: basePartial });
		tracker.onToolStart("run_demo");
		tracker.onStreamEvent({ type: "text_start", contentIndex: 0, partial: basePartial });
		tracker.onStreamEvent({ type: "text_delta", contentIndex: 0, delta: "Done!", partial: basePartial });

		assert.equal(seen[0]!.state, "queued");
		assert.equal(seen[0]!.queuePosition, 3);
		assert.equal(seen[0]!.immediate, true);

		const thinkingDelta = seen.find((e) => e.state === "thinking" && (e.chars ?? 0) >= 200);
		assert.ok(thinkingDelta, "accumulates thinking chars");
		assert.equal(thinkingDelta!.immediate, false);

		const toolDelta = seen.find((e) => e.state === "tool-calling" && e.toolName === "write_demo" && (e.chars ?? 0) >= 300);
		assert.ok(toolDelta, "tracks tool name and streamed argument size");

		const toolRun = seen.find((e) => e.state === "tool-running" && e.toolName === "run_demo");
		assert.ok(toolRun && toolRun.immediate === true);

		const writing = seen.find((e) => e.state === "writing" && (e.chars ?? 0) >= 5);
		assert.ok(writing);
	});

	it("throttles delta announcements and cleans up timers on clearLiveJobProgress", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		const events: string[] = [];
		const off = subscribe((event) => {
			if (event.type === "jobs-changed" && event.chatId === "chat-throttle") {
				events.push("jobs-changed");
			}
		});
		try {
			const base: JobProgress = {
				stageIndex: 0,
				stageCount: 3,
				stageKey: "writing",
				determinate: false,
				live: { state: "thinking", chars: 100, step: 1 },
			};
			setLiveJobProgress("job-throttle", "chat-throttle", base, { immediate: true, emitIntervalMs: 500 });
			assert.equal(events.length, 1);

			// Rapid deltas within the 500ms window collapse into one trailing emit.
			setLiveJobProgress("job-throttle", "chat-throttle", { ...base, live: { state: "thinking", chars: 200, step: 1 } }, { emitIntervalMs: 500 });
			setLiveJobProgress("job-throttle", "chat-throttle", { ...base, live: { state: "thinking", chars: 350, step: 1 } }, { emitIntervalMs: 500 });
			assert.equal(events.length, 1);
			assert.equal(getLiveJobProgress("job-throttle")?.live?.chars, 350);

			t.mock.timers.tick(500);
			assert.equal(events.length, 2);

			clearLiveJobProgress("job-throttle");
			assert.equal(getLiveJobProgress("job-throttle"), undefined);
		} finally {
			off();
			clearLiveJobProgress("job-throttle");
		}
	});
});

describe("worker admission queue observer", () => {
	const poolKey = Symbol.for("lh.worker-request-admission.pool.v1");
	const globals = globalThis as typeof globalThis & { [poolKey]?: { active: number; limit: number; queue: unknown[] } };
	let savedPool: (typeof globals)[typeof poolKey];

	afterEach(() => {
		globals[poolKey] = savedPool;
	});

	it("notifies queued position and subsequent admission without leaking permits", async () => {
		savedPool = globals[poolKey];
		delete globals[poolKey];
		configureWorkerRequestAdmission(() => 1);

		const model = { api: "fixture", provider: "fixture", id: "synthetic" } as unknown as Model<Api>;
		const ctx = normalizeContext({ messages: [] });
		const sources: AssistantMessageEventStream[] = [];
		const baseFn = () => {
			const s = new AssistantMessageEventStream();
			sources.push(s);
			return s;
		};
		const doneMessage: AssistantMessage = {
			role: "assistant",
			api: model.api,
			provider: model.provider,
			model: model.id,
			timestamp: 1,
			content: [],
			stopReason: "stop",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};

		const eventsA: Parameters<WorkerAdmissionObserver>[0][] = [];
		const eventsB: Parameters<WorkerAdmissionObserver>[0][] = [];
		const scopeA = createWorkerRequestScope(baseFn, undefined, (ev) => eventsA.push(ev));
		const scopeB = createWorkerRequestScope(baseFn, undefined, (ev) => eventsB.push(ev));

		const streamA = scopeA.streamFn(model, ctx);
		const streamB = scopeB.streamFn(model, ctx);
		const resA = streamA.result();
		const resB = streamB.result();
		await new Promise<void>((r) => setImmediate(r));

		assert.deepEqual(eventsA, [{ status: "admitted" }]);
		assert.deepEqual(eventsB, [{ status: "queued", position: 1 }]);

		sources[0]!.push({ type: "done", reason: "stop", message: doneMessage });
		sources[0]!.end();
		await new Promise<void>((r) => setImmediate(r));

		assert.deepEqual(eventsB, [{ status: "queued", position: 1 }, { status: "admitted" }]);
		sources[1]!.push({ type: "done", reason: "stop", message: doneMessage });
		sources[1]!.end();
		await Promise.all([resA, resB]);
		scopeA.close();
		scopeB.close();
		assert.equal(globals[poolKey]?.active ?? 0, 0);
		assert.equal(globals[poolKey]?.queue.length ?? 0, 0);
	});
});

describe("server listJobs & abortJob live progress integration", () => {
	it("merges ephemeral live progress into listJobs for running jobs without persisting it to disk, and clears on abort", () => {
		const chat = chatStore.createChat("progress integration chat");
		const job = jobStore.createJob({ kind: "pdf", chatId: chat.id, toolCallId: "tc_pdf_prog" });
		try {
			const liveProgress: JobProgress = {
				stageIndex: 1,
				stageCount: 3,
				stageKey: "reading",
				determinate: false,
				unit: { kind: "pages", current: 3, total: 10 },
				live: { state: "tool-running", toolName: "pdf_render", step: 2 },
			};
			setLiveJobProgress(job.id, chat.id, liveProgress, { immediate: true });

			const listed = listJobs(chat.id).find((j) => j.id === job.id);
			assert.deepEqual(listed?.progress, liveProgress);

			// Persisted JSON on disk stays clean (no ephemeral progress field).
			const onDisk = jobStore.getJob(job.id);
			assert.equal(onDisk?.progress, undefined);

			const outcome = abortJob(job.id);
			assert.equal(outcome.ok, true);
			assert.equal(getLiveJobProgress(job.id), undefined);
			assert.equal(listJobs(chat.id).find((j) => j.id === job.id)?.progress, undefined);
		} finally {
			clearLiveJobProgress(job.id);
			fs.rmSync(`${PATHS.chats}/${chat.id}.json`, { force: true });
			fs.rmSync(path.join(PATHS.data, "jobs", `${job.id}.json`), { force: true });
		}
	});
});

describe("progress bar rendering across sidebar and dispatch cards", () => {
	it("renders determinate extraction bars, staged job bars, and live hints in ActivitySection", () => {
		const feed: ActivityFeed = {
			jobs: [
				{
					id: "job-demo-1",
					kind: "demo",
					chatId: "c1",
					toolCallId: "t1",
					status: "running",
					activity: "building demo",
					createdAt: new Date(NOW - 12_000).toISOString(),
					updatedAt: new Date(NOW - 1_000).toISOString(),
					title: "Oscillator lesson",
					contextLimit: null,
					costUsd: null,
					progress: {
						stageIndex: 0,
						stageCount: 3,
						stageKey: "writing",
						determinate: false,
						live: { state: "tool-calling", toolName: "write_demo", chars: 6554, step: 1 },
					},
				},
				{
					id: "job-pdf-1",
					kind: "pdf",
					chatId: "c2",
					toolCallId: "t2",
					status: "running",
					activity: "pdf_render: 1-4 @150dpi",
					createdAt: new Date(NOW - 20_000).toISOString(),
					updatedAt: new Date(NOW - 1_000).toISOString(),
					title: "Signals notes",
					contextLimit: null,
					costUsd: null,
					progress: {
						stageIndex: 1,
						stageCount: 3,
						stageKey: "reading",
						determinate: false,
						unit: { kind: "pages", current: 4, total: 12 },
						live: { state: "tool-running", toolName: "pdf_render", step: 2 },
					},
				},
			],
			extractions: [
				{
					id: "c3#2",
					chatId: "c3",
					part: { i: 2, n: 3 },
					title: "Notes · 2/3",
					phase: "auditing",
					startedAt: NOW - 30_000,
					progress: deriveExtractionProgress("auditing", { i: 2, n: 3 }, { state: "thinking", chars: 1200, step: 1 }),
				},
			],
		};

		const html = renderToStaticMarkup(<ActivitySection feed={feed} />);
		assert.match(html, /data-progress-mode="determinate"/);
		assert.match(html, /data-progress-mode="staged"/);
		assert.match(html, /Writing demo HTML \(6\.4 KB\)…/);
		assert.match(html, /4\/12 pages/);
		assert.match(html, /Auditing · Thinking \(1\.2k chars\)…/);
		assert.match(html, /58%/);
	});

	it("renders expanded stage stepper inside ActivitySection detail panel", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = {
			window: dom.window,
			self: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			MutationObserver: dom.window.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, globals);
		const root = createRoot(dom.document.querySelector("#root")!);
		try {
			const feed: ActivityFeed = {
				jobs: [],
				extractions: [
					{
						id: "cx",
						chatId: "cx",
						title: "Linear Algebra",
						phase: "auditing",
						startedAt: NOW - 10_000,
						progress: deriveExtractionProgress("auditing"),
					},
				],
			};
			await act(async () => {
				root.render(<ActivitySection feed={feed} />);
			});
			const face = dom.document.querySelector("button[aria-expanded]")!;
			await act(async () => {
				face.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			});
			const stepper = dom.document.querySelector("[data-testid='activity-stage-stepper']");
			assert.ok(stepper, "expanded detail shows stage stepper");
			assert.match(stepper!.textContent!, /Queued/);
			assert.match(stepper!.textContent!, /Auditing/);
			assert.match(stepper!.textContent!, /Merging/);
		} finally {
			await act(async () => root.unmount());
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});

	it("renders staged progress bar, stage labels, PDF pages, and live hints in DispatchCard", () => {
		const pendingHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[]}>
				<DispatchCard toolCallId="tc-pending" kind="demo" />
			</JobsContext.Provider>,
		);
		assert.match(pendingHtml, /data-testid="background-progress"/);
		assert.match(pendingHtml, /data-testid="dispatch-pending"/);

		const runningJob: JobRecord = {
			id: "job-card-1",
			kind: "pdf",
			chatId: "chat-1",
			toolCallId: "tc-pdf",
			status: "running",
			activity: "pdf_render: 1-5 @150dpi",
			createdAt: new Date(NOW - 5_000).toISOString(),
			updatedAt: new Date(NOW - 1_000).toISOString(),
			progress: {
				stageIndex: 1,
				stageCount: 3,
				stageKey: "reading",
				determinate: false,
				unit: { kind: "pages", current: 5, total: 20 },
				live: { state: "tool-running", toolName: "pdf_render", step: 2 },
			},
		};
		const runningHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[runningJob]}>
				<DispatchCard toolCallId="tc-pdf" kind="pdf" />
			</JobsContext.Provider>,
		);
		assert.match(runningHtml, /data-testid="background-progress-stages"/);
		assert.match(runningHtml, /Triaging/);
		assert.match(runningHtml, /Reading/);
		assert.match(runningHtml, /Summarizing/);
		assert.match(runningHtml, /5\/20 pages/);
		assert.match(runningHtml, /Rendering PDF pages…/);
		assert.match(runningHtml, /pdf_render: 1-5 @150dpi/);
	});
});

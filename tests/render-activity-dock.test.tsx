import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ActivitySection, formatElapsed, toBlobs, type ActivityFeed, type FeedExtraction } from "../components/activity-dock.tsx";
import { formatTokens, formatUsd } from "../components/usage-format.ts";
import { jobCost } from "../src/server/pricing.ts";

// The section's pure layer: folds, formatting, and blob order — then the SSR
// render (blobs, "—" doctrine, the abort affordance, the always-present
// header — the sidebar's background-agents strip).

const NOW = Date.parse("2026-09-09T12:00:00Z");

/** A full CallUsage (its fields are undefined-valued, not optional). */
function step(inputTokens: number, outputTokens: number) {
	return { inputTokens, outputTokens, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined };
}

function job(over: Partial<ActivityFeed["jobs"][number]> = {}): ActivityFeed["jobs"][number] {
	return {
		id: "job-1",
		kind: "research",
		chatId: "c1",
		toolCallId: "t1",
		status: "running",
		activity: 'web_search: "sigma.js v3"',
		createdAt: new Date(NOW - 45_000).toISOString(),
		updatedAt: new Date(NOW - 1000).toISOString(),
		title: "Limits lesson",
		contextLimit: null,
		costUsd: jobCost({ usage: over.usage }),
		...over,
	};
}

describe("activity dock pure layer", () => {
	it("merges jobs + extractions oldest-first (the stable blob order)", () => {
		const feed: ActivityFeed = {
			jobs: [job({ id: "new", createdAt: new Date(NOW - 10_000).toISOString() })],
			extractions: [{ id: "cx", chatId: "cx", title: "Old lesson", phase: "auditing", startedAt: NOW - 100_000 }],
		};
		const blobs = toBlobs(feed);
		assert.equal(blobs.length, 2);
		const first = blobs[0]!;
		assert.equal(first.id, "cx"); // extraction started first
		assert.equal(first.process, "extraction");
		assert.equal(first.phase, "auditing");
		assert.equal(blobs[1]!.id, "new");
	});

	it("standalone plugin workers share native row accounting without inventing a session identity", () => {
		const feed: ActivityFeed = { jobs: [], extractions: [], pluginWorkers: [{
			id: "my-plugin:task-1", taskId: "task-1", pluginId: "my-plugin", definitionId: "analyzer",
			status: "running", title: "My plugin · analyzer", model: { provider: "offline", id: "fixture" },
			createdAt: new Date(NOW - 10_000).toISOString(), updatedAt: new Date(NOW).toISOString(),
			activity: "tool: inspect", costUsd: 0.004, contextLimit: 10_000,
			usage: { model: "offline:fixture", inputTokens: 8000, outputTokens: 500, cacheReadTokens: 4000,
				cacheWriteTokens: 0, reasoningTokens: undefined, steps: 3,
				lastStep: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 200, cacheWriteTokens: 20, reasoningTokens: undefined } },
		}] };
		const blob = toBlobs(feed)[0]!;
		assert.equal(blob.process, "plugin-worker");
		assert.equal(blob.chatId, undefined);
		assert.equal(blob.cost, 0.004);
		assert.equal(blob.model, "offline:fixture");
		assert.equal(blob.steps, 3);
		assert.deepEqual(blob.context, { used: 330, limit: 10_000 }, "last step, including cache buckets, not cumulative usage");
		const html = renderToStaticMarkup(<ActivitySection feed={feed} />);
		assert.match(html, /data-testid="activity-blob-plugin-worker"/);
		assert.match(html, /data-activity-id="my-plugin:task-1"/);
		assert.match(html, /My plugin · analyzer/);
		assert.match(html, /tool: inspect/);
		assert.match(html, /data-testid="activity-abort"/);
	});

	it("per-chunk jobs (owner, 2026-09-28): one source, N rows — unique ids (React keys), one chatId, part-suffixed titles", () => {
		const rows = [
			{ id: "src_a#1", chatId: "src_a", part: { i: 1, n: 2 }, title: "notes.md · 1/2", phase: "extracting", startedAt: NOW - 1000 },
			{ id: "src_a#2", chatId: "src_a", part: { i: 2, n: 2 }, title: "notes.md · 2/2", phase: "queued", startedAt: NOW - 500 },
		] as FeedExtraction[];
		const blobs = toBlobs({ jobs: [], extractions: rows });
		assert.equal(blobs.length, 2, "one blob per chunk job");
		assert.deepEqual(blobs.map((b) => b.id), ["src_a#1", "src_a#2"], "unique row ids — no duplicate React keys");
		assert.ok(blobs.every((b) => b.chatId === "src_a"), "abort identity stays source-scoped");
	});

	it("uses the server's Pi price projection; absent pricing is null, never zero", () => {
		const priced = job({
			usage: {
				model: "openrouter:z-ai/glm-5.3-flash",
				inputTokens: 10_000,
				outputTokens: 1000,
				cacheReadTokens: 5000,
				cacheWriteTokens: 0,
				reasoningTokens: 0,
				steps: 2,
			},
		});
		const blob = toBlobs({ jobs: [priced], extractions: [] })[0]!;
		// Pi-normalized fresh input is priced directly, never reduced by reads.
		// pi-ai 1.10.0 glm-5.3-flash: 0.105/0.34/0.02 per 1M → 0.00105 + 0.00034 + 0.00010 = 0.00149
		assert.equal(blob.cost, 0.00149);
		const missingProjection = toBlobs({ jobs: [{ ...priced, costUsd: undefined }], extractions: [] })[0]!;
		assert.equal(missingProjection.cost, null, "the browser must not invent a fallback price");
		const absent = toBlobs({ jobs: [job()], extractions: [] })[0]!;
		assert.equal(absent.cost, null);
	});

	it("a key-refused job reads as info — 'needs a provider key' (zero-keys wave, 66dbea9)", () => {
		const refused = job({
			status: "error",
			activity: "failed",
			// the runner composes the envelope's error verbatim (invariant tail)
			error: "No OpenRouter key is set — add one in Settings → Providers",
		});
		const blob = toBlobs({ jobs: [refused], extractions: [] })[0]!;
		assert.equal(blob.activity, "needs a provider key");
	});

	it("a models-refused job reads as info — 'needs model setup', not 'failed' (BYOK, 2026-09-22)", () => {
		const refused = job({
			status: "error",
			activity: "failed",
			error: "No model configured — set up your models first (missing: vision)",
		});
		const blob = toBlobs({ jobs: [refused], extractions: [] })[0]!;
		assert.equal(blob.activity, "needs model setup");
		// A real failure keeps the runner's honest wording.
		const crashed = job({ status: "error", activity: "failed", error: "FAILED: headless crashed" });
		const real = toBlobs({ jobs: [crashed], extractions: [] })[0]!;
		assert.equal(real.activity, "failed");
	});

	it("context line = LAST step's tokens vs the model limit, never a cumulative sum", () => {
		const base = {
			model: "openrouter:z-ai/glm-5.3-flash",
			inputTokens: 400_000, // running total (much bigger — must NOT feed the line)
			outputTokens: 8_000,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			steps: 5,
		};
		const withLast = job({
			usage: { ...base, lastStep: step(90_000, 2_000) },
			// The amendment (owner 2026-09-23): the limit is the server's
			// live-catalog join riding the feed — the dock never resolves it.
			contextLimit: 131_072,
		});
		const blob = toBlobs({ jobs: [withLast], extractions: [] })[0]!;
		assert.equal(blob.context?.used, 92_000);
		assert.equal(blob.context?.limit, 131_072);
		// No lastStep yet (capture pending) → "—", even though usage exists.
		const stripped = toBlobs({ jobs: [job({ usage: { ...base } })], extractions: [] })[0]!;
		assert.equal(stripped.context, null);
		// Model missing from the live catalog (historical session,
		// package update) → the feed carries null → no context line.
		const uncatalogued = toBlobs({
			jobs: [job({ usage: { ...base, model: "nope/unknown", lastStep: step(5, 5), } })],
			extractions: [],
		})[0]!;
		assert.equal(uncatalogued.context, null);
		// The numerator is the same cache-inclusive fold the session meter
		// uses (context-meter audit, owner 2026-09-23): provider "input"
		// EXCLUDES cacheRead/cacheWrite, so input+output alone reads wildly
		// low on cache-heavy jobs — 10k+0.5k+120k+30k = 160.5k, not 10.5k.
		const cached = toBlobs({
			jobs: [
				job({
					usage: {
						...base,
						lastStep: {
							inputTokens: 10_000,
							outputTokens: 500,
							cacheReadTokens: 120_000,
							cacheWriteTokens: 30_000,
							reasoningTokens: undefined,
						},
					},
					contextLimit: 200_000,
				}),
			],
			extractions: [],
		})[0]!;
		assert.equal(cached.context?.used, 160_500);
		assert.equal(cached.context?.limit, 200_000);
	});

	it("extraction blobs carry no money/context (—, the doctrine)", () => {
		const blob = toBlobs({
			jobs: [],
			extractions: [{ id: "cx", chatId: "cx", title: "T", phase: "extracting", startedAt: NOW }],
		})[0]!;
		assert.equal(blob.cost, null);
		assert.equal(blob.context, null);
	});

	it("formatElapsed ticks compactly", () => {
		assert.equal(formatElapsed(45_000), "45s");
		assert.equal(formatElapsed(184_000), "3m 04s");
		assert.equal(formatElapsed(4_320_000), "1h 12m");
	});

	it("formatUsd keeps four decimals under $1, two above", () => {
		assert.equal(formatUsd(0.0014), "$0.0014");
		assert.equal(formatUsd(1.5), "$1.50");
	});

	it("formatTokens trims (never 38.0k)", () => {
		assert.equal(formatTokens(38_000), "38k");
		assert.equal(formatTokens(1_234_567), "1.2M");
		assert.equal(formatTokens(950), "950");
	});
});

describe("activity section render", () => {
	it("renders the ALWAYS-PRESENT header when idle — empty means empty, nothing hides", () => {
		const html = renderToStaticMarkup(<ActivitySection feed={{ jobs: [], extractions: [] }} />);
		assert.match(html, /data-testid="activity-section"/);
		assert.match(html, /Background agents/);
		assert.doesNotMatch(html, /activity-blob-(job|extraction)/, "no rows while idle");
		assert.doesNotMatch(html, /activity-total-cost/, "the cost span is population, not decoration");
	});

	it("renders one blob per running process with cost, elapsed, and the abort affordance", () => {
		const html = renderToStaticMarkup(
			<ActivitySection
				feed={{
					jobs: [job({ id: "j1", kind: "demo", activity: "building sandbox…", title: "Chain-rule demo" })],
					extractions: [{ id: "cx", chatId: "cx", title: "Old lesson", phase: "merging", startedAt: NOW - 60_000 }],
				}}
			/>,
		);
		assert.match(html, /data-testid="activity-section"/);
		assert.match(html, /data-testid="activity-blob-job"/);
		assert.match(html, /data-testid="activity-blob-extraction"/);
		assert.match(html, /Chain-rule demo/);
		assert.match(html, /building sandbox…/);
		assert.match(html, /Extraction — merging/);
		// Unpriced job → "—", never $0.0000 (doctrine); both blobs show it.
		assert.match(html, /activity-blob-cost[^>]*>—</);
		assert.match(html, /data-testid="activity-abort"/, "END on the blob face, popover-independent");
		assert.match(html, /\bEnd\b/, "the explicit END button");
		assert.match(html, /Background agents/);
		// Total cost: nothing priced → "—" in the header.
		assert.match(html, /activity-total-cost[^>]*>—</);
		// Truncation-reveals KEEP native title (tooltip wave mechanism rule):
		// the truncated activity + title spans carry title= — a styled
		// tooltip adds nothing over an ellipsis reveal.
		assert.match(html, /title="building sandbox…"/);
	});


	it("shows total running cost when jobs are priced", () => {
		const usage = {
			model: "openrouter:z-ai/glm-5.3-flash",
			inputTokens: 10_000,
			outputTokens: 1000,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			steps: 1,
		};
		const html = renderToStaticMarkup(
			<ActivitySection
				feed={{
					jobs: [
						job({ id: "a", usage }),
						job({ id: "b", usage, createdAt: new Date(NOW - 20_000).toISOString() }),
					],
					extractions: [],
				}}
			/>,
		);
		// two identical priced jobs → 2 × $0.00139 = $0.00278 → $0.0028 total
		// (pi-ai 1.10.0 glm-5.3-flash: 0.105/0.34 per 1M)
		assert.match(html, /activity-total-cost[^>]*>\$0\.0028</);
	});

	it("expanded card: END stays on the face row, the title isn't repeated (#450)", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		const root = createRoot(dom.document.querySelector("#root")!);
		try {
			const feed = { jobs: [job({ kind: "pdf", title: "STA301", activity: "pdf_render: 1-5 @150dpi" })], extractions: [] };
			await act(async () => { root.render(<ActivitySection feed={feed} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			const detail = dom.document.querySelector("[data-testid='activity-blob-detail']")!;
			assert.ok(detail, "the card expanded");
			// The END button is positioned against the face row only, so it
			// can't drift down onto the detail rows when the card grows.
			const abort = dom.document.querySelector("[data-testid='activity-abort']")!;
			assert.equal(abort.parentElement, face.parentElement);
			assert.equal(detail.contains(face.parentElement!), false);
			assert.match(face.parentElement!.className, /\brelative\b/);
			// The face already shows the title (with its title= reveal); the
			// detail keeps only the full, wrapped activity line.
			assert.doesNotMatch(detail.textContent!, /STA301/);
			assert.match(detail.textContent!, /pdf_render: 1-5 @150dpi/);
			assert.equal(face.querySelector("[title='STA301']")?.textContent, "STA301");
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
		}
	});

	const stopCases: { label: string; feed: ActivityFeed; request: { kind: string; id: string } }[] = [
		{ label: "job", feed: { jobs: [job({ id: "pdf-job", kind: "pdf" })], extractions: [] }, request: { kind: "job", id: "pdf-job" } },
		{ label: "plugin worker", feed: { jobs: [], extractions: [], pluginWorkers: [{
			id: "fixture-plugin:task-1", taskId: "task-1", pluginId: "fixture-plugin", definitionId: "worker",
			status: "running", title: "Fixture worker", createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(),
			model: { provider: "offline", id: "fixture" }, costUsd: null, contextLimit: null,
		}] }, request: { kind: "plugin-worker", id: "fixture-plugin:task-1" } },
		{ label: "extraction chunk", feed: { jobs: [], extractions: [{
			id: "source-1#2", chatId: "source-1", part: { i: 2, n: 3 }, title: "Notes · 2/3", phase: "extracting", startedAt: NOW,
		}] }, request: { kind: "extraction", id: "source-1" } },
	];
	for (const { label, feed, request } of stopCases) it(`expanded ${label}: stop targets its process without toggling detail`, async (t) => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		const calls: unknown[] = [];
		let finish!: (response: Response) => void;
		const pending = new Promise<Response>(resolve => { finish = resolve; });
		t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(url, "/api/activity/abort");
			assert.equal(init?.method, "POST");
			calls.push(JSON.parse(String(init?.body)));
			return pending;
		});
		const root = createRoot(dom.document.querySelector("#root")!);
		try {
			await act(async () => { root.render(<ActivitySection feed={feed} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			const stop = dom.document.querySelector("[data-testid='activity-abort']")!;
			assert.equal(face.contains(stop), false, "stop is a sibling control, never a nested button");
			assert.equal(stop.getAttribute("type"), "button");
			assert.match(stop.getAttribute("aria-label")!, /^End /);
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.equal(face.getAttribute("aria-expanded"), "true");
			await act(async () => { stop.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.deepEqual(calls, [request]);
			assert.equal(face.getAttribute("aria-expanded"), "true", "stop must not collapse the disclosure");
			assert.equal(stop.hasAttribute("disabled"), true, "pending cancellation disables duplicate clicks");
			assert.match(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Stopping…/);
			await act(async () => { finish(Response.json({ ok: true })); });
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [] }} />); });
			assert.equal(dom.document.querySelector("[data-testid='activity-abort']"), null, "settled feed removes the control");
		} finally {
			finish(Response.json({ ok: true }));
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
		}
	});

	const retryFailures: { label: string; fail: () => Response }[] = [
		{ label: "500 response", fail: () => new Response(null, { status: 500 }) },
		{ label: "network error", fail: () => { throw new TypeError("network down"); } },
	];
	for (const { label, fail } of retryFailures) it(`failed abort (${label}) keeps Stop enabled and retries on second click`, async (t) => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		const calls: unknown[] = [];
		let finishRetry!: (response: Response) => void;
		const retryPending = new Promise<Response>(resolve => { finishRetry = resolve; });
		t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(url, "/api/activity/abort");
			assert.equal(init?.method, "POST");
			calls.push(JSON.parse(String(init?.body)));
			return calls.length === 1 ? fail() : retryPending;
		});
		const root = createRoot(dom.document.querySelector("#root")!);
		try {
			const feed: ActivityFeed = { jobs: [job({ id: "retry-job", kind: "research" })], extractions: [] };
			await act(async () => { root.render(<ActivitySection feed={feed} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			const stop = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });

			await act(async () => {
				stop.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				await Promise.resolve();
			});
			assert.deepEqual(calls, [{ kind: "job", id: "retry-job" }]);
			assert.equal(stop.disabled, false, "failed abort must leave Stop enabled for retry");
			assert.equal(stop.hasAttribute("disabled"), false);
			assert.equal(stop.getAttribute("title"), "Abort failed — try again");
			assert.match(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Abort failed — try again/);

			await act(async () => {
				stop.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				await Promise.resolve();
			});
			assert.deepEqual(calls, [{ kind: "job", id: "retry-job" }, { kind: "job", id: "retry-job" }]);
			assert.equal(stop.disabled, true, "retry disables Stop while in-flight");
			assert.equal(stop.getAttribute("title"), "End this background process");
			const retryDetail = dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!;
			assert.match(retryDetail, /Stopping…/);
			assert.doesNotMatch(retryDetail, /Abort failed/);
			await act(async () => { finishRetry(Response.json({ ok: true })); });
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [] }} />); });
			assert.equal(dom.document.querySelector("[data-testid='activity-abort']"), null);
		} finally {
			finishRetry(Response.json({ ok: true }));
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
		}
	});

	const reusedExtractions: { label: string; run: (startedAt: number) => FeedExtraction }[] = [
		{ label: "extraction", run: (startedAt) => ({ id: "chat_1", chatId: "chat_1", title: "Calculus", phase: "extracting", startedAt }) },
		{ label: "chunked extraction", run: (startedAt) => ({ id: "chat_1#1", chatId: "chat_1", part: { i: 1, n: 2 }, title: "Calculus · 1/2", phase: "extracting", startedAt }) },
	];
	for (const { label, run } of reusedExtractions) it(`aborting ${label} does not leak stale state to subsequent runs with the same id`, async (t) => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		const calls: unknown[] = [];
		t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
			assert.equal(url, "/api/activity/abort");
			assert.equal(init?.method, "POST");
			calls.push(JSON.parse(String(init?.body)));
			return Response.json({ ok: true });
		});
		const root = createRoot(dom.document.querySelector("#root")!);
		try {
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [run(NOW)] }} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			const stop1 = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			await act(async () => { stop1.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.deepEqual(calls, [{ kind: "extraction", id: "chat_1" }]);
			assert.equal(stop1.disabled, true);
			assert.match(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Stopping…/);

			// New run with a later startedAt (even without an empty gap) must start clean.
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [run(NOW + 10_000)] }} />); });
			const stop2 = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			const detail2 = dom.document.querySelector("[data-testid='activity-blob-detail']")!;
			assert.ok(detail2);
			assert.equal(stop2.disabled, false, "new extraction run with same id must start enabled");
			assert.equal(stop2.hasAttribute("disabled"), false);
			assert.equal(stop2.getAttribute("title"), "End this background process");
			assert.doesNotMatch(detail2.textContent!, /Stopping…|Abort failed/);

			// Disappearing from the feed prunes abort state even if the same id + startedAt reappears.
			await act(async () => { stop2.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.equal(calls.length, 2);
			assert.equal(stop2.disabled, true);
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [] }} />); });
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [run(NOW + 10_000)] }} />); });
			const stop3 = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			const detail3 = dom.document.querySelector("[data-testid='activity-blob-detail']")!;
			assert.ok(detail3);
			assert.equal(stop3.disabled, false, "pruned run reappearing after disappearance must start enabled");
			assert.equal(stop3.hasAttribute("disabled"), false);
			assert.equal(stop3.getAttribute("title"), "End this background process");
			assert.doesNotMatch(detail3.textContent!, /Stopping…|Abort failed/);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
		}
	});

	it("late abort failure after a process leaves the feed does not strand failed state", async (t) => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		let finishAbort!: (response: Response) => void;
		const pending = new Promise<Response>(resolve => { finishAbort = resolve; });
		t.mock.method(globalThis, "fetch", async () => pending);
		const root = createRoot(dom.document.querySelector("#root")!);
		const run: FeedExtraction = { id: "chat_1", chatId: "chat_1", title: "Calculus", phase: "extracting", startedAt: NOW };
		try {
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [run] }} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			const stop = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			await act(async () => { stop.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.equal(stop.disabled, true);

			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [] }} />); });
			await act(async () => {
				finishAbort(new Response(null, { status: 500 }));
				await Promise.resolve();
			});

			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [run] }} />); });
			const nextStop = dom.document.querySelector("[data-testid='activity-abort']") as HTMLButtonElement;
			const detail = dom.document.querySelector("[data-testid='activity-blob-detail']")!;
			assert.ok(detail);
			assert.equal(nextStop.disabled, false);
			assert.equal(nextStop.hasAttribute("disabled"), false);
			assert.equal(nextStop.getAttribute("title"), "End this background process");
			assert.doesNotMatch(detail.textContent!, /Stopping…|Abort failed/);
		} finally {
			finishAbort(Response.json({ ok: true }));
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
		}
	});
});

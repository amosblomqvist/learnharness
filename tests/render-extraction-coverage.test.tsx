import React from "react";
(globalThis as Record<string, unknown>).React = React;

import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	CoverageMenuBody,
	CoverageRingDetail,
	CoverageRingGlyph,
	fetchGraphRead,
	ringFill,
	type SessionCoverage,
} from "../components/extraction-coverage.tsx";

/**
 * The extraction-coverage surfaces (extraction-UX redesign, owner-locked
 * dispatch 2026-09-24): the sidebar context-menu block (numbers + the
 * manual Extract affordance) and the chat top bar's ring meter. The pure
 * folds and the presentational bodies are pinned here. The ring's live
 * chains (popover-open read, Extract now, the 2s running poll) and the
 * menu block's Extract chain mount in coverage-ring-extract.test.tsx; the
 * turn-settle bump and the settings signal have no live test.
 */

function coverage(over: Partial<SessionCoverage> = {}): SessionCoverage {
	return {
		totalMessages: 12,
		coveredCount: 7,
		uncoveredCount: 5,
		coveredTokens: 30_000,
		uncoveredTokens: 2_048,
		running: false,
		lastFoldedAt: null,
		...over,
	};
}

describe("fetchGraphRead — one truth with the extraction trigger (2026-10-02)", () => {
	// The meter's denominator MUST be the number the server's
	// effectiveSettings gate waits for. The old hand-rolled fallback
	// read the raw delta and guessed `?? 4096` — a stale pre-setting-era
	// constant — so an unset budget filled the ring at half the truth
	// (owner repro: 6k shown full, extraction correctly silent at the then-
	// factory 8192). The 2026-10-13 ruling restored the factory to 4096 (more
	// frequent graph updates); the LAW is unchanged — the denominator is the
	// factory the same core resolver serves, never a hand-rolled constant.
	const stub = (payload: unknown, ok = true) => {
		const real = globalThis.fetch;
		globalThis.fetch = (async () =>
				new Response(JSON.stringify(payload), { status: ok ? 200 : 500 })) as typeof fetch;
		return () => {
			globalThis.fetch = real;
		};
	};

	it("an absent graph section denominates at the factory 4096 — never a hand-rolled constant, never a missing ring", async () => {
		const restore = stub({ settings: { version: 1 } });
		const read = await fetchGraphRead();
		restore();
		assert.deepEqual(read, { enabled: true, chunkTokens: 4096 });
	});

	it("the owner repro shape — graph section present, budget never written — is the factory", async () => {
		const restore = stub({ settings: { version: 1, graph: { enabled: true } } });
		const read = await fetchGraphRead();
		restore();
		assert.equal(read?.chunkTokens, 4096, "the record lacks the key: factory, not a stale constant");
	});

	it("first boot (settings null) resolves factory — the ring shows, at the true budget", async () => {
		const restore = stub({ settings: null });
		const read = await fetchGraphRead();
		restore();
		assert.deepEqual(read, { enabled: true, chunkTokens: 4096 });
	});

	it("a custom budget rides through verbatim", async () => {
		const restore = stub({ settings: { version: 1, graph: { enabled: true, extractionChunkTokens: 2000 } } });
		const read = await fetchGraphRead();
		restore();
		assert.equal(read?.chunkTokens, 2000);
	});

	it("fetch failure → null → no ring", async () => {
		const restore = stub({}, false);
		const read = await fetchGraphRead();
		restore();
		assert.equal(read, null);
	});
});

describe("ringFill (the donut's fold, pure)", () => {
	it("fills uncovered/chunk, clamped to [0,1]", () => {
		assert.equal(ringFill(0, 4096), 0);
		assert.equal(ringFill(2048, 4096), 0.5);
		assert.equal(ringFill(4096, 4096), 1);
		assert.equal(ringFill(999_999, 4096), 1, "past the threshold reads full, never >1");
	});

	it("a non-positive threshold reads zero (never NaN, never a fake full)", () => {
		assert.equal(ringFill(2048, 0), 0);
		assert.equal(ringFill(2048, -5), 0);
	});
});

describe("CoverageMenuBody — the context-menu block", () => {
	it("renders the uncovered numbers + the Extract affordance", () => {
		const html = renderToStaticMarkup(
			<CoverageMenuBody coverage={coverage()} extracting={false} onExtract={() => {}} />,
		);
		assert.ok(html.includes('data-testid="ctx-coverage"'), "the block carries its testid");
		assert.match(html, /2k tok uncovered/, "the unit is typed out — tok (owner refinement round)");
		assert.match(html, /5 messages unextracted/);
		assert.ok(html.includes('data-testid="ctx-extract"'), "the Extract affordance");
		assert.ok(!html.includes('disabled=""'), "an uncovered session can extract (the disabled: utilities alone don't count)");
	});

	it("fully extracted: the quiet line, Extract disabled (never a fake run)", () => {
		const html = renderToStaticMarkup(
			<CoverageMenuBody
				coverage={coverage({ uncoveredTokens: 0, uncoveredCount: 0 })}
				extracting={false}
				onExtract={() => {}}
			/>,
		);
		assert.match(html, /fully extracted/);
		assert.ok(html.includes("disabled"), "nothing to run — the button rests");
	});

	it("running: the pulse line + 'Running', not the numbers (motion is the state)", () => {
		const html = renderToStaticMarkup(
			<CoverageMenuBody coverage={coverage({ running: true })} extracting={false} onExtract={() => {}} />,
		);
		assert.ok(html.includes('data-testid="ctx-coverage-running"'));
		assert.match(html, /extracting…/);
		assert.ok(html.includes(">Running</button>"), "the affordance reads Running while in flight");
		assert.ok(html.includes("disabled"), "no double-fire");
	});

	it("optimistic (click-pending, server not yet saying running): same running shape", () => {
		const html = renderToStaticMarkup(
			<CoverageMenuBody coverage={coverage()} extracting onExtract={() => {}} />,
		);
		assert.ok(html.includes('data-testid="ctx-coverage-running"'), "the optimistic state shows at once");
		assert.match(html, />Running</);
	});

	it("refused (owner, 2026-12-02): the numbers, 'Extraction couldn't start', Extract offered again", () => {
		const html = renderToStaticMarkup(
			<CoverageMenuBody coverage={coverage()} extracting={false} refused onExtract={() => {}} />,
		);
		assert.match(html, /<span role="alert" data-testid="ctx-coverage-refused"[^>]*>Extraction couldn&#x27;t start<\/span>/);
		assert.match(html, /2k tok uncovered/);
		assert.ok(html.includes(">Extract</button>"));
		assert.ok(!html.includes('disabled=""'));
	});

	it("refused, then busy or nothing left uncovered: the line yields", () => {
		for (const [over, extracting] of [[{ running: true }, false], [{}, true], [{ uncoveredTokens: 0, uncoveredCount: 0 }, false]] as const) {
			const html = renderToStaticMarkup(
				<CoverageMenuBody coverage={coverage(over)} extracting={extracting} refused onExtract={() => {}} />,
			);
			assert.ok(!html.includes("ctx-coverage-refused"), JSON.stringify({ over, extracting }));
		}
	});
});

describe("CoverageRingGlyph — the donut", () => {
	it("half fill: the arc covers half the circumference", () => {
		const html = renderToStaticMarkup(<CoverageRingGlyph fill={0.5} running={false} />);
		const C = 2 * Math.PI * 6;
		assert.ok(html.includes(`stroke-dasharray="${0.5 * C} ${C}"`), "fill = uncovered share of the ring");
		assert.ok(html.includes("rotate(-90"), "the arc starts at 12 o'clock");
		assert.ok(!html.includes("animate-pulse"), "steady state is still");
	});

	it("empty fill renders the bare track (no arc beyond a hairline)", () => {
		const html = renderToStaticMarkup(<CoverageRingGlyph fill={0} running={false} />);
		const C = 2 * Math.PI * 6;
		assert.ok(html.includes(`stroke-dasharray="0 ${C}"`));
	});

	it("running: the whole ring pulses (motion = the working-state signal)", () => {
		const html = renderToStaticMarkup(<CoverageRingGlyph fill={0.3} running />);
		assert.ok(html.includes("animate-pulse"), "the implementer's visual call: pulse, not a spinner");
	});
});

describe("CoverageRingDetail — the popover's exact numbers", () => {
	const detail = (over: Partial<SessionCoverage> = {}, extracting = false) =>
		renderToStaticMarkup(
			<CoverageRingDetail coverage={coverage(over)} chunkTokens={4096} extracting={extracting} onExtract={() => {}} />,
		);
	/** The Extract now button's own markup (its attributes + label). */
	const extractButton = (html: string) => {
		const found = /<button[^>]*data-testid="coverage-ring-extract"[^>]*>([^<]*)<\/button>/.exec(html);
		assert.ok(found, "the popover carries Extract now");
		return { tag: found[0], label: found[1] };
	};

	it("carries covered/uncovered tokens, messages, the threshold, the last fold", () => {
		const html = detail({ lastFoldedAt: "2026-09-24T10:00:00Z" });
		assert.match(html, /Uncovered.*2k tokens/s);
		assert.match(html, /Covered.*30k tokens/s);
		assert.match(html, /7 \/ 12/);
		assert.match(html, /Chunk threshold.*4\.1k tokens/s);
		assert.match(html, /Last extraction/);
		assert.ok(!html.includes('data-testid="coverage-ring-running"'), "idle: no status line");
	});

	it("the Messages row reads covered / coverable — it can reach n / n (owner, 2026-12-01)", () => {
		// totalMessages is the coverable (teacher-prose) count, so a fully
		// extracted session reads 8 / 8, never 8 / 63. The label stays.
		const html = detail({ totalMessages: 8, coveredCount: 8, uncoveredCount: 0, uncoveredTokens: 0 });
		assert.match(html, /<span>Messages<\/span><span[^>]*>8 \/ 8<\/span>/);
	});

	it("no fold yet renders '—' (never a fake timestamp)", () => {
		assert.match(detail(), /Last extraction.*—/s);
	});

	it("running: the extracting… status line", () => {
		const html = detail({ running: true });
		assert.ok(html.includes('data-testid="coverage-ring-running"'));
		assert.match(html, /extracting…/);
	});

	it("Extract now: offered while anything is uncovered and nothing runs, whatever the threshold", () => {
		// 2k uncovered under a 4.1k threshold — the trigger would wait; the
		// button does not.
		const { tag, label } = extractButton(detail());
		assert.equal(label, "Extract now");
		assert.ok(!tag.includes('disabled=""'), "an uncovered, idle session can extract");
	});

	it("Extract now while a run is in flight: 'Running', disabled (no double-fire)", () => {
		const { tag, label } = extractButton(detail({ running: true }));
		assert.equal(label, "Running");
		assert.ok(tag.includes('disabled=""'));
	});

	it("click-pending (optimistic, until the read after the POST): the same running shape", () => {
		const html = detail({}, true);
		const { tag, label } = extractButton(html);
		assert.equal(label, "Running");
		assert.ok(tag.includes('disabled=""'));
		assert.ok(html.includes('data-testid="coverage-ring-running"'), "the status line shows at once");
	});

	it("nothing uncovered: Extract now rests (never a fake run)", () => {
		const { tag, label } = extractButton(detail({ coveredCount: 12, uncoveredCount: 0, uncoveredTokens: 0 }));
		assert.equal(label, "Extract now");
		assert.ok(tag.includes('disabled=""'));
	});

	it("refused (owner, 2026-12-02): 'Extraction couldn't start' above an Extract now offered again", () => {
		const refused = (over: Partial<SessionCoverage> = {}, extracting = false) =>
			renderToStaticMarkup(
				<CoverageRingDetail coverage={coverage(over)} chunkTokens={4096} extracting={extracting} refused onExtract={() => {}} />,
			);
		const html = refused();
		assert.match(html, /<p role="alert" data-testid="coverage-ring-refused"[^>]*>Extraction couldn&#x27;t start<\/p><button/);
		const { tag, label } = extractButton(html);
		assert.equal(label, "Extract now");
		assert.ok(!tag.includes('disabled=""'));
		assert.ok(!html.includes('data-testid="coverage-ring-running"'));
		assert.ok(!detail().includes("coverage-ring-refused"), "not refused: no line");
		assert.ok(!refused({ running: true }).includes("coverage-ring-refused"), "a run in flight: the line yields");
		assert.ok(!refused({}, true).includes("coverage-ring-refused"), "a new attempt pending: the line yields");
		assert.ok(!refused({ uncoveredCount: 0, uncoveredTokens: 0 }).includes("coverage-ring-refused"), "nothing left: the line yields");
	});
});
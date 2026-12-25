/**
 * THE PRACTICE SURFACE — SSR render pins (the render-suite discipline:
 * pure bodies, renderToStaticMarkup, testids). The dock (the active
 * problem replaces the composer: statement above, "Your thinking"
 * field below with ONE Send (Enter sends, Shift+Enter is a newline)),
 * the transcript cards (the
 * problem's compact-expandable statement — commitment NEVER renders;
 * the conclusion's outcome + verdict + reveal; the learner's thinking
 * register cards), and the view projection (the thinking marker's
 * data part; the dismissal's silence).
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

import { PracticeDock } from "../components/practice-dock.tsx";
import { ConcludeCard, ProblemCard, ThinkingCard } from "../components/practice-cards.tsx";
import { GraphContextCard } from "../components/graph-context-card.tsx";
import { newGraphContextMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import * as core from "../src/core/index.ts";
import { formatPracticeRung, presentPracticeConclude, type ArtifactPartProps } from "../src/core";
import {
	newThinkingMessage,
	PRACTICE_PROBLEM_TOOL,
	type LhMessage,
} from "../src/core/native-messages.ts";

const part = (over: Partial<ArtifactPartProps["part"]>): ArtifactPartProps["part"] => ({
	type: "tool-problem",
	state: "input-available",
	toolCallId: "call_p1",
	...over,
});

// ── the dock ─────────────────────────────────────────────────────────────────

describe("PracticeDock", () => {
	it("expanded: statement renders, the two lanes sit in the thinking field", () => {
		const html = renderToStaticMarkup(
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement: "Show that the sum is even." }}
				expanded={true}
				onExpand={() => {}}
				onSubmit={() => {}}
			/>,
		);
		assert.match(html, /Show that the sum is even\./);
		// The 'Problem' eyebrow (owner round, 2026-10-05): the quiz cards'
		// label row, mirrored — dock and transcript card read identically.
		assert.match(html, /Problem/);
		// The measured column cap (the old fixed 40vh is only the fallback).
		assert.match(html, /--dock-max-h/);
		assert.match(html, /YOUR THINKING/);
		assert.match(html, /data-testid="practice-send"/);
		assert.ok(!html.includes("practice-nudge") && !html.includes("practice-commit"), "the two-lane buttons are gone");
		// The buttons carry their lane in the disabled gate; both start
		// disabled (empty field).
		assert.match(html, /disabled/);
	});

	it("collapsed: the slim bar carries the statement excerpt", () => {
		const html = renderToStaticMarkup(
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement: "Show that the sum is even." }}
				expanded={false}
				onExpand={() => {}}
				onSubmit={() => {}}
			/>,
		);
		assert.match(html, /data-testid="practice-dock-bar"/);
		assert.match(html, /Show that the sum is even\./);
	});
});

// ── the transcript cards ─────────────────────────────────────────────────────

describe("the practice transcript cards", () => {
	it("ProblemCard: ALWAYS OPEN, the 'Problem' eyebrow + the statement — the commitment NEVER renders", () => {
		const html = renderToStaticMarkup(
			<ProblemCard
				part={part({
					input: {
						statement: "Prove the parity claim.",
						mode: "recall",
						modelSolution: "Pair them.",
					},
				})}
			/>,
		);
		assert.match(html, /data-testid="problem-card"/);
		assert.match(html, /Problem/);
		assert.match(html, /Prove the parity claim\./);
		assert.doesNotMatch(html, /Pair them\./, "the commitment stays hidden");
		// No chevron, no collapsed bar (owner round, 2026-10-05).
		assert.doesNotMatch(html, /lucide-chevron|<button/, "nothing collapsible");
	});

	it("ConcludeCard: the SOLUTION is the hero (the pose's modelSolution via part.reveal); the verdict rides below, low-key", () => {
		const html = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "solvedWithHints", verdict: "The pairing came after R2." },
					reveal: "Pair them; each pair is even.",
				})}
			/>,
		);
		assert.match(html, /data-testid="conclude-card"/);
		assert.match(html, /Solved with hints/);
		assert.match(html, /Pair them; each pair is even\./, "the committed solution, verbatim");
		assert.match(html, /Concluded/); // the plain eyebrow (owner round 3)
		assert.match(html, /Solved/); // the outcome rides the quiz chip
		assert.match(html, /Model solution/); // the labeled hero after the divider
		assert.ok(html.indexOf("Solved") < html.indexOf("Model solution"), "chip at the top");
		assert.match(html, /The pairing came after R2\./);
		// VERDICT FIRST (owner round 3): verdict under the heading row, then
		// the divider, then the labeled model solution.
		assert.ok(html.indexOf("The pairing came after R2.") < html.indexOf("Pair them; each pair is even."));
		assert.doesNotMatch(html, /<button/, "nothing collapsible");
	});

	it("ConcludeCard: legacy records fall back to their own solutionReveal", () => {
		const html = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "solved", verdict: "Clean.", solutionReveal: "Pair them; each pair is even." },
				})}
			/>,
		);
		assert.match(html, /Pair them; each pair is even\./);
	});

	it("ConcludeCard: THE METADATA POPOVER (owner round 17 refinement) — quiet trigger at the bottom, box hidden until clicked", () => {
		const html = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "solvedWithHints", verdict: "v", rung: "R2", missClass: "cue", retest: true },
					problemInput: { mode: "discrimination", target: ["n_abc"] },
					reveal: "The solution.",
				})}
			/>,
		);
		assert.ok(html.includes('data-testid="metadata-toggle"'), "the trigger row");
		assert.match(html, /Metadata/, "the label (CSS renders it mono-caps)");
		assert.ok(!html.includes('data-testid="metadata-box"'), "the info box is CLOSED until clicked — no rows in the markup");
		assert.ok(!html.includes("border-t \"/>"), "no separate divider — the trigger just sits at the bottom");
		// The open face (info-box rows at the model solution's 15px) is a
		// client useState fold — static render cannot click; the rows' data
		// shape is pinned by the view-join test in practice-record.
	});

	it("ConcludeCard: no metadata trigger when the calls filled nothing beyond the visible card", () => {
		const html = renderToStaticMarkup(
			<ConcludeCard part={part({ type: "tool-conclude", input: { outcome: "dismissed" } })} />,
		);
		assert.ok(!html.includes("metadata-"), "the dismissal line carries no trigger");
		const legacy = renderToStaticMarkup(
			<ConcludeCard part={part({ type: "tool-conclude", input: { outcome: "solved" }, reveal: "s" })} />,
		);
		assert.ok(!legacy.includes("metadata-"), "empty problemInput + bare outcome: nothing to reveal");
	});

	it("ConcludeCard: the dismissal synthesis is one muted line — no reveal card", () => {
		const html = renderToStaticMarkup(
			<ConcludeCard part={part({ type: "tool-conclude", input: { outcome: "dismissed" } })} />,
		);
		assert.match(html, /Problem dismissed\./);
		assert.doesNotMatch(html, /The solution/);
	});

	it("ConcludeCard: surfaces quiet rung tooltip, conditional structural tag, Retest hairline tag, and flex-wrap heading", () => {
		const r3Html = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "solvedWithHints", verdict: "Needed name.", rung: "R3", missClass: "cue", retest: true },
					reveal: "The solution.",
				})}
			/>,
		);
		const r3Doc = parseHTML(r3Html).document;
		const r3Heading = r3Doc.querySelector('[data-testid="conclude-card"] > div')!;
		assert.ok(r3Heading.classList.contains("flex-wrap"), "heading wraps cleanly on narrow panes");
		const r3Rung = r3Doc.querySelector('[data-testid="conclude-rung"]')!;
		assert.equal(r3Rung.tagName, "SPAN");
		assert.equal(r3Rung.textContent, "R3");
		assert.equal(r3Rung.getAttribute("title"), "R3 — proposition named");
		assert.equal(r3Doc.querySelector('[data-testid="conclude-structural"]'), null);
		const r3Retest = r3Doc.querySelector('[data-testid="conclude-retest"]')!;
		assert.equal(r3Retest.tagName, "SPAN");
		assert.equal(r3Retest.textContent, "Retest");
		assert.equal(r3Retest.hasAttribute("data-slot"), false, "Retest is not a second status-badge");

		const r1StructHtml = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "solvedWithHints", verdict: "Fixed framing.", rung: "R1", missClass: "structural", retest: true },
					reveal: "The solution.",
				})}
			/>,
		);
		const r1Doc = parseHTML(r1StructHtml).document;
		const r1Rung = r1Doc.querySelector('[data-testid="conclude-rung"]')!;
		assert.equal(r1Rung.textContent, "R1");
		assert.equal(r1Rung.getAttribute("title"), "R1 — pattern re-description");
		const structural = r1Doc.querySelector('[data-testid="conclude-structural"]')!;
		assert.equal(structural.tagName, "SPAN");
		assert.equal(structural.textContent, "structural");
		assert.equal(structural.getAttribute("title"), "Structural misconception");

		const movedOnHtml = renderToStaticMarkup(
			<ConcludeCard
				part={part({
					type: "tool-conclude",
					input: { outcome: "movedOn", verdict: "Switched.", rung: "R2", missClass: "structural", retest: true },
				})}
			/>,
		);
		const movedDoc = parseHTML(movedOnHtml).document;
		assert.equal(movedDoc.querySelector('[data-testid="conclude-rung"]')?.getAttribute("title"), "R2 — candidate class");
		assert.equal(movedDoc.querySelector('[data-testid="conclude-structural"]')?.textContent, "structural");
		assert.equal(movedDoc.querySelector('[data-testid="conclude-retest"]')?.textContent, "Retest");
	});

	it("ConcludeCard: dirty rung, whitespace rung, bogus missClass, and unknown outcome emit no stray chips or undefined text", () => {
		for (const input of [
			{ outcome: "solvedWithHints", rung: "R9", missClass: "bogus", retest: "yes" },
			{ outcome: "solved", rung: "   " },
			{ outcome: "mystery", rung: "R3", missClass: "structural", retest: true },
		]) {
			const html = renderToStaticMarkup(
				<ConcludeCard part={part({ type: "tool-conclude", input })} />,
			);
			const doc = parseHTML(html).document;
			assert.equal(doc.querySelector('[data-testid="conclude-rung"]'), null);
			assert.equal(doc.querySelector('[data-testid="conclude-structural"]'), null);
			assert.equal(doc.querySelector('[data-testid="conclude-retest"]'), null);
			assert.doesNotMatch(html, /undefined/);
		}
	});

	it("core practice-conclude helpers format rungs, trim whitespace, keep PRACTICE_RUNG_LABEL private, and handle dirty values", () => {
		assert.equal("PRACTICE_RUNG_LABEL" in core, false, "PRACTICE_RUNG_LABEL stays module-private");
		assert.equal(formatPracticeRung("R0"), "R0 (attention redirect)");
		assert.equal(formatPracticeRung("R1"), "R1 (pattern re-description)");
		assert.equal(formatPracticeRung("R2"), "R2 (candidate class)");
		assert.equal(formatPracticeRung("R3"), "R3 (proposition named)");
		assert.equal(formatPracticeRung("R4"), "R4 (move outlined)");
		assert.equal(formatPracticeRung("R5"), "R5 (worked step)");
		assert.equal(formatPracticeRung(" R3 "), "R3 (proposition named)");
		assert.equal(formatPracticeRung("   "), "none");
		assert.equal(formatPracticeRung(null), "none");
		assert.equal(formatPracticeRung(undefined), "none");
		assert.equal(formatPracticeRung("R9"), "R9");
		assert.equal(formatPracticeRung("toString"), "toString");

		const trimmed = presentPracticeConclude({ outcome: "  solved  ", rung: "   " });
		assert.equal(trimmed.badgeLabel, "Solved");
		assert.equal(trimmed.badgeColor, "var(--lh-success)");
		assert.equal(trimmed.rung, null);
	});

	it("MetadataPopover renders human-readable rungs, preserves raw outcome, handles dirty/whitespace rungs, and bounds <dd> cells", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const values = {
			React,
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Event: dom.window.Event,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ nodes: [] }) }),
		};
		const saved = new Map(Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, values);
		const restore = installModalDom(dom);
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.querySelector("#root")!);
		const openPopoverFor = async (input: Record<string, unknown>, problemInput: Record<string, unknown>) => {
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<ConcludeCard part={part({ type: "tool-conclude", input, problemInput, reveal: "Sol." })} />
					</InteractionLayersProvider>,
				);
			});
			const toggle = document.querySelector<HTMLButtonElement>('[data-testid="metadata-toggle"]')!;
			assert.ok(toggle, "metadata toggle renders");
			toggle.getBoundingClientRect = () => ({ left: 16, top: 20, right: 100, bottom: 40, width: 84, height: 20, x: 16, y: 20, toJSON: () => ({}) });
			await act(async () => { toggle.click(); });
			const box = document.querySelector<HTMLElement>('[data-testid="metadata-box"]')!;
			assert.ok(box, "metadata popover box opens");
			return box;
		};
		try {
			const box1 = await openPopoverFor(
				{ outcome: "solvedWithHints", rung: "R3", missClass: "cue", retest: true, verdict: "v" },
				{ mode: "recall", target: ["supercalifragilisticexpialidocious_unbreakable_target_identifier_0123456789"] },
			);
			const dds1 = Array.from(box1.querySelectorAll("dd"));
			assert.equal(dds1.length, 6);
			for (const dd of dds1) {
				assert.ok(dd.classList.contains("min-w-0"), "dd has min-w-0");
				assert.ok(dd.classList.contains("break-words"), "dd has break-words");
			}
			assert.equal(dds1[2]!.textContent, "solvedWithHints");
			assert.equal(dds1[3]!.textContent, "R3 (proposition named)");

			// Toggle closed then re-render with dirty rung "R9"
			await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="metadata-toggle"]')!.click(); });
			const box2 = await openPopoverFor(
				{ outcome: "solvedWithHints", rung: "R9", missClass: "bogus", retest: "yes" },
				{ mode: "recall" },
			);
			const dds2 = Array.from(box2.querySelectorAll("dd"));
			assert.equal(dds2[3]!.textContent, "R9");
			assert.doesNotMatch(box2.textContent ?? "", /undefined/);

			// Toggle closed then re-render with whitespace rung "   "
			await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="metadata-toggle"]')!.click(); });
			const box3 = await openPopoverFor(
				{ outcome: "solved", rung: "   " },
				{ mode: "recall" },
			);
			const dds3 = Array.from(box3.querySelectorAll("dd"));
			assert.equal(dds3[3]!.textContent, "none");
		} finally {
			await act(async () => { root.unmount(); await new Promise((resolve) => setTimeout(resolve, 5)); });
			restore();
			for (const [k, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, k, descriptor);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});

	it("ThinkingCard: one label, right side, expanded arrival (owner round, 2026-10-07)", () => {
		const trace = renderToStaticMarkup(<ThinkingCard data={{ problemCallId: "c", commit: false, text: "stuck at step two" }} />);
		assert.match(trace, /YOUR THINKING/);
		// Transcript rows arrive EXPANDED (clearly conveyed as sent) as
		// full-width card-color bands with the 6px rail (the document,
		// all-in — owner round two, 2026-10-07).
		assert.match(trace, /aria-expanded="true"/);
		assert.ok(trace.includes("stuck at step two"), "the text is visible on arrival");
		assert.ok(trace.includes("bg-card"), "the card-color band");
		assert.ok(trace.includes("border-l-[calc(3ch-14px)]"), "narrow rail inside the 3ch inset");
		const legacy = renderToStaticMarkup(<ThinkingCard data={{ problemCallId: "c", commit: true, text: "It is 42." }} />);
		assert.match(legacy, /YOUR THINKING/);
		assert.doesNotMatch(legacy, /Your solution/);
	});
});

// ── the view projection ──────────────────────────────────────────────────────

describe("the practice view projection", () => {
	it("the thinking marker projects as a user-side data part (register in details)", () => {
		const marker = newThinkingMessage("call_p1", "It is 42.");
		const view = projectView([marker as LhMessage]);
		assert.equal(view.length, 1);
		assert.equal(view[0]!.role, "user");
		const dataPart = view[0]!.parts[0]!;
		assert.equal(dataPart.type, "data-practice-thinking");
		assert.deepEqual(dataPart.data, { problemCallId: "call_p1", text: "It is 42." });
	});

	it("the problem pose's ack keeps the part input-available (the dock's mount)", () => {
		// Pose call + ack result (details: null — the placeholder fork).
		const messages = [
			{
				id: "a1",
				role: "assistant",
				content: [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "S." } }],
			},
			{
				id: "r1",
				role: "toolResult",
				toolCallId: "call_p1",
				toolName: PRACTICE_PROBLEM_TOOL,
				content: [{ type: "text", text: "Problem posed" }],
				details: null,
				isError: false,
			},
		] as unknown as LhMessage[];
		const view = projectView(messages);
		const toolPart = view[0]!.parts.find((p) => p.type === `tool-${PRACTICE_PROBLEM_TOOL}`)!;
		assert.equal(toolPart.state, "input-available");
	});
});

// ── the graph-context card (a session's map pick; collapsed by default) ─────

describe("GraphContextCard", () => {
	it("collapsed: counts only — the statements stay hidden until expanded", () => {
		const html = renderToStaticMarkup(
			<GraphContextCard data={{ propositions: [
				{ id: "n1", name: "Modus ponens", statement: "If P implies Q and P holds, Q holds." },
				{ id: "n2", name: "Soundness", statement: "A valid argument from true premises has a true conclusion." },
			], chains: ["Modus ponens → Soundness"] }} />,
		);
		assert.ok(html.includes('data-testid="graph-context-card"'));
		assert.ok(html.includes("2 propositions"));
		assert.ok(html.includes("1 chain"));
		// minimal: the collapsed bar carries NO statement text
		assert.ok(!html.includes("If P implies Q"));
		assert.ok(!html.includes("graph-context-body"));
	});

	it("zero chains: the chain count stays out of the summary", () => {
		const html = renderToStaticMarkup(
			<GraphContextCard data={{ propositions: [{ id: "n1", name: "A", statement: "S." }], chains: [] }} />,
		);
		assert.ok(html.includes("1 proposition</span>"));
		assert.ok(!html.includes("chain"));
	});

	it("the marker projects to the card's part (projectView fold)", () => {
		const view = projectView([newGraphContextMessage(
			[{ id: "n1", name: "A", statement: "S." }], [],
		) as unknown as LhMessage]);
		assert.equal((view[0]!.parts[0] as { type: string }).type, "data-graph-context");
	});
});

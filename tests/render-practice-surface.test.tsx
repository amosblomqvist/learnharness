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
import { nextProblemReady } from "../components/practice-pause.ts";
import { DraftShell, startDraftSession } from "../components/new-session.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import { ConcludeCard, ProblemCard, ThinkingCard } from "../components/practice-cards.tsx";
import { ToolPartRenderer } from "../components/plugin-renderers.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { GraphContextCard } from "../components/graph-context-card.tsx";
import { newGraphContextMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { SessionModel } from "../components/session-core.ts";
import { isPluginRecordBoundPractice } from "../src/core/session-kinds.ts";
import { BOUND_PLUGIN_CHAT_VERSION, type ArtifactPartProps, type SavedChatRecord } from "../src/core/contracts/chat.ts";
import * as core from "../src/core/index.ts";
import { formatPracticeRung, presentPracticeConclude } from "../src/core/practice-conclude.ts";
import {
	newThinkingMessage,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	type LhMessage,
	type PracticeTargetAnnotation,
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

	it("ConcludeCard: mounted metadata uses only the accepted record's targets, with graph lookup reserved for graph and legacy", async () => {
		const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "pose-call", toolName: PRACTICE_PROBLEM_TOOL };
		const rawTarget = ["raw-target"];
		type SavedKind = Pick<SavedChatRecord, "kind" | "version" | "sessionKindBinding">;
		const bound = { kind: "fixture:drill", version: BOUND_PLUGIN_CHAT_VERSION,
			sessionKindBinding: { shape: "practice", recordKindId: "fixture:record" } } satisfies SavedKind;
		const graphBound = { ...bound, sessionKindBinding: { ...bound.sessionKindBinding, recordKindId: "graph" } } satisfies SavedKind;
		function conclude(annotation: PracticeTargetAnnotation | null | undefined, saved: SavedKind, adopt = false) {
			const messages = [
				{ id: occurrence.messageId, role: "assistant", timestamp: 1, stopReason: "toolUse", content: [{
					type: "toolCall", id: occurrence.toolCallId, name: occurrence.toolName,
					arguments: { statement: "Find the pair.", mode: "recall", target: rawTarget, modelSolution: "The pair is committed." },
				}] },
				{ id: "pose-ack", role: "toolResult", timestamp: 2, toolCallId: occurrence.toolCallId, toolName: occurrence.toolName,
					details: null, isError: false, content: [{ type: "text", text: "Problem posed" }],
					...(annotation === undefined ? {} : { lhPracticeTarget: annotation }) },
				{ id: "conclusion", role: "assistant", timestamp: 3, stopReason: "toolUse", content: [{
					type: "toolCall", id: "conclude-call", name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved" },
				}] },
				{ id: "conclude-ack", role: "toolResult", timestamp: 4, toolCallId: "conclude-call", toolName: PRACTICE_CONCLUDE_TOOL,
					details: null, isError: false, content: [{ type: "text", text: "Concluded" }] },
			] as unknown as LhMessage[];
			const model = new SessionModel({ chatId: "metadata-fixture", initialMessages: adopt ? [] : messages,
				pluginRecordBoundPractice: isPluginRecordBoundPractice(saved) });
			if (adopt) model.setMessages(messages);
			const state = model.getState();
			assert.deepEqual(state.nativeMessages, messages, "the raw call and ACK are still inspectable");
			const view = state.messages.flatMap(message => message.parts).find(part => part.type === `tool-${PRACTICE_CONCLUDE_TOOL}`)!;
			assert.equal(view.reveal, "The pair is committed.");
			assert.deepEqual(view.problemInput, { statement: "Find the pair.", mode: "recall", target: rawTarget, modelSolution: "The pair is committed." });
			return view;
		}
		// A record-only revocation before settlement retains the pose and its
		// raw alias but leaves no acceptance stamp. Sync must not turn it into a
		// Graph target, even though the same alias is a real Graph node ID.
		const revoked = conclude(undefined, bound, true);
		assert.equal(revoked.practiceTarget, null);
		assert.deepEqual(conclude(undefined, bound), revoked, "first paint and canonical adoption agree");
		const plugin = conclude({ occurrence, recordKindId: "fixture:record", target: ["shared-id", "plugin-id"] }, bound);
		assert.deepEqual(plugin.practiceTarget, { recordKindId: "fixture:record", target: ["shared-id", "plugin-id"] });
		const graph = conclude({ occurrence, recordKindId: "graph", target: ["shared-id", "missing-graph-id"] }, graphBound);
		const untagged = conclude({ occurrence, recordKindId: "fixture:record" }, bound);
		assert.deepEqual(untagged.practiceTarget, { recordKindId: "fixture:record" });
		const invalid = conclude(null, bound);
		assert.equal(invalid.practiceTarget, null);
		const legacyV1 = conclude(undefined, { kind: "practice", version: 1 });
		const legacyV2 = conclude(undefined, { kind: "practice", version: 2 });
		const unstampedGraph = conclude(undefined, graphBound);
		assert.equal(unstampedGraph.practiceTarget, undefined);
		assert.deepEqual(legacyV1, unstampedGraph);
		assert.deepEqual(legacyV2, unstampedGraph);
		for (const notBound of [
			{ ...bound, version: 2 },
			{ ...bound, kind: "practice" as const },
			{ ...bound, sessionKindBinding: { shape: "practice" as const, recordKindId: "invalid" } },
			{ ...bound, sessionKindBinding: { ...bound.sessionKindBinding, shape: "teaching" as const } },
		]) assert.equal(conclude(undefined, notBound).practiceTarget, undefined);

		const graphRequests: string[] = [];
		const app = await mountPluginChrome({ activate() {} }, <ToolPartRenderer part={revoked} />, {
			fetch: async url => {
				assert.equal(url, "/api/graph");
				graphRequests.push(String(url));
				return Response.json({ nodes: [{ id: "shared-id", name: "Graph label for shared ID" }, { id: "raw-target", name: "Legacy graph label" }] });
			},
		});
		const toggle = () => app.click(app.document.querySelector<HTMLButtonElement>('[data-testid="metadata-toggle"]')!);
		const targets = () => Array.from(app.document.querySelectorAll('[data-testid="metadata-box"] dt'))
			.find(dt => dt.textContent === "Targets")?.nextElementSibling?.textContent;
		try {
			await toggle();
			assert.equal(targets(), "untagged", "the unstamped alias collision makes no Graph claim");
			assert.deepEqual(graphRequests, []);
			await app.render(<ToolPartRenderer part={plugin} />);
			assert.equal(targets(), "shared-id, plugin-id", "a valid exact stamp wins in a bound plugin-record chat");
			assert.deepEqual(graphRequests, []);
			await toggle();
			await app.render(<ToolPartRenderer part={graph} />);
			assert.deepEqual(graphRequests, [], "closed graph metadata does not load labels");
			await toggle();
			assert.equal(targets(), "Graph label for shared ID, missing-graph-id");
			assert.deepEqual(graphRequests, ["/api/graph"]);
			await app.render(<ToolPartRenderer part={plugin} />);
			assert.equal(targets(), "shared-id, plugin-id", "even a warm graph cache cannot relabel a plugin ID");
			await app.render(<ToolPartRenderer part={untagged} />);
			assert.equal(targets(), "untagged", "an accepted untagged pose does not promote the raw target");
			await app.render(<ToolPartRenderer part={invalid} />);
			assert.equal(targets(), "untagged", "an invalid stamp does not promote the raw target");
			await app.render(<ToolPartRenderer part={revoked} />);
			assert.equal(targets(), "untagged", "the graph cache cannot restore an unstamped alias");
			await app.render(<ToolPartRenderer part={unstampedGraph} />);
			assert.equal(targets(), "Legacy graph label", "explicitly Graph-bound history keeps graph lookup");
			const graphMarkup = app.document.querySelector('[data-testid="metadata-box"]')!.outerHTML;
			for (const legacy of [legacyV1, legacyV2]) {
				await app.render(<ToolPartRenderer part={legacy} />);
				assert.equal(app.document.querySelector('[data-testid="metadata-box"]')?.outerHTML, graphMarkup);
			}
			assert.deepEqual(graphRequests, ["/api/graph"]);
		} finally { await app.close(); }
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

// ── The practice surface in a practice-shaped plugin kind ────────────────

describe("the practice surface follows the session's shape", () => {
	const posed = (): LhMessage[] => [
		{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "Show…" } }], timestamp: 1 } as unknown as LhMessage,
		{ id: "r1", role: "toolResult", toolCallId: "call_p1", toolName: PRACTICE_PROBLEM_TOOL, content: [{ type: "text", text: "Problem posed" }], isError: false, timestamp: 2 } as unknown as LhMessage,
		{ id: "a2", role: "assistant", content: [{ type: "toolCall", id: "call_c1", name: "conclude", arguments: { outcome: "solved", verdict: "ok", rung: null, missClass: null, retest: false } }], timestamp: 3 } as unknown as LhMessage,
		{ id: "r2", role: "toolResult", toolCallId: "call_c1", toolName: "conclude", content: [{ type: "text", text: "Concluded" }], isError: false, timestamp: 4 } as unknown as LhMessage,
	];

	it("Next is ready between problems in any practice-shaped session, never in a teaching one", () => {
		assert.equal(nextProblemReady({ shape: "practice", idle: true, messages: posed() }), true, "a plugin practice kind gets Next");
		assert.equal(nextProblemReady({ shape: "teaching", idle: true, messages: posed() }), false);
		assert.equal(nextProblemReady({ shape: "practice", idle: false, messages: posed() }), false, "busy or mid-problem: no Next");
		assert.equal(nextProblemReady({ shape: "practice", idle: true, messages: [] }), false, "the opening turn is owed, not the move-on");
	});

	it("the draft of a practice-shaped kind reads as practice; graph picks only where the kind records to the graph", () => {
		const graphDrill = renderToStaticMarkup(<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="practice" graphPicks={true} pluginKind={{ label: "Graph drill", pluginName: "Lang", available: true }} />);
		assert.match(graphDrill, /New Graph drill session/);
		assert.match(graphDrill, /What do you want to practice\?/);
		assert.match(graphDrill, /data-testid="practice-props-chip"/);
		const recordDrill = renderToStaticMarkup(<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="practice" graphPicks={false} pluginKind={{ label: "Drill", pluginName: "Lang", available: true }} />);
		assert.match(recordDrill, /What do you want to practice\?/);
		assert.doesNotMatch(recordDrill, /practice-props-chip/, "no graph picks for a plugin record");
		assert.doesNotMatch(recordDrill, /knowledge graph/);
		assert.doesNotMatch(recordDrill, /probing/);
		const native = renderToStaticMarkup(<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="practice" />);
		assert.match(native, /practice-props-chip/, "native practice unchanged");
		assert.match(native, /Pick nodes from your knowledge graph/);
	});

	it("a plugin practice draft carries its picks into the create", async () => {
		const bodies: unknown[] = [];
		const fetchLike = (async (_url: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ id: "chat_1", title: "t" }); }) as typeof fetch;
		const picks = [{ id: "n_1", name: "Parity", statement: "Odd + odd = even." }];
		await startDraftSession("drill me", fetchLike, "lang:graph-drill", picks, undefined, undefined, undefined, undefined, true);
		await startDraftSession("drill me", fetchLike, "lang:lesson", picks);
		assert.deepEqual(bodies, [{ title: "drill me", kind: "lang:graph-drill", graphContext: { propositions: picks } }, { title: "drill me", kind: "lang:lesson" }]);
	});

	it("the sidebar row shows a waiting problem for a practice-shaped plugin kind", () => {
		const chat = { id: "c1", title: "Drill", createdAt: "2026-11-22T00:00:00.000Z", updatedAt: new Date().toISOString(), messageCount: 2, phase: "probe", pendingQuestion: false, pendingProblem: true, busy: false, compacting: false, kind: "lang:drill" } as never;
		const kind = { id: "lang:drill", label: "Drill", record: "lang:vocab", shape: "practice", pluginId: "lang", pluginName: "Lang" } as const;
		assert.match(renderToStaticMarkup(<SessionRow chat={chat} kind={kind} active={false} onOpen={() => {}} />), /Problem waiting/);
		assert.doesNotMatch(renderToStaticMarkup(<SessionRow chat={chat} kind={{ ...kind, shape: "teaching" }} active={false} onOpen={() => {}} />), /Problem waiting/);
	});
});

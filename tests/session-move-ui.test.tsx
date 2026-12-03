/**
 * Moving sessions between projects, the three ways beyond the row menu:
 * multi-select in the sidebar list, the project chip in the session top bar,
 * and dragging rows onto the project switcher. Pure rules first, then the
 * rendered menus and the drag events.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	pruneSelection, rangeBetween, rangeSelection, rowClickAction, selectedInOrder, toggleSelection,
} from "../components/session-selection.ts";
import { batchMoveNotice, runBatchMove, skipReason } from "../components/batch-move.ts";
import { dragSessionIds, isSessionDrag, parseSessionDrag, sourceDragPayload, SESSION_DRAG_TYPE } from "../components/session-drag.ts";
import { SESSION_MOVED_EVENT, announceSessionMoved } from "../components/session-moved.ts";
import type { MoveOutcome } from "../components/move-session.ts";
import { SessionProjectMenuBody } from "../components/session-project-chip.tsx";
import { MoveToProjectItems } from "../components/move-to-project-menu.tsx";
import { ProjectMenuBody } from "../components/project-switcher.tsx";
import { SourceDragRow, SOURCE_DRAG_TYPE } from "../components/source-folder-tree.tsx";
import type { ProjectSummary } from "../components/project-context.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ fontFamily: "monospace" }),
	requestAnimationFrame: (cb: FrameRequestCallback) => { queueMicrotask(() => cb(0)); return 1; },
});

const DEFAULT: ProjectSummary = { id: "default", name: "Default", instructions: "", sessionCount: 3 };
const PHYSICS: ProjectSummary = { id: "p-physics", name: "Physics", instructions: "", sessionCount: 0 };
const MATH: ProjectSummary = { id: "p-math", name: "Math", instructions: "", sessionCount: 0 };
const noop = () => {};
const ORDER = ["a", "b", "c", "d", "e"];

describe("selection clicks", () => {
	const key = (over: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...over });
	it("plain click opens; Ctrl or Cmd toggles; Shift ranges (and wins over Ctrl)", () => {
		assert.equal(rowClickAction(key()), "open");
		assert.equal(rowClickAction(key({ ctrlKey: true })), "toggle");
		assert.equal(rowClickAction(key({ metaKey: true })), "toggle");
		assert.equal(rowClickAction(key({ shiftKey: true })), "range");
		assert.equal(rowClickAction(key({ shiftKey: true, ctrlKey: true })), "range");
	});
	it("toggling adds and removes a row and moves the anchor to it", () => {
		const one = toggleSelection(new Set(), "b");
		assert.deepEqual([...one.selected], ["b"]);
		assert.equal(one.anchor, "b");
		const two = toggleSelection(one.selected, "d");
		assert.deepEqual([...two.selected].sort(), ["b", "d"]);
		const off = toggleSelection(two.selected, "b");
		assert.deepEqual([...off.selected], ["d"]);
		assert.equal(off.anchor, "b");
	});
	it("does not change the set it was given", () => {
		const before = new Set(["a"]);
		toggleSelection(before, "b");
		assert.deepEqual([...before], ["a"]);
	});
	it("the range runs from the anchor to the row, either direction, both ends included", () => {
		assert.deepEqual(rangeBetween(ORDER, "b", "d"), ["b", "c", "d"]);
		assert.deepEqual(rangeBetween(ORDER, "d", "b"), ["b", "c", "d"]);
		assert.deepEqual(rangeBetween(ORDER, "c", "c"), ["c"]);
	});
	it("without a usable anchor the range is the row alone", () => {
		assert.deepEqual(rangeBetween(ORDER, null, "c"), ["c"]);
		assert.deepEqual(rangeBetween(ORDER, "gone", "c"), ["c"]);
		assert.deepEqual(rangeBetween(ORDER, "a", "gone"), []);
	});
	it("Shift+click replaces the selection with the range and keeps the anchor", () => {
		const first = toggleSelection(new Set(), "b");
		const ranged = rangeSelection(ORDER, first.anchor, "d");
		assert.deepEqual([...ranged.selected], ["b", "c", "d"]);
		assert.equal(ranged.anchor, "b");
		const again = rangeSelection(ORDER, ranged.anchor, "a");
		assert.deepEqual([...again.selected], ["a", "b"]);
		assert.deepEqual([...rangeSelection(ORDER, null, "c").selected], ["c"]);
		assert.equal(rangeSelection(ORDER, null, "c").anchor, "c");
	});
	it("a row that left the list leaves the selection; an untouched set is returned as is", () => {
		const selected = new Set(["a", "x"]);
		assert.deepEqual([...pruneSelection(selected, ORDER)], ["a"]);
		const clean = new Set(["a", "b"]);
		assert.equal(pruneSelection(clean, ORDER), clean);
	});
	it("lists the selection in the order the rows are shown", () => {
		assert.deepEqual(selectedInOrder(ORDER, new Set(["d", "a", "c"])), ["a", "c", "d"]);
	});
});

describe("batch move", () => {
	const ok = (graphRevision: number, moved = true): MoveOutcome => ({ ok: true, moved, graphRevision });
	const refuse = (status?: number): MoveOutcome => ({ ok: false, error: "no", status });
	const script = (outcomes: Record<string, MoveOutcome>) => {
		const calls: [string, string][] = [];
		return { calls, move: async (id: string, target: string) => { calls.push([id, target]); return outcomes[id]!; } };
	};

	it("moves each session in order and counts them", async () => {
		const { calls, move } = script({ a: ok(3), b: ok(5), c: ok(4) });
		const result = await runBatchMove(["a", "b", "c"], "p-1", move);
		assert.deepEqual(calls, [["a", "p-1"], ["b", "p-1"], ["c", "p-1"]]);
		assert.deepEqual(result, { moved: ["a", "b", "c"], skipped: [], graphRevision: 5 });
	});
	it("skips a busy (409) or winding-down (503) session and still moves the rest", async () => {
		const { move } = script({ a: ok(1), b: refuse(409), c: refuse(503), d: ok(2) });
		const result = await runBatchMove(["a", "b", "c", "d"], "p-1", move);
		assert.deepEqual(result.moved, ["a", "d"]);
		assert.deepEqual(result.skipped, [{ id: "b", reason: "busy" }, { id: "c", reason: "winding down" }]);
	});
	it("a network failure or other refusal is skipped as failed; an already-there session is not counted", async () => {
		assert.equal(skipReason(undefined), "failed");
		assert.equal(skipReason(500), "failed");
		const { move } = script({ a: refuse(), b: ok(9, false) });
		const result = await runBatchMove(["a", "b"], "p-1", move);
		assert.deepEqual(result, { moved: [], skipped: [{ id: "a", reason: "failed" }], graphRevision: 0 });
	});
	it("says what moved and what was skipped", () => {
		assert.equal(batchMoveNotice({ moved: ["a", "b", "c"], skipped: [{ id: "d", reason: "busy" }] }, "Physics"), "Moved 3 sessions to Physics; 1 skipped (busy).");
		assert.equal(batchMoveNotice({ moved: ["a", "b"], skipped: [] }, "Physics"), "Moved 2 sessions to Physics.");
		assert.equal(batchMoveNotice({ moved: ["a"], skipped: [] }, "Physics"), "Moved 1 session to Physics.");
		assert.equal(batchMoveNotice({ moved: [], skipped: [{ id: "a", reason: "busy" }, { id: "b", reason: "busy" }] }, "Physics"), "No sessions moved to Physics; 2 skipped (busy).");
		assert.equal(
			batchMoveNotice({ moved: ["a"], skipped: [{ id: "b", reason: "busy" }, { id: "c", reason: "winding down" }, { id: "d", reason: "busy" }] }, "Math"),
			"Moved 1 session to Math; 3 skipped (2 busy, 1 winding down).",
		);
	});
});

describe("session drag payload", () => {
	it("a single session keeps the exact payload the folders read", () => {
		assert.deepEqual(JSON.parse(sourceDragPayload("source", "a", ["a"])), { kind: "source", id: "a" });
		assert.deepEqual(JSON.parse(sourceDragPayload("source", "a")), { kind: "source", id: "a" });
		assert.deepEqual(JSON.parse(sourceDragPayload("folder", "f1")), { kind: "folder", id: "f1" });
	});
	it("a multi-selection adds ids beside kind and id, so a folder drop still reads the dragged row", () => {
		const payload = JSON.parse(sourceDragPayload("source", "b", ["a", "b", "c"]));
		assert.deepEqual(payload, { kind: "source", id: "b", ids: ["a", "b", "c"] });
		assert.ok(payload.kind === "source" && typeof payload.id === "string");
	});
	it("drags the whole selection when the row is in it, else just the row", () => {
		const selected = new Set(["d", "b"]);
		assert.deepEqual(dragSessionIds(ORDER, selected, "d"), ["b", "d"]);
		assert.deepEqual(dragSessionIds(ORDER, selected, "a"), ["a"]);
		assert.deepEqual(dragSessionIds(ORDER, new Set(["b"]), "b"), ["b"]);
		assert.deepEqual(dragSessionIds(ORDER, new Set(), "c"), ["c"]);
	});
	it("a drop reads ids, falls back to the row, and refuses folders and junk", () => {
		assert.deepEqual(parseSessionDrag(sourceDragPayload("source", "b", ["a", "b"])), ["a", "b"]);
		assert.deepEqual(parseSessionDrag(JSON.stringify({ kind: "source", id: "a" })), ["a"]);
		assert.equal(parseSessionDrag(JSON.stringify({ kind: "folder", id: "f1" })), null);
		assert.equal(parseSessionDrag("not json"), null);
		assert.deepEqual(parseSessionDrag(JSON.stringify({ kind: "source", id: "a", ids: [1] })), ["a"], "malformed ids fall back to the row");
	});
	it("only a drag carrying the session type counts as a session drag", () => {
		assert.equal(isSessionDrag([SOURCE_DRAG_TYPE, SESSION_DRAG_TYPE]), true);
		assert.equal(isSessionDrag([SOURCE_DRAG_TYPE]), false);
		assert.equal(isSessionDrag(["Files"]), false);
	});
});

function transfer(data: Record<string, string> = {}) {
	const store = new Map(Object.entries(data));
	return {
		get types() { return [...store.keys()]; }, effectAllowed: "", dropEffect: "",
		setData(type: string, value: string) { store.set(type, value); }, getData(type: string) { return store.get(type) ?? ""; },
		setDragImage() {},
	};
}
let root: Root | undefined, host: HTMLDivElement | undefined;
async function mount(node: React.ReactNode) {
	host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
	await act(async () => { root!.render(node); });
}
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; host?.remove(); });
async function fire(selector: string, type: string, data: ReturnType<typeof transfer>) {
	const target = document.querySelector(selector); assert.ok(target, selector);
	const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: data });
	Object.defineProperty(event, "clientX", { value: 10 }); Object.defineProperty(event, "clientY", { value: 10 });
	await act(async () => { target.dispatchEvent(event); });
	return event;
}

describe("dragging a session row", () => {
	it("carries the source payload with the ids and marks it a session drag", async () => {
		await mount(<SourceDragRow kind="source" id="b" name="Beta" enabled sessionDragIds={["a", "b"]}><span data-testid="row">Beta</span></SourceDragRow>);
		const data = transfer();
		await fire('[data-testid="row"]', "dragstart", data);
		assert.deepEqual(JSON.parse(data.getData(SOURCE_DRAG_TYPE)), { kind: "source", id: "b", ids: ["a", "b"] });
		assert.equal(isSessionDrag(data.types), true);
		assert.equal(document.querySelector("[data-source-drag-preview]"), null, "the preview is removed again");
	});
	it("a plain source or folder drag is unchanged and not a session drag", async () => {
		await mount(<SourceDragRow kind="folder" id="f1" name="Outer" enabled><span data-testid="row">Outer</span></SourceDragRow>);
		const data = transfer();
		await fire('[data-testid="row"]', "dragstart", data);
		assert.deepEqual(JSON.parse(data.getData(SOURCE_DRAG_TYPE)), { kind: "folder", id: "f1" });
		assert.equal(isSessionDrag(data.types), false);
	});
});

describe("dropping sessions on a project", () => {
	const mountMenu = (onDrop: (project: string, ids: string[]) => void, current = "default") =>
		mount(<ProjectMenuBody projects={[DEFAULT, PHYSICS, MATH]} current={current} onSelect={noop} onNew={noop} onSettings={noop} onDropSessions={onDrop} />);
	const sessionDrag = (...ids: string[]) => transfer({ [SOURCE_DRAG_TYPE]: sourceDragPayload("source", ids[0]!, ids), [SESSION_DRAG_TYPE]: "1" });

	it("a drop on another project hands over the dragged session ids", async () => {
		const dropped: [string, string[]][] = [];
		await mountMenu((project, ids) => dropped.push([project, ids]));
		const over = await fire('[data-testid="project-option-p-physics"]', "dragover", sessionDrag("a", "b"));
		assert.equal(over.defaultPrevented, true);
		assert.equal(document.querySelector('[data-testid="project-option-p-physics"]')?.getAttribute("data-drop-active"), "true");
		await fire('[data-testid="project-option-p-physics"]', "drop", sessionDrag("a", "b"));
		assert.deepEqual(dropped, [["p-physics", ["a", "b"]]]);
	});
	it("a drop on the current project does nothing", async () => {
		const dropped: unknown[] = [];
		await mountMenu((...args) => dropped.push(args));
		const data = sessionDrag("a");
		await fire('[data-testid="project-option-default"]', "dragover", data);
		assert.equal(data.dropEffect, "none");
		assert.equal(document.querySelector('[data-testid="project-option-default"]')?.getAttribute("data-drop-active"), null);
		await fire('[data-testid="project-option-default"]', "drop", data);
		assert.deepEqual(dropped, []);
	});
	it("a folder or file drag is not accepted", async () => {
		const dropped: unknown[] = [];
		await mountMenu((...args) => dropped.push(args));
		const folder = transfer({ [SOURCE_DRAG_TYPE]: sourceDragPayload("folder", "f1") });
		const over = await fire('[data-testid="project-option-p-physics"]', "dragover", folder);
		assert.equal(over.defaultPrevented, false);
		await fire('[data-testid="project-option-p-physics"]', "drop", folder);
		assert.deepEqual(dropped, []);
	});
});

describe("project chip menu", () => {
	it("lists the other projects, never the session's own", () => {
		const html = renderToStaticMarkup(<SessionProjectMenuBody projects={[DEFAULT, PHYSICS, MATH]} sessionProjectId="p-physics" onMove={noop} />);
		assert.match(html, /data-testid="session-project-option-default"/);
		assert.match(html, /data-testid="session-project-option-p-math"/);
		assert.doesNotMatch(html, /session-project-option-p-physics/);
		assert.doesNotMatch(html, /No other projects/);
	});
	it("with no other project says so in a disabled item", () => {
		const html = renderToStaticMarkup(<SessionProjectMenuBody projects={[DEFAULT]} sessionProjectId="default" onMove={noop} />);
		assert.match(html, /<button[^>]*disabled=""[^>]*data-testid="session-project-none"/);
		assert.match(html, />No other projects</);
		assert.doesNotMatch(html, /session-project-option/);
	});
	it("choosing a project asks to move to it", async () => {
		const moved: string[] = [];
		await mount(<SessionProjectMenuBody projects={[DEFAULT, PHYSICS]} sessionProjectId="default" onMove={(id) => moved.push(id)} />);
		await act(async () => { (document.querySelector('[data-testid="session-project-option-p-physics"]') as HTMLElement).click(); });
		assert.deepEqual(moved, ["p-physics"]);
	});
});

describe("batch menu item", () => {
	it("names how many sessions move, and still lists only the other projects", () => {
		const html = renderToStaticMarkup(
			<MoveToProjectItems projects={[DEFAULT, PHYSICS]} sessionProjectId="default" expanded onToggle={noop} onMove={noop} label="Move 3 sessions to project" />);
		assert.match(html, /Move 3 sessions to project/);
		assert.match(html, /aria-label="Move 3 sessions to project"/);
		assert.match(html, /data-testid="ctx-move-p-physics"/);
		assert.doesNotMatch(html, /data-testid="ctx-move-default"/);
	});
});

describe("session moved announcement", () => {
	it("is a window event carrying the session, target, revision and who moved it", () => {
		const seen: unknown[] = [];
		const listener = (e: Event) => seen.push((e as CustomEvent).detail);
		window.addEventListener(SESSION_MOVED_EVENT, listener);
		announceSessionMoved({ id: "a", projectId: "p-1", graphRevision: 4, source: "top-bar" });
		window.removeEventListener(SESSION_MOVED_EVENT, listener);
		assert.deepEqual(seen, [{ id: "a", projectId: "p-1", graphRevision: 4, source: "top-bar" }]);
	});
});

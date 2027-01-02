/**
 * Session Find — the pure matcher plus the DOM seam (owner, 2026-10-13).
 * The DOM seam runs under linkedom (styles resolve to defaults: display
 * block/inline behave; the hidden/overlay paths are exercised through the
 * selectors and inline styles linkedom DOES evaluate). The highlight/
 * scroll lifecycle itself is browser-verified (SessionFind on the live
 * page), not re-implemented here.
 */
import React, { act, useCallback, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { findSessionTextMatches, stepSessionMatch } from "../src/core/session-find.ts";
import { createSessionFindIndex, sessionFindRanges, sessionRangeIdentity, sameSessionRange } from "../components/session-find-dom.ts";
import { SessionFind, clearSessionFindHighlights, injectFindStyles, sessionFindHasForegroundLayer } from "../components/session-find.tsx";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><head><style></style></head><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;
// linkedom ships no Highlight registry — stub the one field the clearer reads.
(globalThis as Record<string, unknown>).CSS = dom.window.CSS ?? { highlights: new Map() };

describe("findSessionTextMatches — literal, case-insensitive, regex-inert", () => {
	it("finds every literal occurrence, any case — substrings included", () => {
		assert.deepEqual(findSessionTextMatches("Cat and CAT", "cat"), [
			{ start: 0, end: 3 }, { start: 8, end: 11 },
		]);
		assert.deepEqual(findSessionTextMatches("scat", "cat"), [{ start: 1, end: 4 }]);
	});

	it("regex metacharacters are inert", () => {
		assert.deepEqual(findSessionTextMatches("a.b axb ?*+ (x) [y]", "a.b"), [{ start: 0, end: 3 }]);
		assert.deepEqual(findSessionTextMatches("cost $5 now", "$5"), [{ start: 5, end: 7 }]);
		assert.deepEqual(findSessionTextMatches("a\\b", "a\\b"), [{ start: 0, end: 3 }]);
	});

	it("empty query matches nothing; no query, no ranges", () => {
		assert.deepEqual(findSessionTextMatches("anything", ""), []);
	});

	it("unicode-aware, and offsets are UTF-16 into the text as-is", () => {
		assert.deepEqual(findSessionTextMatches("α αα", "αα"), [{ start: 2, end: 4 }]);
	});
});

describe("stepSessionMatch — wraparound navigation", () => {
	it("steps forward and wraps; backward and wraps; empty stays empty", () => {
		assert.equal(stepSessionMatch(0, 3, 1), 1);
		assert.equal(stepSessionMatch(2, 3, 1), 0);
		assert.equal(stepSessionMatch(0, 3, -1), 2);
		assert.equal(stepSessionMatch(1, 3, -1), 0);
		assert.equal(stepSessionMatch(-1, 0, 1), -1);
	});
});

describe("sessionFindRanges — the displayed-text DOM seam", () => {
	function mount(html: string): void {
		document.body.innerHTML = html;
	}

	it("matches text spanning inline markup, never across blocks", () => {
		mount(`<div data-session-find-root="">
			<p data-testid="p1">chain <strong>rule</strong> lives here</p>
			<p data-testid="p2">chain rule</p>
		</div>`);
		const ranges = sessionFindRanges(document.body as unknown as HTMLElement, "chain rule");
		assert.equal(ranges.length, 2, "both paragraphs match; the first spans its <strong>");
		const first = ranges[0]!;
		assert.equal(first.startContainer.nodeName, "#text");
		assert.equal(first.toString().length, "chain rule".length);
	});

	it("matches phrases across inline math even when its layout child is blockified", () => {
		const { document: doc, window: view } = parseHTML(`<div data-session-find-root data-session-find-transcript class="lh-transcript-column">
			<p style="display:block">let <span class="katex"><span class="katex-html" style="display:block">x</span></span> vary</p>
			<p style="display:block">use <span class="lh-nobreak"><span class="lh-nobreak-flow" style="display:block">(<span class="katex"><span class="katex-html">y</span></span>),</span></span> then continue</p>
			<p style="display:block">display <span class="katex-display"><span class="katex"><span class="katex-html" style="display:block">z</span></span></span> separately</p>
		</div>`);
		const previous = Object.getOwnPropertyDescriptor(view, "getComputedStyle");
		Object.defineProperty(view, "getComputedStyle", { configurable: true, value: (element: HTMLElement) => element.style });
		try {
			const root = doc.querySelector<HTMLElement>("[data-session-find-root]")!;
			for (const phrase of ["let x vary", "use (y), then", "z"]) assert.equal(sessionFindRanges(root, phrase).length, 1, phrase);
			assert.equal(sessionFindRanges(root, "display z separately").length, 0, "display math remains a separate run");
			assert.equal(sessionFindRanges(root, "vary use").length, 0, "paragraphs remain separate runs");
		} finally {
			if (previous) Object.defineProperty(view, "getComputedStyle", previous);
			else Reflect.deleteProperty(view, "getComputedStyle");
		}
	});

	it("searches only marked session roots — chrome, dialogs, and the composer stay out", () => {
		mount(`<div data-session-find-root=""><p>needle in the session</p></div>
			<div data-testid="chrome"><p>needle in chrome</p></div>
			<div role="dialog"><p>needle in a dialog</p></div>`);
		const ranges = sessionFindRanges(document.body as unknown as HTMLElement, "needle");
		assert.equal(ranges.length, 1);
		assert.ok((ranges[0]!.startContainer as Text).data.includes("session"));
	});

	it("hidden subtrees never match: hidden attr, menus, katex MathML duplicate, draft editors (display:none is browser-verified)", () => {
		mount(`<div data-session-find-root="">
			<p>needle visible</p>
			<p hidden>needle hidden-attr</p>
			<div data-lh-menu><p>needle menu</p></div>
			<span class="katex-mathml">needle mathml</span>
			<textarea>needle draft</textarea>
			<div contenteditable="true" data-file-path-input>needle path draft <span contenteditable="false">notes.pdf</span></div>
		</div>`);
		const ranges = sessionFindRanges(document.body as unknown as HTMLElement, "needle");
		assert.equal(ranges.length, 1);
		assert.ok((ranges[0]!.startContainer as Text).data.includes("visible"));
	});

	it("collapsed whitespace matches: a phrase with spaces/tabs/newlines between words", () => {
		mount(`<div data-session-find-root=""><p>the\n\tchain    rule</p></div>`);
		const ranges = sessionFindRanges(document.body as unknown as HTMLElement, "the chain rule");
		assert.equal(ranges.length, 1);
	});

	it("code spans keep their literal whitespace (pre): no collapse", () => {
		mount(`<div data-session-find-root=""><pre>a  b</pre><p>a b</p></div>`);
		assert.equal(sessionFindRanges(document.body as unknown as HTMLElement, "a  b").length, 1);
		assert.equal(sessionFindRanges(document.body as unknown as HTMLElement, "a b").length, 1);
	});

	it("empty query returns no ranges", () => {
		mount(`<div data-session-find-root=""><p>text</p></div>`);
		assert.equal(sessionFindRanges(document.body as unknown as HTMLElement, "").length, 0);
	});

	it("identity survives text appended after the match (streaming)", () => {
		mount(`<div data-session-find-root=""><p>findme and more to come</p></div>`);
		const [range] = sessionFindRanges(document.body as unknown as HTMLElement, "findme");
		const identity = sessionRangeIdentity(range!);
		const p = document.querySelector("p")!;
		p.firstChild!.textContent = "findme and more text streamed in";
		const [again] = sessionFindRanges(document.body as unknown as HTMLElement, "findme");
		assert.ok(sameSessionRange(again!, identity), "same node/offsets: refresh holds the active match");
	});

	it("a collapsed space carries both original boundaries across inline elements", () => {
		mount('<div data-session-find-root=""><p>älter  <i>   Übung</i></p></div>');
		const [range] = sessionFindRanges(document.body, "älter übung");
		assert.equal(range?.startContainer.textContent, "älter  ");
		assert.equal(range?.startOffset, 0);
		assert.equal(range?.endContainer.textContent, "   Übung");
		assert.equal(range?.endOffset, 8);
		assert.equal(sessionFindRanges(document.body, "älter  übung").length, 0);
	});
});

describe("session search index", () => {
	const consume = (scan: ReturnType<ReturnType<typeof createSessionFindIndex>["scan"]>) => {
		for (let step = scan.next(); ; step = scan.next()) if (step.done) return step.value;
	};
	const change = (type: MutationRecord["type"], target: Node, attributeName: string | null = null) =>
		({ type, target, attributeName, oldValue: null, addedNodes: [], removedNodes: [] } as unknown as MutationRecord);

	it("keeps existing block ranges while prepending history and rescans only the edited block", () => {
		const fixture = parseHTML(`<div data-session-find-root data-session-find-transcript>
			<div data-session-find-group><div><p>recent needle</p></div></div>
			<div><p>another needle</p></div>
		</div>`);
		const root = fixture.document.querySelector<HTMLDivElement>("[data-session-find-transcript]")!;
		const styled = fixture.window as unknown as Window;
		const saved = styled.getComputedStyle;
		const visits = new Map<Element, number>();
		styled.getComputedStyle = (element) => {
			visits.set(element, (visits.get(element) ?? 0) + 1);
			return { display: "block", whiteSpace: "normal" } as CSSStyleDeclaration;
		};
		try {
			const index = createSessionFindIndex(root);
			const first = consume(index.scan("needle"))!;
			assert.equal(first.length, 2);
			const recent = root.querySelector("p")!;
			const recentVisits = visits.get(recent);
			assert.equal(consume(index.scan("recent"))!.length, 1);
			assert.equal(visits.get(recent), recentVisits, "typing reuses normalized text and DOM mapping");

			const latest = consume(index.scan("needle"))!;
			const old = fixture.document.createElement("div");
			old.textContent = "older needle";
			root.prepend(old);
			assert.equal(index.invalidate([change("childList", root)]), true);
			const all = consume(index.scan("needle"))!;
			assert.equal(all.length, 3);
			assert.equal(all[1], latest[0]);
			assert.equal(all[2], latest[1]);
			assert.equal(visits.get(recent), recentVisits);

			(recent.firstChild as Text).data = "replacement text";
			assert.equal(index.invalidate([change("characterData", recent.firstChild!)]), true);
			const edited = consume(index.scan("needle"))!;
			assert.equal(edited.length, 2);
			assert.equal(edited[1], all[2]);
			assert.ok(visits.get(recent)! > recentVisits!);
		} finally {
			styled.getComputedStyle = saved;
		}
	});

	it("restarts a sliced scan if visibility or text changes before it finishes", () => {
		document.body.innerHTML = `<div data-session-find-root>${"<p>needle</p>".repeat(130)}</div>`;
		const root = document.body.firstElementChild as HTMLElement;
		const index = createSessionFindIndex(root);
		const interrupted = index.scan("needle");
		assert.equal(interrupted.next().done, false);
		root.hidden = true;
		index.invalidate([change("attributes", root, "hidden")]);
		assert.equal(consume(interrupted), null);
		assert.deepEqual(consume(index.scan("needle")), []);
	});
});

for (const scenario of ["fresh", "next", "previous", "reopen"] as const) it({
	fresh: "Find waits for a complete count before jumping to the oldest match of a new query",
	next: "Find keeps the result chosen with Next before the oldest result loads",
	previous: "Find keeps the result chosen with Previous before the oldest result loads",
	reopen: "Find cancels a replaced or closed query and reopens without scrolling",
}[scenario], async () => {
	document.body.innerHTML = '<div id="session-find-fixture"></div>';
	Object.defineProperty(document, "oninput", { configurable: true, value: null });
	const restore = installModalDom(dom);
	const inputProto = dom.window.HTMLInputElement.prototype;
	const savedSelect = Object.getOwnPropertyDescriptor(inputProto, "select");
	Object.defineProperty(inputProto, "select", { configurable: true, value() {} });
	const frames = new Map<number, FrameRequestCallback>();
	let frameId = 0;
	window.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
	window.cancelAnimationFrame = (id) => { frames.delete(id); };
	const restoreReactAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const host = document.getElementById("session-find-fixture")!;
	const view = createRoot(host);
	const scope = () => host.querySelector<HTMLElement>("[data-session-find-root]")!;
	const input = () => host.querySelector<HTMLInputElement>("input")!;
	const count = () => host.querySelector("output")?.textContent;
	const until = async (ready: () => boolean) => {
		for (let i = 0; i < 25 && !ready(); i++) await act(async () => {
			const callbacks = [...frames.values()];
			frames.clear();
			for (const callback of callbacks) callback(performance.now());
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		assert.ok(ready(), `last Find count: ${count()}`);
	};
	const open = async () => act(async () => {
		window.dispatchEvent(new dom.window.CustomEvent(kbdEventForAction("find")));
	});
	const type = async (query: string) => act(async () => {
		const field = input();
		// Linkedom returns null where Chromium exposes the implicit "text" type.
		field.type = "text";
		Object.getOwnPropertyDescriptor(inputProto, "value")!.set!.call(field, query);
		field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	const close = async () => act(async () => {
		host.querySelector<HTMLButtonElement>('[aria-label="Close Find"]')!.click();
	});
	let requested = 0;
	let loadOlder: () => void = () => {};
	const jumps: number[] = [];
	// Geometry stub for the real scrollSessionTarget call. Distinguish the
	// actual passage scrolled to from mere changes to the displayed count.
	const originalCreateRange = Object.getOwnPropertyDescriptor(document, "createRange");
	Object.defineProperty(document, "createRange", { configurable: true, value: () => ({
		setStart(this: Range, node: Node, offset: number) { Object.assign(this, { startContainer: node, startOffset: offset }); },
		setEnd(this: Range, node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); },
		getBoundingClientRect(this: Range) { return { top: Number(this.startContainer.parentElement?.dataset.findTop) }; },
	}) });
	function Fixture() {
		const [renderFrom, setRenderFrom] = useState(2);
		const [gapStart, setGapStart] = useState<number>();
		const restoreGap = useCallback(() => { if (scenario === "fresh") setGapStart(1); }, []);
		const transcript = useRef<HTMLDivElement>(null);
		const scroll = useRef({ scrollRef: Object.assign(() => {}, { current: null as HTMLElement | null }), stopScroll: () => {} });
		const reportTranscript = useCallback((element: HTMLDivElement | null) => {
			transcript.current = scroll.current.scrollRef.current = element;
			if (element) {
				element.scrollTop = 0;
				element.scrollTo = ((options: ScrollToOptions) => { jumps.push(options.top!); }) as typeof element.scrollTo;
			}
		}, []);
		const loadMore = useCallback(() => {
			requested++;
			loadOlder = () => gapStart === undefined ? setRenderFrom(from => from - 1) : setGapStart(undefined);
		}, [gapStart]);
		return <>
			<SessionFind scopeRef={transcript} scrollContextRef={scroll} history={{ renderFrom, gapStart, loadMore, finish: restoreGap }} />
			<div ref={reportTranscript} data-session-find-root="" data-session-find-transcript="">
				{renderFrom === 0 && <p data-find-top="116">oldest needle oldest-only</p>}
				{renderFrom <= 1 && gapStart === undefined && <p data-find-top="316">middle needle</p>}
				<p data-find-top="516">newest needle</p>
			</div>
		</>;
	}
	try {
		await act(async () => view.render(<Fixture />));
		await open();
		assert.ok(input());
		assert.equal(count(), "");
		assert.equal(requested, 0);
		assert.equal(scope().childElementCount, 1);

		const retained = scenario === "reopen";
		if (retained) {
			await type("not-the-final-query");
			assert.equal(frames.size, 1);
		}
		await type(retained ? "oldest-only" : "needle");
		assert.equal(count(), "…");
		if (retained) {
			await close();
			await act(async () => new Promise((resolve) => setTimeout(resolve, 12)));
			assert.equal(requested, 0, "closing cancels a search before its older-history request");
			await open();
		}

		await until(() => count() === (retained ? "0/0+" : "1/1+") && requested === 1);
		assert.deepEqual(jumps, [], "the newest result is provisional, not a jump");
		await act(async () => loadOlder());
		await until(() => count() === (retained ? "0/0+" : "2/2+") && requested === 2);
		assert.deepEqual(jumps, [], "the middle result is also provisional");
		const navigated = scenario === "next" || scenario === "previous";
		if (navigated) {
			const label = scenario === "next" ? "Next match" : "Previous match";
			await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
			assert.equal(count(), "1/2+");
			assert.deepEqual(jumps, [300], "the learner chooses the middle result while the count is partial");
		}
		await act(async () => loadOlder());
		const finalCount = retained ? "1/1" : navigated ? "2/3" : "1/3";
		await until(() => count() === finalCount);
		assert.equal(scope().childElementCount, 3);
		const expectedJumps = retained ? [] : navigated ? [300] : [100];
		assert.deepEqual(jumps, expectedJumps, "complete search only scrolls for a fresh, unnavigated query");
		await close();
		await open();
		if (scenario === "fresh") {
			await until(() => count() === "1/2+" && requested === 3);
			assert.deepEqual(jumps, expectedJumps, "even a gap with the oldest result mounted is partial");
			await act(async () => loadOlder());
		}
		await until(() => count() === finalCount);
		assert.deepEqual(jumps, expectedJumps, "reopening does not scroll to the retained match");
		assert.equal(requested, scenario === "fresh" ? 3 : 2, "reopening only requests unmounted history");
		if (retained) {
			await act(async () => {
				const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
				Object.defineProperty(event, "key", { value: "Enter" });
				input().dispatchEvent(event);
				assert.ok(event.defaultPrevented, "Find's Enter never submits the lesson");
			});
			assert.equal(count(), "1/1", "keyboard navigation wraps within the oldest-only hit");
			assert.deepEqual(jumps, [100]);
		}
	} finally {
		await act(async () => view.unmount());
		if (originalCreateRange) Object.defineProperty(document, "createRange", originalCreateRange);
		else Reflect.deleteProperty(document, "createRange");
		if (savedSelect) Object.defineProperty(inputProto, "select", savedSelect);
		else Reflect.deleteProperty(inputProto, "select");
		restore();
		if (restoreReactAct) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", restoreReactAct);
		else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
	}
});

it("Find uses the history fallback only when its focused Load opener disappears", async () => {
	document.body.innerHTML = '<div id="find-focus-fixture"></div>';
	const restore = installModalDom(dom);
	const inputProto = dom.window.HTMLInputElement.prototype;
	const savedSelect = Object.getOwnPropertyDescriptor(inputProto, "select");
	Object.defineProperty(inputProto, "select", { configurable: true, value() {} });
	const restoreReactAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const host = document.getElementById("find-focus-fixture")!;
	const view = createRoot(host);
	let consumeOlder: () => void = () => {};
	let fallbacks = 0;
	function Fixture() {
		const [renderFrom, setRenderFrom] = useState(1);
		const transcript = useRef<HTMLDivElement>(null);
		const scroll = useRef(null);
		const loadButton = useRef<HTMLButtonElement>(null);
		const followingButton = useRef<HTMLButtonElement>(null);
		const anchor = useRef<HTMLParagraphElement>(null);
		const restoreLoadFocus = useCallback(() => {
			fallbacks++;
			anchor.current?.focus({ preventScroll: true });
		}, []);
		consumeOlder = () => setRenderFrom(0);
		return <>
			<SessionFind scopeRef={transcript} scrollContextRef={scroll}
				history={{ renderFrom, loadMore: consumeOlder, loadButton, followingButton, restoreLoadFocus }} />
			<div ref={transcript} data-session-find-root="" data-session-find-transcript="">
				{renderFrom > 0 && <button ref={loadButton} data-load="">Load earlier messages</button>}
				<p ref={anchor} data-anchor="" tabIndex={-1}>A retained response</p>
				{renderFrom > 0 && <button ref={followingButton} data-following="">Load following messages</button>}
				<button data-other="">Unrelated control</button>
			</div>
		</>;
	}
	try {
		for (const scenario of ["kept", "removed earlier", "removed following", "focus elsewhere", "different opener"]) {
			await act(async () => view.render(<Fixture key={scenario} />));
			const load = host.querySelector<HTMLButtonElement>("[data-load]")!;
			const other = host.querySelector<HTMLButtonElement>("[data-other]")!;
			const following = host.querySelector<HTMLButtonElement>("[data-following]")!;
			const opener = scenario === "different opener" ? other : scenario === "removed following" ? following : load;
			opener.focus();
			await act(async () => { window.dispatchEvent(new dom.window.CustomEvent(kbdEventForAction("find"))); });
			const find = host.querySelector<HTMLInputElement>("input")!;
			assert.equal(document.activeElement, find);
			if (scenario !== "kept") await act(async () => consumeOlder());
			assert.equal(document.activeElement, find, "history adoption itself leaves Find focused");
			if (scenario === "focus elsewhere") other.focus();
			await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close Find"]')!.click());
			const expected = scenario === "kept" ? load : scenario.startsWith("removed") ? host.querySelector("[data-anchor]") : other;
			assert.equal(document.activeElement, expected, scenario);
		}
		assert.equal(fallbacks, 2, "either disappeared Load opener of an active Find session can use the fallback");
	} finally {
		await act(async () => view.unmount());
		if (savedSelect) Object.defineProperty(inputProto, "select", savedSelect);
		else Reflect.deleteProperty(inputProto, "select");
		restore();
		if (restoreReactAct) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", restoreReactAct);
		else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
	}
});

describe("sessionFindHasForegroundLayer — the one-Esc law", () => {
	const mount = (html: string): void => {
		document.body.innerHTML = html;
	};

	it("no surfaced layer when only session content exists", () => {
		mount(`<div data-testid="user-message"><p>needle</p></div>`);
		assert.equal(sessionFindHasForegroundLayer(document), false);
	});

	it("a surfaced menu/dialog/cheat sheet outranks the Find bar", () => {
		for (const html of [
			'<div data-lh-menu></div>',
			'<div data-testid="cheat-sheet"></div>',
			'<div role="dialog"></div>',
			'<div data-radix-popper-content-wrapper></div>',
		]) {
			mount(html);
			assert.equal(sessionFindHasForegroundLayer(document), true, html);
		}
	});

	it("a closed Radix layer is not surfaced", () => {
		mount(`<div role="dialog" data-state="closed"></div>`);
		assert.equal(sessionFindHasForegroundLayer(document), false);
	});
});

describe("injectFindStyles — ::highlight rules ship outside the PostCSS pipeline", () => {
	const mount = (html: string): void => {
		document.body.innerHTML = html;
	};

	it("injects both rules once, idempotently", () => {
		document.head.innerHTML = "";
		injectFindStyles();
		injectFindStyles();
		const styles = [...document.querySelectorAll("style")];
		assert.equal(styles.length, 1, "one style element, never duplicated");
		const css = styles[0]!.textContent ?? "";
		assert.ok(css.includes("::highlight(lh-session-find) {"));
		assert.ok(css.includes("::highlight(lh-session-find-active) {"));
	});
});

describe("clearSessionFindHighlights — browser-API shaped, linkedom-safe", () => {
	const mount = (html: string): void => {
		document.body.innerHTML = html;
	};
	it("clears registered highlights without touching the DOM", () => {
		mount(`<div data-session-find-root=""><p>needle</p></div>`);
		const [range] = sessionFindRanges(document.body as unknown as HTMLElement, "needle");
		// linkedom ships no Highlight constructor — the publisher guards on it.
		(CSS as { highlights?: Map<string, unknown> }).highlights = new Map([["lh-session-find", {}]]);
		clearSessionFindHighlights();
		assert.equal((CSS as { highlights?: Map<string, unknown> }).highlights!.size, 0);
		assert.ok(range!, "a range existed and the DOM beneath it is untouched");
	});
});

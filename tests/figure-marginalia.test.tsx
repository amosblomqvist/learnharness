import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SessionMermaidContext } from "../components/session-overlay.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { VisualOutputCard } from "../components/artifacts/visual-card.tsx";
import { FigureMarginalia, FigurePopover, SessionFigureContext } from "../components/figure-marginalia.tsx";
import type { SessionFigure } from "../src/core/index.ts";
import type { QuizToolInput } from "../src/core/question-core.ts";

let root: Root | undefined;
let cleanup: (() => void) | undefined;

function setupDom() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const style = (element: HTMLElement) => ({
		display: element.style.display || "block",
		visibility: element.style.visibility || "visible",
		opacity: element.style.opacity || "1",
		position: element.style.position || "static",
		overflow: element.style.overflow || "visible",
		paddingLeft: "0px",
		paddingRight: "0px",
		marginLeft: "0px",
		marginRight: "0px",
		borderLeftWidth: "0px",
		borderRightWidth: "0px",
	});
	const globals = {
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		CustomEvent: dom.window.CustomEvent,
		MutationObserver: dom.window.MutationObserver,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
		getComputedStyle: style,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { getComputedStyle: style, innerWidth: 1200 });
	root = createRoot(dom.document.querySelector("#root")!);
	let controller!: InteractionLayersController;
	function Probe() {
		controller = useInteractionLayers();
		return null;
	}
	async function render(node: React.ReactNode) {
		await act(async () =>
			root!.render(
				<InteractionLayersProvider>
					<Probe />
					{node}
				</InteractionLayersProvider>,
			),
		);
	}
	cleanup = () => {
		for (const [k, d] of saved) {
			if (d) Object.defineProperty(globalThis, k, d);
			else Reflect.deleteProperty(globalThis, k);
		}
	};
	return { dom, render, controller: () => controller };
}

afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	cleanup?.();
	cleanup = undefined;
});

const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><title>Wiring PLC</title><rect width="120" height="80"/></svg>';

const FIG_ONE: SessionFigure = {
	id: "visual:s1:1",
	index: 1,
	kind: "visual",
	label: "Wiring PLC",
	svg: SAMPLE_SVG,
	messageId: "s1",
	inverted: true,
	invertible: true,
};

const QUIZ_INPUT: QuizToolInput = {
	type: "check",
	nodeId: "n1",
	question: "What happens when the switch opens?",
	options: [{ label: "Current stops", value: "stop" }, { label: "Current doubles", value: "double" }],
	correctAnswer: "stop",
	explanation: "Open circuit blocks current.",
};

describe("FigureMarginalia", () => {
	it("renders visual SVGs via SvgImage boundary, shows Pin · 1/2, gates prev/next on total > 1, and triggers callbacks", async () => {
		const f = setupDom();
		let prevs = 0;
		let nexts = 0;
		let unpins = 0;
		const opened: Array<{ svg: string; inverted: boolean }> = [];

		await f.render(
			<SessionMermaidContext.Provider
				value={{
					openMermaid: () => {},
					openFigure: (svg, inverted) => opened.push({ svg, inverted }),
				}}
			>
				<FigureMarginalia
					figure={FIG_ONE}
					total={2}
					onPrev={() => prevs++}
					onNext={() => nexts++}
					onUnpin={() => unpins++}
				/>
			</SessionMermaidContext.Provider>,
		);

		const card = document.querySelector('[data-testid="figure-marginalia-card"]')!;
		assert.ok(card);
		assert.match(card.textContent!, /Pin · 1\/2/);
		assert.match(card.textContent!, /Wiring PLC/);
		const stage = card.querySelector("img");
		assert.ok(stage, "renders figure through img boundary");
		assert.ok(stage.getAttribute("src")!.startsWith("data:image/svg+xml;charset=utf-8,"));
		assert.equal(card.querySelector('[data-testid="figure-stage"] svg'), null, "never injects raw visual SVG into DOM");

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="figure-prev"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="figure-next"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="figure-unpin"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="figure-marginalia-expand"]')!.click();
		});

		assert.equal(prevs, 1);
		assert.equal(nexts, 1);
		assert.equal(unpins, 1);
		assert.deepEqual(opened, [{ svg: SAMPLE_SVG, inverted: true }]);

		await f.render(
			<FigureMarginalia figure={FIG_ONE} total={1} onPrev={() => {}} onNext={() => {}} onUnpin={() => {}} />,
		);
		assert.equal(document.querySelector('[data-testid="figure-prev"]'), null);
		assert.equal(document.querySelector('[data-testid="figure-next"]'), null);
	});
});

describe("FigurePopover", () => {
	it("renders details, triggers pin toggle and switcher, and closes on Escape via InteractionLayersProvider", async () => {
		const f = setupDom();
		let closed = 0;
		let toggled = 0;
		let nexts = 0;

		await f.render(
			<FigurePopover
				figure={FIG_ONE}
				total={2}
				pinned={false}
				canPin={true}
				onPrev={() => {}}
				onNext={() => nexts++}
				onTogglePin={() => toggled++}
				onClose={() => closed++}
			/>,
		);

		const pop = document.querySelector<HTMLElement>('[data-testid="figure-popover"]')!;
		assert.ok(pop);
		assert.match(pop.textContent!, /Figure 1\/2/);
		assert.match(pop.textContent!, /Wiring PLC/);

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="figure-popover-pin"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="figure-popover-next"]')!.click();
		});
		assert.equal(toggled, 1);
		assert.equal(nexts, 1);

		const event = new f.dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "Escape" });
		await act(async () => {
			f.controller().captureKeyDown(event as unknown as KeyboardEvent);
			pop.dispatchEvent(event);
		});
		assert.equal(closed, 1);
	});
});

describe("QuestionDock figure reference chip", () => {
	it("omits question-figure-ref when omitted, and renders pinned vs View states when provided", async () => {
		const f = setupDom();
		let clicks = 0;

		await f.render(
			<QuestionDock
				toolName="quiz"
				toolCallId="q1"
				input={QUIZ_INPUT}
				expanded
				onExpand={() => {}}
				onSubmit={() => {}}
				dictationClaim={false}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="question-figure-ref"]'), null);

		await f.render(
			<QuestionDock
				toolName="quiz"
				toolCallId="q1"
				input={QUIZ_INPUT}
				expanded
				onExpand={() => {}}
				onSubmit={() => {}}
				dictationClaim={false}
				figureReference={{ index: 1, total: 2, label: "Wiring PLC", pinnedVisible: true, onClick: () => clicks++ }}
			/>,
		);
		const chip = document.querySelector<HTMLButtonElement>('[data-testid="question-figure-ref"]')!;
		assert.ok(chip);
		assert.match(chip.textContent!, /Figure 1\/2 · Wiring PLC \(pinned\)/);
		await act(async () => chip.click());
		assert.equal(clicks, 1);

		await f.render(
			<QuestionDock
				toolName="quiz"
				toolCallId="q1"
				input={QUIZ_INPUT}
				expanded
				onExpand={() => {}}
				onSubmit={() => {}}
				dictationClaim={false}
				figureReference={{ index: 1, total: 2, label: "Wiring PLC", pinnedVisible: false, onClick: () => clicks++ }}
			/>,
		);
		assert.match(document.querySelector('[data-testid="question-figure-ref"]')!.textContent!, /Figure 1\/2 · Wiring PLC · View/);
	});
});

describe("VisualOutputCard transcript pin button", () => {
	it("omits visual-pin outside SessionFigureContext and calls pinFigureByMatch inside it", async () => {
		const outsideHtml = renderToStaticMarkup(<VisualOutputCard output={{ svg: SAMPLE_SVG }} messageId="s1" />);
		assert.equal(outsideHtml.includes('data-testid="visual-pin"'), false);

		const f = setupDom();
		const pinnedMatches: Array<{ messageId?: string; snapshotId?: string; chart?: string }> = [];
		await f.render(
			<SessionFigureContext.Provider
				value={{
					activeFigureId: "visual:s1:1",
					pinned: true,
					pinFigureByMatch: (match) => pinnedMatches.push(match),
				}}
			>
				<VisualOutputCard output={{ svg: SAMPLE_SVG }} messageId="s1" />
			</SessionFigureContext.Provider>,
		);

		const btn = document.querySelector<HTMLButtonElement>('[data-testid="visual-pin"]');
		assert.ok(btn);
		await act(async () => btn.click());
		assert.deepEqual(pinnedMatches, [{ messageId: "s1" }]);
	});
});

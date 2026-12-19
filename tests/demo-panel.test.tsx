import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { SubagentSteerCard } from "../components/artifacts/steer-card";
import { isInteractionElementVisible } from "../components/interaction-layers";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "../components/right-panel";
import { buildSubagentSteer, setSteerUiInverted } from "../src/core/contracts";
import { projectView } from "../src/core/view";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const html = "<!doctype html><body><button>Demo control</button></body>";
const first = buildSubagentSteer({ id: "j1", kind: "demo", toolCallId: "c1" }, { title: "Oscillator", html, tested: true });
const second = buildSubagentSteer({ id: "j2", kind: "demo", toolCallId: "c2" }, { title: "Interference", html, tested: true });
const messages = projectView(setSteerUiInverted([first, second], second.id, true));

function Session({ id = "first", count = 2 }: { id?: string; count?: number }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: id, panelView: ["session", id], bodyRef: body, frameRef: frame, panelRef: region });
	return <div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} />
		<div ref={body} data-page-main-body="" data-testid="transcript">
			{messages.slice(0, count).map(message => <SubagentSteerCard key={message.id} message={message} pageTarget={target} />)}
			<SurfaceRegion target={target} />
		</div>
	</div><RightPanelRegion regionRef={region} /></div>;
}

const visible = (element: HTMLElement) => Boolean(isInteractionElementVisible(element));
const open = (title: string) => `[aria-label="Open ${title} in right panel"]`;
const close = (title: string) => `[aria-label="Close ${title}"]`;
const panelIframe = '[data-right-panel] [data-testid="demo-iframe"]';
const inlineIframe = '[data-testid="transcript"] [data-testid="demo-iframe"]';

it("opens demos lazily in separate tabs and moves the same iframe to and from the transcript", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session count={1} />);
	try {
		const { document, click, render } = fixture;
		const button = (selector: string) => document.querySelector<HTMLElement>(selector)!;
		const frames = () => [...document.querySelectorAll<HTMLIFrameElement>(panelIframe)];
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);
		assert.equal(document.querySelectorAll("iframe").length, 0);
		assert.equal(panel.getSnapshot().visible, false);
		await click(button(open("Oscillator")));
		const [oscillator] = frames();
		assert.ok(oscillator);
		assert.equal(oscillator.getAttribute("sandbox"), "allow-scripts");
		assert.match(oscillator.getAttribute("srcdoc")!, /demo-resize.*\n[\s\S]*demo-error/);
		assert.equal(oscillator.getAttribute("scrolling"), "auto");
		assert.ok(!oscillator.style.filter, "inversion off by default");
		assert.ok(document.querySelector('[data-right-panel] [data-testid="demo-download"]'));
		assert.ok(document.querySelector('[data-right-panel] [data-testid="toggle-invert-demo-brightness"]'));
		assert.ok(visible(button(open("Oscillator"))));
		await render(<Session />);
		assert.deepEqual(frames(), [oscillator], "delivery doesn't open or change tabs");
		await click(button(open("Interference")));
		const [firstFrame, interference] = frames();
		assert.equal(firstFrame, oscillator);
		assert.ok(interference);
		assert.equal(interference.style.filter, "invert(1) hue-rotate(180deg)", "existing saved inversion applies in the panel");
		assert.ok(!visible(oscillator));
		assert.ok(visible(interference));
		await click(button(open("Oscillator")));
		assert.equal(frames().length, 2);
		assert.ok(visible(oscillator));
		await click(button('[aria-label="Hide right panel"]'));
		assert.ok(!visible(oscillator));
		await click(button(open("Oscillator")));
		assert.ok(visible(oscillator));
		await click(button('[aria-label="Show Oscillator inline"]'));
		assert.equal(document.querySelector(inlineIframe), oscillator);
		assert.equal(oscillator.getAttribute("scrolling"), "no");
		assert.ok(!visible(button(open("Oscillator"))));
		assert.ok(visible(interference), "the other demo stays open");
		await click(button('[aria-label="Pin Oscillator to right panel"]'));
		assert.deepEqual(frames(), [interference, oscillator]);
		assert.equal(oscillator.getAttribute("scrolling"), "auto");
		assert.ok(visible(button(open("Oscillator"))));
		await click(button(close("Oscillator")));
		assert.ok(!oscillator.isConnected);
		assert.deepEqual(frames(), [interference]);
		assert.equal(panel.getLayout().entries.length, 0, "demo openings are not saved layout intents");
		await click(button(open("Oscillator")));
		assert.equal(frames().length, 2);
		assert.notEqual(frames()[1], oscillator, "Close ends the live instance");
		await render(<Session id="other" />);
		assert.equal(document.querySelectorAll("iframe").length, 0, "no demo crosses the exact session boundary");
		assert.equal(findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().entries.length, 0);
	} finally { await fixture.close(); }
});

it("Open can request room in a narrow desktop window without mounting a second iframe", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session />);
	try {
		const { document, click } = fixture;
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);
		let expands = 0;
		await act(async () => panel.setNarrow(true, () => { expands++; }));
		const trigger = document.querySelector<HTMLButtonElement>(open("Oscillator"))!;
		await click(trigger);
		assert.equal(expands, 1);
		assert.equal(panel.getSnapshot().visible, false);
		const iframe = document.querySelector(panelIframe);
		assert.ok(iframe);
		await act(async () => panel.setNarrow(false));
		assert.equal(panel.getSnapshot().visible, true);
		assert.equal(document.querySelector(panelIframe), iframe);
	} finally { await fixture.close(); }
});

import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { SubagentSteerCard } from "../components/artifacts/steer-card";
import { isInteractionElementVisible } from "../components/interaction-layers";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "../components/right-panel";
import { SessionModel } from "../components/session-core";
import { transcriptEntryIdentity } from "../components/transcript-entry-identity";
import { renderTranscriptFlow } from "../components/transcript-flow";
import { buildSubagentSteer, setSteerUiInverted } from "../src/core/contracts";
import { projectView } from "../src/core/view";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const html = "<!doctype html><body><button>Demo control</button></body>";
const first = buildSubagentSteer({ id: "j1", kind: "demo", toolCallId: "c1" }, { title: "Oscillator", html, tested: true });
const second = buildSubagentSteer({ id: "j2", kind: "demo", toolCallId: "c2" }, { title: "Interference", html, tested: true });
const record = setSteerUiInverted([first, second], second.id, true);
const messages = projectView(record);

function Session({ id = "first", count = 2, model, withPanel = true }: { id?: string; count?: number; model?: SessionModel; withPanel?: boolean }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: id, panelView: ["session", id], bodyRef: body, frameRef: frame, panelRef: region });
	const state = model?.getState();
	const keys = transcriptEntryIdentity(state?.canonicalMessages ?? record);
	return <div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} />
		<div ref={body} data-page-main-body="" data-testid="transcript">
			{renderTranscriptFlow((state?.messages ?? messages).slice(0, count).map((message, index) => {
				const key = keys.group(message, index);
				return { key, entries: [{ key, kind: "block", rail: true, node: <SubagentSteerCard message={message} pageTarget={target} /> }] };
			}))}
			<SurfaceRegion target={target} />
		</div>
	</div>{withPanel && <RightPanelRegion regionRef={region} />}</div>;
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
		assert.match(document.querySelector('[data-testid="transcript"] [role="status"]')?.textContent ?? "", /Widen the window/);
		const iframe = document.querySelector(panelIframe);
		assert.ok(iframe);
		await act(async () => panel.setNarrow(false));
		assert.equal(panel.getSnapshot().visible, true);
		assert.equal(document.querySelector(panelIframe), iframe);
		assert.equal(document.querySelector('[data-testid="transcript"] [role="status"]'), null);
	} finally { await fixture.close(); }
});

it("a live page with no right panel does not advertise an actionable Open button", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session withPanel={false} />);
	try {
		assert.ok(findCurrentSurfaceBoundary(fixture.document));
		assert.equal(fixture.document.querySelector<HTMLButtonElement>(open("Oscillator"))?.disabled, true);
	} finally { await fixture.close(); }
});

for (const prefetch of ["skipped", "missing steer", "HTTP failure"] as const) {
	it(`an open streamed demo survives reattach (${prefetch}) and canonical settlement`, { timeout: 5000 }, async () => {
		const attaching = Promise.withResolvers<void>();
		const replayed = Promise.withResolvers<void>();
		let stream!: ReadableStreamDefaultController<Uint8Array>, settled = false;
		const response = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
		let observeReplay = false;
		const model = new SessionModel({ chatId: "first", initialMessages: [], onChange() {
			if (observeReplay && model.getState().nativeMessages.some(message => message.id === first.id)) replayed.resolve();
		}, fetch: async url => {
			if (String(url).endsWith("/stream")) {
				attaching.resolve();
				return new Response(response);
			}
			if (settled) return Response.json({ messages: [first] });
			return prefetch === "HTTP failure" ? new Response("Offline", { status: 503 }) : Response.json({ messages: [] });
		} });
		const event = { type: "message_start", message: first };
		model.applyWireEvent(event);
		const tree = <Session model={model} />;
		const fixture = await mountPluginChrome({ activate() {} }, tree);
		const refresh = () => fixture.render(React.cloneElement(tree));
		try {
			const { document, click } = fixture;
			await click(document.querySelector<HTMLButtonElement>(open("Oscillator"))!);
			const iframe = document.querySelector(panelIframe);
			assert.ok(iframe);
			const connection = model.resumeStream(prefetch !== "skipped");
			await attaching.promise;
			assert.equal(model.getState().nativeMessages.length, 0, "the replay starts with clean native state");
			await refresh();
			assert.equal(document.querySelector(panelIframe), iframe, "no new stream event has arrived yet");
			observeReplay = true;
			const encoder = new TextEncoder();
			stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			await replayed.promise;
			await refresh();
			assert.equal(document.querySelector(panelIframe), iframe);
			assert.equal(document.querySelectorAll(open("Oscillator")).length, 1, "replay takes over the same card");
			settled = true;
			stream.enqueue(encoder.encode("data: [DONE]\n\n"));
			stream.close();
			await connection;
			assert.equal(model.getState().canonicalMessages[0]?.id, first.id);
			await refresh();
			assert.equal(document.querySelector(panelIframe), iframe, "adopting the same steer preserves the tab's live iframe");
			model.setMessages([]);
			await refresh();
			assert.equal(document.querySelector(panelIframe), null, "a definitive removal retires the rendered demo");
		} finally { model.stop(); await fixture.close(); }
	});
}

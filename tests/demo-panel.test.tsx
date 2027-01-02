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
import { useDemoTranscriptRows, useRestoredDemoPanels } from "../components/demo-transcript";
import { historyWindow } from "../components/progressive-history";
import { rightPanelLayouts } from "../components/right-panel-layout";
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

function Session({ id = "first", count = 2, model, withPanel = true, historyFrom = 0 }: { id?: string; count?: number; model?: SessionModel; withPanel?: boolean; historyFrom?: number }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: id, panelView: ["session", id], bodyRef: body, frameRef: frame, panelRef: region });
	const state = model?.getState();
	const canonical = state?.canonicalMessages ?? record.slice(0, count);
	const keys = transcriptEntryIdentity(canonical);
	const { rows, reportDemoOpen } = useDemoTranscriptRows(state?.messages ?? messages.slice(0, count), state?.replayDemoIds ?? [], target);
	const restored = useRestoredDemoPanels(canonical, state?.nativeMessages ?? canonical, !state || state.status === "ready" && state.reconciliation === "ready", target);
	const visible = historyWindow(rows, historyFrom, canonical.length, restored).rows;
	return <div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} />
		<div ref={body} data-page-main-body="" data-testid="transcript">
			{renderTranscriptFlow(visible.map(({ message, index }) => {
				const key = keys.group(message, index ?? -1);
				return { key, entries: [{ key, kind: "block", rail: true, node: <SubagentSteerCard message={message} pageTarget={target}
					demoSourcePending={index === undefined} restoreDemo={restored.has(message.id)} onDemoOpen={reportDemoOpen} /> }] };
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
		const footer = oscillator.nextElementSibling;
		assert.ok(footer && footer.matches('[data-testid="demo-actions"]'));
		assert.ok(footer.querySelector('[data-testid="demo-download"]'));
		assert.ok(footer.querySelector('[data-testid="toggle-invert-demo-brightness"]'));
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
		assert.deepEqual(panel.getLayout().entries, [{ id: ["native-demo", second.id] }], "Close forgets only its own tab");
		await click(button(open("Oscillator")));
		assert.equal(frames().length, 2);
		assert.notEqual(frames()[1], oscillator, "Close ends the live instance");
		await render(<Session id="other" />);
		assert.equal(document.querySelectorAll("iframe").length, 0, "no demo crosses the exact session boundary");
		assert.equal(findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().entries.length, 0);
	} finally { await fixture.close(); }
});

it("keeps a running inline demo, not an unopened card, when Find releases older rows", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session historyFrom={1} />);
	try {
		const { document, click, render } = fixture;
		assert.equal(document.querySelector(open("Oscillator")), null);
		await render(<Session />);
		await click(document.querySelector<HTMLElement>(open("Oscillator"))!);
		await click(document.querySelector<HTMLElement>('[aria-label="Show Oscillator inline"]')!);
		const iframe = document.querySelector(inlineIframe);
		assert.ok(iframe);
		assert.deepEqual(rightPanelLayouts(document).get(["session", "first"]).entries, []);
		await render(<Session historyFrom={1} />);
		assert.equal(document.querySelector(inlineIframe), iframe, "window shrink does not tear down the actual running iframe");
		await render(<Session id="other" historyFrom={1} />);
		assert.equal(iframe.isConnected, false, "it still ends when leaving its session");
	} finally { await fixture.close(); }
});

it("restores the same ordered tabs and selection on return, but not a live iframe or hidden panel visibility", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session />);
	try {
		const { document, click, render } = fixture;
		const button = (selector: string) => document.querySelector<HTMLElement>(selector)!;
		await click(button(open("Oscillator")));
		const firstInstance = document.querySelector(panelIframe)!;
		await click(button(open("Interference")));
		await click(button(open("Oscillator")));
		await click(button('[aria-label="Hide right panel"]'));
		await render(<Session id="other" />);
		assert.equal(document.querySelector(panelIframe), null);
		assert.equal(firstInstance.isConnected, false);
		await render(<Session />);
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);
		assert.equal(panel.getSnapshot().visible, false, "the restored panel remains hidden");
		const entries = panel.getSnapshot().entries;
		assert.deepEqual(entries.map(entry => entry.title), ["Oscillator", "Interference"]);
		assert.equal(panel.getSnapshot().active, entries[0]!.id);
		assert.ok(document.querySelector(panelIframe) !== firstInstance);
		await click(button('[aria-label="Show right panel"]'));
		assert.equal(panel.getSnapshot().visible, true);

		await render(<Session id="other" />);
		await render(<Session count={1} />);
		assert.equal(document.querySelectorAll(panelIframe).length, 1);
		assert.deepEqual(rightPanelLayouts(document).get(["session", "first"]).entries, [{ id: ["native-demo", first.id] }], "definitively deleted demo intent is removed");
		await click(button('[aria-label="Show Oscillator inline"]'));
		assert.ok(document.querySelector(inlineIframe));
		await render(<Session id="other" />);
		await render(<Session count={1} />);
		assert.equal(document.querySelector('iframe'), null, "a demo left inline is not started on return");
		assert.ok(visible(button(open("Oscillator"))));
	} finally { await fixture.close(); }
});

it("does not restore a saved tab from a provisional demo", async () => {
	const model = new SessionModel({ chatId: "first", initialMessages: [] });
	const fixture = await mountPluginChrome({ activate() {} }, <Session id="other" />);
	try {
		const { document, render } = fixture;
		const intent = { id: ["native-demo", first.id] } as const;
		rightPanelLayouts(document).update(["session", "first"], old => ({ ...old, entries: [intent], recent: [intent.id], active: intent.id, visible: true }));
		model.applyWireEvent({ type: "message_start", message: first });
		await render(<Session model={model} />);
		assert.ok(document.querySelector(open("Oscillator")), "the actual provisional card can still be opened manually");
		assert.equal(document.querySelector(panelIframe), null);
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
			assert.equal(model.getState().messages.length, 0, "the render anchor is not a projected transcript message");
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe, "no new stream event has arrived yet");
			assert.equal(document.querySelector<HTMLButtonElement>(open("Oscillator"))?.disabled, true, "no opening without a live source");
			observeReplay = true;
			const encoder = new TextEncoder();
			stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			await replayed.promise;
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe);
			assert.equal(document.querySelectorAll(open("Oscillator")).length, 1, "replay takes over the same card");
			assert.equal(document.querySelector<HTMLButtonElement>(open("Oscillator"))?.disabled, false);
			settled = true;
			stream.enqueue(encoder.encode("data: [DONE]\n\n"));
			stream.close();
			await connection;
			assert.equal(model.getState().canonicalMessages[0]?.id, first.id);
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe, "adopting the same steer preserves the tab's live iframe");
			model.setMessages([]);
			await refresh();
			assert.equal(document.querySelector(panelIframe), null, "a definitive removal retires the rendered demo");
		} finally { model.stop(); await fixture.close(); }
	});
}

for (const end of ["stream failure", "stop", "unconfirmed terminal", "close tab"] as const) {
	it(`an unmatched replay demo retires on ${end}`, { timeout: 5000 }, async () => {
		const waiting = Promise.withResolvers<Response>();
		const model = new SessionModel({ chatId: "first", initialMessages: [], fetch: async url => String(url).endsWith("/stream")
			? waiting.promise : new Response("Offline", { status: 503 }) });
		model.applyWireEvent({ type: "message_start", message: first });
		const tree = () => <Session model={model} />;
		const fixture = await mountPluginChrome({ activate() {} }, tree());
		try {
			const { document, click, render } = fixture;
			await click(document.querySelector<HTMLButtonElement>(open("Oscillator"))!);
			const iframe = document.querySelector(panelIframe);
			assert.ok(iframe);
			const connection = model.resumeStream(false);
			await render(tree());
			assert.ok(document.querySelector(panelIframe) === iframe);
			if (end === "close tab") await click(document.querySelector<HTMLButtonElement>(close("Oscillator"))!);
			else {
				if (end === "stop") model.stop();
				waiting.resolve(end === "unconfirmed terminal" ? new Response("data: [DONE]\n\n") : new Response("Offline", { status: 503 }));
				await connection;
				assert.equal(model.getState().replayDemoIds.length, 0);
			}
			await render(tree());
			assert.equal(document.querySelector(open("Oscillator")), null, "the learner can't reopen a source-less widget");
			assert.equal(iframe.isConnected, false);
		} finally {
			model.stop();
			waiting.resolve(new Response("Offline", { status: 503 }));
			await fixture.close();
		}
	});
}

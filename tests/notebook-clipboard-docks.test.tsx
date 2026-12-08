import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { SessionModel } from "../components/session-core.ts";
import { PluginSubmissionRunner } from "../components/plugin-submission-runner.ts";
import { builtinClipboardSubmission, encodeClipboardImages, submissionImages, type BuiltinSubmissionCapture, type CaptureClipboardSubmission } from "../components/plugin-submission-adapters.ts";
import { buildAnswer, pendingQuestionOf, toClientQuestion, validatePluginBuiltinSubmissionAnswer, type LhMessage, type PluginSubmissionTarget, type QuizToolInput } from "../src/core/index.ts";

// A small, ordinary 1x1 GIF; the DOM harness exercises native paste and the
// preparation/transport boundary, not browser image decoding or model quality.
const imageData = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const photo = (name: string) => new File([Buffer.from(imageData, "base64")], name, { type: "image/gif" });
class FixtureFileReader {
	result: string | null = null;
	onloadend?: () => void;
	private cancelled = false;
	readAsDataURL(file: File) {
		void file.arrayBuffer().then(buffer => {
			if (this.cancelled) return;
			this.result = `data:${file.type};base64,${Buffer.from(buffer).toString("base64")}`;
			this.onloadend?.();
		});
	}
	abort() { this.cancelled = true; this.onloadend?.(); }
}

function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, FileReader: FixtureFileReader, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const host = document.getElementById("root")!;
	const root = createRoot(host);
	return {
		host, root,
		async paste(field: Element, file: File, text = "") {
			const event = new dom.window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [{ kind: "file", type: file.type, getAsFile: () => file }], getData: (type: string) => type === "text/plain" ? text : "" } });
			await act(async () => { field.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, true);
		},
		async close() {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		},
	};
}

const quiz = (question: string): QuizToolInput => ({ type: "check", nodeId: "fixture", question, options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes is correct." });
const thumbLabels = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-testid="pending-images"] img')).map(img => img.getAttribute("alt"));
const editor = (host: HTMLElement) => host.querySelector('[data-file-path-input]')!;
const submitButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

test("select dock keeps mixed text, requires selection, and routes pasted work to thinking; optimistic sibling swap restores the refused draft", async () => {
	const f = fixture();
	const messages: LhMessage[] = [{ id: "question-batch", role: "assistant", content: [
		{ type: "toolCall", id: "a", name: "quiz", arguments: quiz("First?") },
		{ type: "toolCall", id: "b", name: "quiz", arguments: quiz("Second?") },
	], stopReason: "toolUse", timestamp: 1 } as unknown as LhMessage];
	let refuse!: (response: Response) => void;
	const response = new Promise<Response>(resolve => { refuse = resolve; });
	const model = new SessionModel({ chatId: "fixture", initialMessages: messages, fetch: async url => String(url) === "/api/chat" ? response : Response.json({ messages, turnInFlight: false }) });
	let capture: BuiltinSubmissionCapture | undefined;
	const render = () => {
		const pending = pendingQuestionOf(model.getState().nativeMessages);
		f.root.render(pending ? <QuestionDock key={pending.key} toolName="quiz" toolCallId={pending.toolCallId} input={pending.input as QuizToolInput} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("preparation required")}
			initialDraft={model.questionDraft(pending.key)?.form} onSaveDraft={form => model.saveQuestionDraft(pending.key, { form })} imageDraft={model.questionImageDraft(pending.key)} onPrepareSubmission={next => { capture = next; }} /> : null);
	};
	model.onChange = render;
	try {
		await act(async () => render());
		const pending = pendingQuestionOf(model.getState().nativeMessages)!;
		assert.equal(pending.key, "a");
		await f.paste(editor(f.host), photo("steps.gif"));
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(submitButton(f.host).disabled, true, "an image alone cannot answer a select question");
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.equal(capture, undefined);
		await f.paste(editor(f.host), photo("extra.gif"), "My reasoning");
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif", "extra.gif"]);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove extra.gif"]')!.click());
		assert.equal(submitButton(f.host).disabled, true);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[role="radio"]')!.click());
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const captured = capture as BuiltinSubmissionCapture;
		const target: PluginSubmissionTarget = { type: "answer", sessionId: "fixture", sessionKind: "teaching", surfaceTarget: {} as never, channels: ["answer", "thinking"], question: { ...toClientQuestion(captured.question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], captured.isCurrent)!;
		const clipboard = captured.captureImages!();
		const prepared = await attempt.prepare(await attempt.finalize(() => builtinClipboardSubmission(captured.question, captured.capture(), "", clipboard.files, attempt.signal)), messages);
		assert.equal(prepared?.type, "answer");
		if (prepared?.type !== "answer") assert.fail("expected answer");
		const images = submissionImages(prepared, target.channels);
		assert.deepEqual(images, { thinking: [{ type: "image", mimeType: "image/gif", data: imageData }] });
		assert.equal(prepared.thinking.text, "My reasoning");
		const answer = buildAnswer(captured.question, { ...validatePluginBuiltinSubmissionAnswer(captured.question, prepared.answer), thinking: prepared.thinking.text }, pending.tool);
		attempt.deliver();
		let send!: Promise<boolean>;
		await act(async () => { send = model.send({ type: "answer", toolCallId: pending.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, images } }, () => { clipboard.accepted(); attempt.accepted(); }, pending.key, attempt.refused); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "b");
		assert.deepEqual(thumbLabels(f.host), [], "second question never inherits the first's attachments");
		await f.paste(editor(f.host), photo("second.gif"));
		await act(async () => { refuse(new Response("refused", { status: 400 })); assert.equal(await send, false); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "a");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.ok(f.host.querySelector('[role="radio"][aria-checked="true"]'));
	} finally { model.onChange = undefined; await f.close(); }
});

test("open native answer can send just the image on the answer channel", async () => {
	const f = fixture();
	let capture: BuiltinSubmissionCapture | undefined;
	try {
		await act(async () => f.root.render(<QuestionDock toolName="recall" toolCallId="recall" input={{ question: "Derive it", correctAnswer: "Proof" }} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={next => { capture = next; }} />));
		assert.equal(submitButton(f.host).disabled, true);
		await f.paste(editor(f.host), photo("proof.gif"));
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const next = capture as BuiltinSubmissionCapture;
		const prepared = await builtinClipboardSubmission(next.question, next.capture(), "", next.captureImages!().files, new AbortController().signal);
		if (prepared.type !== "answer") assert.fail("expected answer");
		assert.doesNotThrow(() => validatePluginBuiltinSubmissionAnswer(next.question, prepared.answer));
		assert.deepEqual(submissionImages(prepared, ["answer", "thinking"]), { answer: [{ type: "image", mimeType: "image/gif", data: imageData }] });
	} finally { await f.close(); }
});

test("native practice captures images after finalization and clears only accepted captured attachments", async () => {
	const f = fixture();
	type ThinkingCapture = { text: () => string; files: CaptureClipboardSubmission; clear(captured: string): void };
	let capture: ThinkingCapture | undefined;
	try {
		await act(async () => f.root.render(<PracticeDock problemCallId="problem" input={{ statement: "Work it out" }} expanded onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={(text, clear, files) => { capture = { text, clear, files: files! }; }} />));
		const button = f.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!;
		assert.equal(button.disabled, true);
		await f.paste(editor(f.host), photo("first.gif"));
		assert.equal(button.disabled, false);
		await act(async () => button.click());
		assert.ok(capture);
		const next = capture as ThinkingCapture;
		const target: PluginSubmissionTarget = { type: "thinking", sessionId: "fixture", sessionKind: "practice", surfaceTarget: {} as never, channels: ["content"], problem: { statement: "Work it out", occurrence: { messageId: "problem-pose", contentIndex: 0, toolCallId: "problem", toolName: "problem" } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], () => true)!;
		// A finalization-time edit must be captured, while a later edit must
		// not be silently cleared by this attempt's acknowledgement.
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove first.gif"]')!.click());
		await f.paste(editor(f.host), photo("final.gif"));
		const snapshot = next.files();
		const text = next.text();
		assert.equal(text, "");
		const prepared = await attempt.prepare(await attempt.finalize(async () => ({ type: "thinking", content: { text, images: await encodeClipboardImages(snapshot.files, attempt.signal) } })), []);
		assert.deepEqual(prepared, { type: "thinking", content: { text: "", images: [{ type: "image", mimeType: "image/gif", data: imageData }] } });
		assert.equal(snapshot.files[0]?.name, "final.gif");
		await f.paste(editor(f.host), photo("newer.gif"), "new thinking");
		attempt.deliver();
		await act(async () => { next.clear(text); snapshot.accepted(); attempt.accepted(); });
		assert.deepEqual(thumbLabels(f.host), ["newer.gif"]);
		assert.equal(editor(f.host).textContent, "new thinking");
	} finally { await f.close(); }
});

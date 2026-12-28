import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubmittedImages } from "../components/submitted-images.tsx";
import { ClipboardImageDraft } from "../components/clipboard-images.ts";
import { LearnerImageStrip, type LearnerImageClipboard } from "../components/learner-image-clipboard.tsx";
import { readingThinkingEntry, ThinkingBlock } from "../components/thinking-block.tsx";
import { ThinkingCard } from "../components/practice-cards.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { ChatSessionComposer, enterAction } from "../components/composer.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { buildAnswer, validatePluginBuiltinSubmissionAnswer, type QuestionData, type AnswerRequest } from "../src/core/index.ts";

Object.assign(globalThis, { React });
const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };
const qd: QuestionData = { id: "call", kind: "explain", question: "Question?", mode: "text", options: [], createdAt: "now" };
const answer = buildAnswer(qd, { text: "" });

test("submitted images keep the pending strip's thumbnail, without its remove button", () => {
	const html = renderToStaticMarkup(<SubmittedImages images={[image, image]} />);
	assert.match(html, /alt="Submitted image"/); assert.match(html, /data:image\/png;base64,iVBORw0KGgo=/);
	const draft = new ClipboardImageDraft();
	draft.add([new File(["x"], "pasted.png", { type: "image/png" })]);
	const pending = parseHTML(renderToStaticMarkup(<LearnerImageStrip clipboard={{ images: draft.images, notice: "" } as unknown as LearnerImageClipboard} />)).document.querySelector("li")!;
	const sent = Array.from(parseHTML(html).document.querySelectorAll("li"));
	assert.equal(sent.length, 2);
	for (const item of sent) assert.equal(item.getAttribute("class"), pending.getAttribute("class"));
	assert.ok(pending.querySelector('[aria-label^="Remove"]'));
	assert.doesNotMatch(html, /Remove|figure|download|invert/);
	assert.equal(renderToStaticMarkup(<SubmittedImages />), "");
});

test("image-only practice thinking, question thinking, reading and answer containers remain visible at full pixel opacity", () => {
	const thinking = renderToStaticMarkup(<ThinkingBlock text="" images={[image]} />);
	assert.match(thinking, /Submitted image/); assert.doesNotMatch(thinking, /text-foreground\/50[^>]*><[^>]*img/);
	assert.match(renderToStaticMarkup(<ThinkingCard data={{ text: "", problemCallId: "problem", images: [image] }} />), /Submitted image/);
	const reading = renderToStaticMarkup(readingThinkingEntry("question", undefined, [image])?.node);
	assert.match(reading, /reading-thinking-block/);
	assert.equal((reading.match(/alt="Submitted image"/g) ?? []).length, 1);
	const html = renderToStaticMarkup(<AnsweredCard answer={{ ...answer, images: { answer: [image], thinking: [image], readingThinking: [image] } }} />);
	assert.doesNotMatch(html, /reading-thinking-block/); assert.match(html, /your-thinking/);
	assert.equal((html.match(/alt="Submitted image"/g) ?? []).length, 2);
	assert.match(renderToStaticMarkup(<ThinkingBlock text="drawing.png" />), /drawing.png/);
	assert.doesNotMatch(renderToStaticMarkup(<ThinkingBlock text="drawing.png" />), /<img/);
});

test("pending image input makes an empty between-problems composer send rather than Next", () => {
	assert.equal(enterAction({ busy: false, canSend: true, nextProblem: true }), "send");
	const html = renderToStaticMarkup(<ChatSessionComposer busy={false} value="" revision={0} pendingInput onChange={() => {}} onSend={() => {}} onStop={() => {}} sendAllowed dictationActive={false} nextProblem />);
	assert.match(html, /aria-label="Send"/); assert.doesNotMatch(html, /next-problem-button/);
});

let cleanup: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await cleanup?.(); restore?.(); cleanup = undefined; restore = undefined; });

test("builtin pending input enables an initially empty selection and crosses preparation as raw rendered/shuffled input", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; };
	const { createRoot } = await import("react-dom/client"); const root = createRoot(document.getElementById("root")!);
	cleanup = async () => { await act(async () => root.unmount()); };
	let rendered: QuestionData | undefined, raw: AnswerRequest | undefined, pending = false, preparing = false, preparations = 0;
	const render = async () => { await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId="shuffle-call" input={{ question: "Which?", options: [{ label: "Left", value: "left" }, { label: "Right", value: "right" }], correctAnswer: "right", explanation: "Because" }} expanded onExpand={() => {}} onSubmit={() => assert.fail("must not pregrade before hooks")}
		preparing={preparing} initialDraft={{ selection: { selected: new Set(), otherSelected: false, dontKnow: false }, thinking: "retained native thinking", other: "", text: "", confidenceIndex: 0 }} hasPendingInput={question => { rendered = question; return pending; }} onPrepareSubmission={capture => { preparations++; rendered = capture.question; assert.equal(capture.isCurrent(), true); raw = capture.capture(); }} />)); };
	await render(); const button = () => document.querySelector('button[type="submit"]')!;
	assert.equal(button().hasAttribute("disabled"), true);
	pending = true; preparing = true; await render(); assert.equal(button().hasAttribute("disabled"), true);
	await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	assert.equal(preparations, 0); assert.doesNotMatch(document.body.textContent ?? "", /Preparing submission|Cancel/);
	preparing = false; await render(); assert.equal(button().hasAttribute("disabled"), false);
	await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	assert.equal(preparations, 1);
	assert.ok(rendered); assert.ok(raw); assert.deepEqual(raw.values, []); assert.equal("correct" in raw, false);
	assert.equal(raw.thinking, "retained native thinking");
	const transformed = validatePluginBuiltinSubmissionAnswer(rendered, { values: ["right"], confidence: 67.8, images: [] });
	const graded = buildAnswer(rendered, transformed, "quiz"); assert.equal(graded.correct, true); assert.equal(graded.confidence, 68);
	assert.equal(graded.answers[0]!.index, rendered.options.findIndex(option => option.value === "right") + 1);
	assert.throws(() => validatePluginBuiltinSubmissionAnswer(rendered!, { values: ["unknown"], images: [] }), /unknown/);
});

/**
 * Pasted images in the editors that take them: the draft strip, the send
 * gates (images alone will do), what each surface hands to its submission,
 * the opening handover, and the question-aside input that now carries them.
 * The paste rule itself (chips, inline images, refusals) is path-input.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ImageContent } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ChatSessionComposer, Composer } from "../components/composer.tsx";
import { DraftImageStrip } from "../components/draft-images.tsx";
import { ATTACHMENT_NOTICE_EVENT, PASTE_NOTICE, draftImage, type DraftImage } from "../components/pasted-images.ts";
import { PlanApprovalCard } from "../components/plan-approval-card.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { QuestionAskBox } from "../components/question-ask-box.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { clearOpeningPrompt, readOpeningImages, readOpeningPromptEntry, stashOpeningPrompt } from "../components/opening-prompt.ts";
import { SessionStarter } from "../components/start-session.ts";
import { startDraftSession } from "../components/new-session.tsx";
import { initialPromptOwed } from "../components/chat.tsx";
import type { BuiltinSubmissionCapture } from "../components/plugin-submission-adapters.ts";
import { ChatInputError } from "../src/core/chat-input-error.ts";
import { inputAppends, parseChatInput } from "../src/core/input-events.ts";
import { remapDraftByValue } from "../src/core/question-assist.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { QuestionFormDraft } from "../src/core/question-core.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
const PNG: ImageContent = { type: "image", data: Buffer.from(PNG_BYTES).toString("base64"), mimeType: "image/png" };
const drafts = (count: number): DraftImage[] => Array.from({ length: count }, () => draftImage({ ...PNG }));
/** Is the element carrying a test id disabled (its opening tag says so)? */
const disabled = (html: string, testId: string) => / disabled=""/.test(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "");

async function mount(node: React.ReactNode) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(node));
	return { host, rerender: (next: React.ReactNode) => act(async () => root.render(next)), unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
/** Paste one screenshot-like image (no text, no local path) into an editor. */
async function pasteImage(editor: Element) {
	const file = new File([PNG_BYTES], "image.png", { type: "image/png" });
	const event = Object.assign(new window.Event("paste", { bubbles: true, cancelable: true }), {
		clipboardData: { types: ["Files"], getData: () => "", files: [file], items: [{ kind: "file", webkitGetAsEntry: () => null }] },
	});
	await act(async () => { editor.dispatchEvent(event); });
	// The image arrives once the file has been read.
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
}

describe("the draft strip and the send gates", () => {
	it("shows one removable thumbnail per pasted image, and nothing when there are none", () => {
		assert.equal(renderToStaticMarkup(<DraftImageStrip images={[]} onRemove={() => {}} />), "");
		const html = renderToStaticMarkup(<DraftImageStrip images={drafts(2)} onRemove={() => {}} />);
		assert.equal(html.split('data-testid="draft-image"').length - 1, 2);
		assert.ok(html.includes(`src="data:image/png;base64,${PNG.data}"`));
		assert.ok(html.includes('aria-label="Remove pasted image 2"'));
		assert.equal(html.includes("fullscreen"), false, "no viewer outside a session");
	});

	it("the composer puts the strip above the text, and images alone make the message sendable", () => {
		const plain = renderToStaticMarkup(<Composer busy={false} value="" onChange={() => {}} onSend={() => {}} onStop={() => {}} canSend={false} />);
		assert.equal(plain.includes("draft-images"), false);
		const images = drafts(1);
		const session = (pasted: readonly DraftImage[]) => renderToStaticMarkup(
			<ChatSessionComposer busy={false} value="" revision={0} onChange={() => {}} onSend={() => {}} onStop={() => {}} sendAllowed dictationActive={false}
				images={pasted} onPasteImages={() => {}} onRemoveImage={() => {}} />,
		);
		const empty = session([]), filled = session(images);
		assert.match(empty, /<button[^>]*aria-label="Send"[^>]*disabled=""/);
		assert.doesNotMatch(filled, /<button[^>]*aria-label="Send"[^>]*disabled=""/);
		assert.ok(filled.indexOf("draft-images") > 0 && filled.indexOf("draft-images") < filled.indexOf("data-file-path-input"), "above the text");
	});

	it("the plan card: an image is a revision (Revise on, Start teaching off)", () => {
		const card = (pasted: readonly DraftImage[]) => renderToStaticMarkup(
			<PlanApprovalCard value="" revision={0} onChange={() => {}} comments={[]} onOpenPlan={() => {}} onOpenComment={() => {}} onRemoveComment={() => {}}
				onStart={() => {}} onRevise={() => {}} sendAllowed images={pasted} onPasteImages={() => {}} onRemoveImage={() => {}} />,
		);
		const empty = card([]), filled = card(drafts(1));
		assert.equal(disabled(empty, "plan-approval-revise"), true);
		assert.equal(disabled(empty, "plan-approval-start"), false);
		assert.equal(disabled(filled, "plan-approval-revise"), false);
		assert.equal(disabled(filled, "plan-approval-start"), true);
		assert.ok(filled.includes("draft-images"));
	});

	it("the ask box: images alone can be asked", () => {
		const box = (pasted: readonly DraftImage[]) => renderToStaticMarkup(
			<QuestionAskBox value="" revision={0} onChange={() => {}} canHint={false} hintEnabled={false} hintPending={false} askDisabledReason={null}
				onAsk={() => {}} onHint={() => {}} images={pasted} onPasteImages={() => {}} onRemoveImage={() => {}} />,
		);
		assert.equal(disabled(box([]), "question-ask-button"), true);
		assert.equal(disabled(box(drafts(1)), "question-ask-button"), false);
		assert.ok(box(drafts(1)).includes("draft-images"));
	});
});

describe("the practice dock's thinking field", () => {
	it("sends pasted images with the thinking (alone too) and drops them once accepted", async () => {
		const calls: Array<{ text: string; images: readonly ImageContent[]; accepted(): void }> = [];
		const dock = await mount(
			<PracticeDock problemCallId="p1" input={{ statement: "Solve it." }} expanded onExpand={() => {}} onSubmit={() => assert.fail("the prepared path sends")}
				onPrepareSubmission={(capture, onAccepted, captureImages) => { const text = capture(); calls.push({ text, images: captureImages?.() ?? [], accepted: () => onAccepted(text) }); }} />,
		);
		try {
			const send = () => dock.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!;
			assert.equal(send().disabled, true);
			await pasteImage(dock.host.querySelector('[data-file-path-input]')!);
			assert.equal(dock.host.querySelectorAll('[data-testid="draft-image"]').length, 1);
			assert.equal(send().disabled, false, "an image alone can be submitted");
			await act(async () => { send().click(); });
			assert.deepEqual(calls.map(({ text, images }) => ({ text, images })), [{ text: "", images: [PNG] }]);
			assert.equal(dock.host.querySelectorAll('[data-testid="draft-image"]').length, 1, "kept until the server takes it");
			await act(async () => { calls[0]!.accepted(); });
			assert.equal(dock.host.querySelector('[data-testid="draft-images"]'), null);
			// A removed image is not sent.
			await pasteImage(dock.host.querySelector('[data-file-path-input]')!);
			await act(async () => { dock.host.querySelector<HTMLButtonElement>('[data-testid="draft-image-remove"]')!.click(); });
			assert.equal(send().disabled, true);
		} finally { await dock.unmount(); }
	});
});

describe("the question card", () => {
	const EXPLAIN = { type: "check", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Damping removes energy." };
	const QUIZ = { type: "check", nodeId: "n1", question: "Which?", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }], correctAnswer: "a", explanation: "e" };
	const render = (toolName: "explain" | "quiz" | "ask_user_question", input: unknown, toolCallId: string, extra: Partial<React.ComponentProps<typeof QuestionDock>> = {}) => {
		const captures: BuiltinSubmissionCapture[] = [];
		const saved: QuestionFormDraft[] = [];
		const pasted = { current: {} as Pick<QuestionFormDraft, "answerImages" | "thinkingImages"> };
		const node = (
			<QuestionDock toolName={toolName} toolCallId={toolCallId} input={input as never} expanded onExpand={() => {}} onSubmit={() => assert.fail("the prepared path sends")}
				onPrepareSubmission={(capture) => { captures.push(capture); }} onSaveDraft={(draft) => { saved.push(draft); }} pastedImagesRef={pasted} {...extra} />
		);
		return { node, captures, saved, pasted };
	};

	it("a text question: images pasted into Your answer are the answer's, and may be the whole answer", async () => {
		const card = render("explain", EXPLAIN, "text-question");
		const dock = await mount(card.node);
		try {
			const submit = () => dock.host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			assert.equal(submit().disabled, true);
			await pasteImage(dock.host.querySelector('[data-testid="answer-field"] [data-file-path-input]')!);
			assert.equal(dock.host.querySelectorAll('[data-testid="answer-field"] [data-testid="draft-image"]').length, 1);
			assert.equal(submit().disabled, false);
			assert.equal(card.pasted.current.answerImages?.length, 1, "kept current for a pause to ask the teacher");
			// linkedom does not submit a form from its button: send the form event.
			await act(async () => { dock.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
			assert.equal(card.captures.length, 1);
			assert.deepEqual(card.captures[0]!.captureImages?.(), { answer: [PNG], thinking: [] });
			card.captures[0]!.capture();
			assert.deepEqual(card.saved.at(-1)?.answerImages?.map((entry) => entry.image), [PNG], "a refused submission gets them back");
			assert.equal(card.saved.at(-1)?.thinkingImages, undefined);
		} finally { await dock.unmount(); }
	});

	it("a choice question: Your thinking takes them, they never stand in for a selection, and Other takes none", async () => {
		const card = render("ask_user_question", { question: "Which next?", options: QUIZ.options }, "choice-question");
		const dock = await mount(card.node);
		const seen: string[] = [];
		const listen = (event: Event) => { seen.push((event as CustomEvent<string>).detail); };
		document.addEventListener(ATTACHMENT_NOTICE_EVENT, listen);
		try {
			const submit = () => dock.host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			await pasteImage(dock.host.querySelector('[data-testid="thinking-field"] [data-file-path-input]')!);
			assert.equal(dock.host.querySelectorAll('[data-testid="thinking-field"] [data-testid="draft-image"]').length, 1);
			assert.equal(submit().disabled, true, "still needs a selection");
			const fields = Array.from(dock.host.querySelectorAll<HTMLElement>("[data-file-path-input]"));
			const other = fields.find((field) => !field.closest('[data-testid="thinking-field"]'))!;
			assert.ok(other, "the Other row's one-line field");
			await pasteImage(other);
			assert.deepEqual(seen, [PASTE_NOTICE.field]);
			assert.equal(dock.host.querySelectorAll('[data-testid="draft-image"]').length, 1);
			await act(async () => { dock.host.querySelector<HTMLButtonElement>('[role="radio"]')!.click(); });
			// linkedom does not submit a form from its button: send the form event.
			await act(async () => { dock.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
			assert.deepEqual(card.captures[0]!.captureImages?.(), { answer: [], thinking: [PNG] });
		} finally { document.removeEventListener(ATTACHMENT_NOTICE_EVENT, listen); await dock.unmount(); }
	});

	it("restores a saved draft's images, and a re-posed question takes a paused card's images back", async () => {
		const kept = drafts(2);
		const card = render("explain", EXPLAIN, "restored", { initialDraft: { selection: { selected: new Set(), otherSelected: false, dontKnow: false }, thinking: "", other: "", text: "", confidenceIndex: 2, answerImages: kept } });
		const dock = await mount(card.node);
		try {
			assert.equal(dock.host.querySelectorAll('[data-testid="draft-image"]').length, 2);
		} finally { await dock.unmount(); }
		const stash = { values: [], dontKnow: false, otherSelected: false, other: "", text: "half an answer", thinking: "", answerImages: kept };
		assert.deepEqual(remapDraftByValue(stash, "explain", EXPLAIN, "reposed").answerImages, kept);
		assert.equal("answerImages" in remapDraftByValue({ ...stash, answerImages: [] }, "explain", EXPLAIN, "reposed"), false);
	});
});

describe("the opening handover", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
	let data: Map<string, string>;
	beforeEach(() => {
		data = new Map();
		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
			getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); },
		} });
	});
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, "sessionStorage", original);
		else Reflect.deleteProperty(globalThis, "sessionStorage");
	});

	it("keeps the images in memory beside the stored text, and counts them in the entry", () => {
		const images = drafts(2);
		assert.equal(stashOpeningPrompt("c1", "look at these", false, images), true);
		assert.deepEqual(readOpeningPromptEntry("c1"), { text: "look at these", attempted: false, images: 2 });
		assert.equal(readOpeningImages("c1"), images);
		assert.equal(data.get("lh.openingPrompt.c1")!.includes(PNG.data), false, "image bytes never enter storage");
		// A later stash without images forgets them; text-only entries keep their old shape.
		assert.equal(stashOpeningPrompt("c1", "look at these", true), true);
		assert.deepEqual(readOpeningPromptEntry("c1"), { text: "look at these", attempted: true });
		assert.deepEqual(readOpeningImages("c1"), []);
	});

	it("an opening of images alone is still an opening; clearing drops both halves", () => {
		const images = drafts(1);
		assert.equal(stashOpeningPrompt("c2", "", false, images), true);
		assert.deepEqual(readOpeningPromptEntry("c2"), { text: "", attempted: false, images: 1 });
		assert.equal(initialPromptOwed([], "", true), true);
		assert.equal(initialPromptOwed([], "", false), false, "its images are gone after a reload: nothing to send");
		assert.equal(initialPromptOwed([{ role: "user" }], "", true), false);
		clearOpeningPrompt("c2");
		assert.equal(readOpeningPromptEntry("c2"), undefined);
		assert.deepEqual(readOpeningImages("c2"), []);
	});

	it("a start hands the images over, and different images are a different start", async () => {
		let created = 0;
		const fetchLike = (async () => { created += 1; return Response.json({ id: `chat${created}` }); }) as typeof fetch;
		const starter = new SessionStarter();
		const first = drafts(1);
		assert.equal(await starter.start({ title: "" }, fetchLike, undefined, first), "/chat/chat1");
		assert.equal(readOpeningImages("chat1"), first);
		assert.equal(await starter.start({ title: "" }, fetchLike, undefined, first), "/chat/chat1", "an unchanged retry reuses the session");
		assert.equal(created, 1);
		const second = drafts(1);
		assert.equal(await starter.start({ title: "" }, fetchLike, undefined, second), "/chat/chat2");
		assert.deepEqual(readOpeningImages("chat1"), [], "the abandoned start's handover is cleared");
		assert.equal(readOpeningImages("chat2"), second);
	});

	it("the draft view starts a session from images alone, but not from nothing", async () => {
		const bodies: unknown[] = [];
		const fetchLike = (async (_url: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ id: "draft1" }); }) as typeof fetch;
		assert.equal(await startDraftSession("   ", fetchLike), null);
		const images = drafts(1);
		assert.equal(await startDraftSession("   ", fetchLike, undefined, undefined, new SessionStarter(), undefined, undefined, images), "/chat/draft1");
		assert.deepEqual(bodies, [{ title: "" }]);
		assert.equal(readOpeningImages("draft1"), images);
	});
});

describe("question-aside carries pasted images", () => {
	const QUIZ = { type: "check", nodeId: "n1", question: "Which?", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }], correctAnswer: "a", explanation: "e" };
	const posed = { ...fauxAssistantMessage([fauxToolCall("quiz", QUIZ as never, { id: "q1" })], { stopReason: "toolUse" }), id: "a1" } as LhMessage;

	it("parses text with images and images alone; nothing at all and malformed images are refused", () => {
		assert.deepEqual(parseChatInput({ type: "question-aside", toolCallId: "q1", text: "this part?", images: [PNG] }), { type: "question-aside", toolCallId: "q1", text: "this part?", images: [PNG] });
		assert.deepEqual(parseChatInput({ type: "question-aside", toolCallId: "q1", text: "", images: [PNG] }), { type: "question-aside", toolCallId: "q1", text: "", images: [PNG] });
		assert.deepEqual(parseChatInput({ type: "question-aside", toolCallId: "q1", text: "hi", images: [] }), { type: "question-aside", toolCallId: "q1", text: "hi" });
		for (const body of [{ text: "  " }, { text: "", images: [] }, { text: "hi", images: [{ type: "image", data: "not base64!", mimeType: "image/png" }] }, { text: "hi", images: [{ ...PNG, mimeType: "image/bmp" }] }]) {
			assert.throws(() => parseChatInput({ type: "question-aside", toolCallId: "q1", ...body }), ChatInputError, JSON.stringify(body));
		}
	});

	it("the learner's message after the paused result holds the images", () => {
		const appends = inputAppends({ messages: [newUserMessage("teach me"), posed] }, { type: "question-aside", toolCallId: "q1", text: "this part?", images: [PNG] });
		assert.deepEqual(appends.map((message) => message.role), ["toolResult", "user"]);
		assert.deepEqual((appends[1] as { content: unknown }).content, [{ type: "text", text: "this part?" }, PNG]);
		const imageOnly = inputAppends({ messages: [newUserMessage("teach me"), posed] }, { type: "question-aside", toolCallId: "q1", text: "", images: [PNG] });
		assert.deepEqual((imageOnly[1] as { content: unknown }).content, [PNG]);
	});
});

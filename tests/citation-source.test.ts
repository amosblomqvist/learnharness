import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { citationPulseSteps, citationSourceHref, revealCitationSource, revealPlan } from "../components/citation-source.ts";
import type { SessionScrollContext } from "../components/session-navigation.tsx";
import { messageAnchorId, type TutorCitation } from "../src/core/index.ts";

describe("revealPlan", () => {
	it("navigates to a citation from another chat", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "b", rangeFound: true, messageFound: true }), "navigate");
	});
	it("highlights the quote when it can be re-found", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: true, messageFound: true }), "highlight");
	});
	it("falls back to the message when the quote changed", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: true }), "message");
	});
	it("does nothing when the message is gone", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: false }), "missing");
	});
});

describe("compact citation reveal", () => {
	it("uses exactly two quick pulses and no prolonged final hold", () => {
		assert.deepEqual(citationPulseSteps(false), [[true, 0], [false, 250], [true, 500], [false, 750]]);
	});
	it("respects reduced motion with one short steady highlight", () => {
		assert.deepEqual(citationPulseSteps(true), [[true, 0], [false, 750]]);
	});
});

describe("citationSourceHref", () => {
	it("is the existing message-anchor link into the citation's chat", () => {
		assert.equal(citationSourceHref({ chatId: "c 1", messageId: "m/2" }), "/chat/c%201#message-m%2F2");
	});
});

describe("revealCitationSource jump-scroll callback", () => {
	it("reports scrollTop changes on mounted reveals and stays silent otherwise", () => {
		const { window, document } = parseHTML("<html><body></body></html>");
		const prevWindow = (globalThis as { window?: unknown }).window;
		const prevHtmlElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
		(globalThis as { window?: unknown }).window = window;
		(globalThis as { HTMLElement?: unknown }).HTMLElement = window.HTMLElement;
		try {
			const scroller = document.createElement("div") as unknown as HTMLElement;
			const target = document.createElement("div") as unknown as HTMLElement;
			target.id = messageAnchorId("m_1");
			target.setAttribute("data-source-message-id", "m_1");
			target.textContent = "alpha beta";
			scroller.appendChild(target);
			document.body.appendChild(scroller);

			scroller.scrollTop = 250;
			scroller.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
			Object.assign(scroller, { scrollTo: ({ top = 0 }: ScrollToOptions) => { scroller.scrollTop = top; } });
			target.getBoundingClientRect = () => ({ top: 100 - scroller.scrollTop } as DOMRect);
			document.createRange = (() => ({
				startContainer: target.firstChild as Node,
				setStart(node: Node) { this.startContainer = node; },
				setEnd() {},
				getBoundingClientRect: () => target.getBoundingClientRect(),
			})) as unknown as typeof document.createRange;

			const jumps: number[] = [];
			const navigated: string[] = [];
			const scroll = { scrollRef: { current: scroller }, stopScroll: () => {} } as unknown as SessionScrollContext;
			const quoteCitation: TutorCitation = {
				version: 1, chatId: "c1", messageId: "m_1", text: "alpha", start: 0, end: 5, prefix: "", suffix: " beta",
			};
			const fallbackCitation: TutorCitation = {
				version: 1, chatId: "c1", messageId: "m_1", text: "missing words", start: 0, end: 13, prefix: "", suffix: "",
			};

			// "message" fallback scrolls from 250 -> 84 and notifies onJumpScroll.
			assert.equal(revealCitationSource({
				transcript: scroller, scroll, citation: fallbackCitation, currentChatId: "c1",
				navigate: (href) => navigated.push(href), onJumpScroll: (top) => jumps.push(top),
			}), "message");
			assert.deepEqual(jumps, [84]);

			// Already at 84 -> scrollTop unchanged -> no extra notification.
			assert.equal(revealCitationSource({
				transcript: scroller, scroll, citation: fallbackCitation, currentChatId: "c1",
				navigate: (href) => navigated.push(href), onJumpScroll: (top) => jumps.push(top),
			}), "message");
			assert.deepEqual(jumps, [84]);

			// "highlight" path when quote resolves -> scrolls from 200 -> 84 and notifies onJumpScroll.
			scroller.scrollTop = 200;
			assert.equal(revealCitationSource({
				transcript: scroller, scroll, citation: quoteCitation, currentChatId: "c1",
				navigate: (href) => navigated.push(href), onJumpScroll: (top) => jumps.push(top),
			}), "highlight");
			assert.deepEqual(jumps, [84, 84]);

			// Cross-session "navigate" -> navigates without calling onJumpScroll.
			assert.equal(revealCitationSource({
				transcript: scroller, scroll, citation: { ...quoteCitation, chatId: "c2" }, currentChatId: "c1",
				navigate: (href) => navigated.push(href), onJumpScroll: (top) => jumps.push(top),
			}), "navigate");
			assert.deepEqual(jumps, [84, 84]);
			assert.deepEqual(navigated, ["/chat/c2#message-m_1"]);
		} finally {
			if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
			else (globalThis as { window?: unknown }).window = prevWindow;
			if (prevHtmlElement === undefined) Reflect.deleteProperty(globalThis, "HTMLElement");
			else (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHtmlElement;
		}
	});
});

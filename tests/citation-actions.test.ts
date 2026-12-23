import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createCiteAction } from "../components/citation-actions.ts";
import { INSERT_CITATION_EVENT } from "../components/path-input.tsx";
import { parseCitationHref } from "../src/core/citations.ts";
import type { CapturedSelection } from "../components/selection-text.ts";

const capture = (text: string): CapturedSelection => ({ viewport: {} as Element, messageId: "m9", range: {} as Range, selector: { text, start: 0, end: text.length, prefix: "", suffix: "" } });

describe("createCiteAction", () => {
	it("inserts the citation link into the composer and opens the comment editor", () => {
		const { document } = parseHTML("<html><body><div id='c'></div></body></html>");
		const composer = document.getElementById("c")! as unknown as HTMLElement;
		const seen: unknown[] = [];
		composer.addEventListener(INSERT_CITATION_EVENT, (event) => {
			const detail = (event as CustomEvent).detail;
			seen.push(parseCitationHref(detail.link.slice(detail.link.indexOf("(") + 1, -1)));
			detail.onInserted({ start: 3, end: 3 + detail.link.length, spaceBefore: true, spaceAfter: true });
		});
		const opened: unknown[] = [];
		const action = createCiteAction({ chatId: "c1", composer: () => composer, openEditor: (target) => opened.push(target) });
		assert.equal(action.name, "Cite");
		assert.equal(action.ariaLabel, "Cite selection in your input");
		assert.equal(action.invoke(capture("the chain")), true);
		assert.deepEqual(seen, [{ version: 1, chatId: "c1", messageId: "m9", text: "the chain", start: 0, end: 9, prefix: "", suffix: "" }]);
		assert.equal((opened[0] as { fresh: { start: number } }).fresh.start, 3);
	});

	it("is hidden without a mounted composer and disabled over the length limit", () => {
		const action = createCiteAction({ chatId: "c1", composer: () => null, openEditor: () => {} });
		assert.equal(action.availability(capture("x")), null);
		assert.equal(action.invoke(capture("x")), false);
		const visible = createCiteAction({ chatId: "c1", composer: () => ({} as HTMLElement), openEditor: () => {} });
		assert.equal(visible.availability(capture("x".repeat(8_001)))?.disabledLabel, "Shorten selection");
		assert.equal(visible.invoke(capture("x".repeat(8_001))), false);
		assert.equal(visible.availability(capture("x"))?.disabledLabel, null);
	});
});

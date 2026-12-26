// The concluded practice question: the outcome as its badge, and the solution committed at the pose.
import assert from "node:assert/strict";
import { it } from "node:test";
import { concludeRenderer } from "../../../src/repository/cards/conclusion-view.ts";
import { OUTCOMES } from "../../../src/repository/questions/conclude.ts";
import { newDocument } from "../words-dom.ts";

const markdownUi = { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; } } as never;

it("names each outcome like the host's practice conclusion and shows the committed solution until cleanup", () => {
  const renderer = concludeRenderer({ ui: markdownUi });
  assert.deepEqual(OUTCOMES.map(outcome => renderer.formatConclusionBadge!({ statement: "v", payload: { outcome, rung: null, missClass: null, retest: false } } as never)?.text),
    ["Solved", "Solved with hints", "Moved on", "Surrendered"]);
  const document = newDocument(), container = document.createElement("div");
  const mount = (payload: object) => renderer.mountConcluded!(container, { problem: { input: { statement: "?", payload } }, signal: new AbortController().signal } as never);
  const cleanup = mount({ modelSolution: "一碗米饭" });
  assert.equal(container.textContent, "一碗米饭");
  (cleanup as () => void)();
  assert.equal(container.textContent, "");
  mount({});
  assert.equal(container.textContent, "", "no solution, nothing to show");
});

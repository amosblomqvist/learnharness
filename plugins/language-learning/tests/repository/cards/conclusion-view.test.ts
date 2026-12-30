// The concluded practice question: the outcome as its badge, and the solution committed at the pose.
import assert from "node:assert/strict";
import { it } from "node:test";
import { concludeRenderer } from "../../../src/repository/cards/conclusion-view.ts";
import { OUTCOMES } from "../../../src/repository/questions/conclude.ts";
import { newDocument } from "../words-dom.ts";

const markdownUi = { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; } } as never;

const PASSAGE = "我们参观了博物馆。";
const CLOSE = { messageId: "a2", contentIndex: 0, toolCallId: "c2", toolName: "conclude_question" };
/** One concluded question on a page, with the answers the backend gives for it. */
function concluded(payload: object, options: { typeId?: string; answers?: unknown[] | Error } = {}) {
  const calls: [string, unknown][] = [];
  const renderer = concludeRenderer({ ui: markdownUi, call: async (operation, input) => { calls.push([operation, input]); if (options.answers instanceof Error) throw options.answers; return { answers: options.answers ?? [] }; } });
  const container = newDocument().createElement("div"), page = new AbortController();
  const cleanup = renderer.mountConcluded!(container, { chatId: "c1", problemId: "p1", problem: { typeId: options.typeId ?? "drill", input: { statement: "?", payload } }, conclusion: { occurrence: CLOSE }, signal: page.signal } as never);
  return { renderer, container, calls, cleanup, page };
}

it("names each outcome like the host's practice conclusion and shows the committed solution under its heading until cleanup", () => {
  const { renderer, container, calls, cleanup } = concluded({ modelSolution: "一碗米饭" });
  assert.deepEqual(OUTCOMES.map(outcome => renderer.formatConclusionBadge!({ statement: "v", payload: { outcome, rung: null, missClass: null } } as never)?.text),
    ["Solved", "Solved with hints", "Moved on", "Surrendered"]);
  assert.equal(container.querySelector(".lh-conclusion__heading")!.textContent, "Model solution");
  assert.equal(container.querySelector(".lh-conclusion__solution")!.textContent, "一碗米饭");
  assert.deepEqual(calls, [], "only a dictogloss asks for its answers");
  (cleanup as () => void)();
  assert.equal(container.children.length, 0);
  for (const payload of [{}, { modelSolution: " " }]) assert.equal(concluded(payload).container.children.length, 0, "no solution, no heading");
});

it("an answered dictogloss does not repeat its passage; one never answered, one whose answer this conclusion does not count, one whose answers can't be read, and one whose solution says more show it", async () => {
  const payload = { modelSolution: PASSAGE, passage: { text: PASSAGE } }, typeId = "dictogloss";
  const answered = concluded(payload, { typeId, answers: [{ concludedBy: { ...CLOSE }, state: "checked" }] });
  await answered.cleanup;
  assert.equal(answered.container.children.length, 0);
  assert.deepEqual(answered.calls, [["practice-results", { chatId: "c1", problemId: "p1" }]]);
  for (const answers of [[], [{ state: "checked" }], [{ concludedBy: { ...CLOSE, messageId: "a0" }, state: "checked" }], new Error("backend restarting")]) {
    const shown = concluded(payload, { typeId, answers });
    const cleanup = await shown.cleanup;
    assert.equal(shown.container.querySelector(".lh-conclusion__solution")!.textContent, PASSAGE);
    (cleanup as () => void)();
    assert.equal(shown.container.children.length, 0);
  }
  const more = concluded({ ...payload, modelSolution: `${PASSAGE} We visited the museum.` }, { typeId, answers: [{ concludedBy: { ...CLOSE }, state: "checked" }] });
  assert.ok(more.container.textContent!.includes("We visited the museum."));
  const gone = concluded(payload, { typeId });
  gone.page.abort();
  await gone.cleanup;
  assert.equal(gone.container.children.length, 0, "nothing is added to a page that is gone");
});

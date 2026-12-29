import assert from "node:assert/strict";
import type { MountContext } from "../../../src/speech/question-props.ts";
import { createRequire } from "node:module";
import { it } from "node:test";
import type { PluginAnsweredOptionsProps, PluginConfidencePickerProps, PluginConfidenceReadoutProps, PluginOptionListProps, PluginQuestionAnswerState } from "learnharness-plugin-api";
import { lessonChoiceGradeBadge, mountLessonChoiceAnswered, mountLessonChoiceEditor } from "../../../src/repository/cards/lesson-choice-view.ts";
import type { LessonChoicePayload } from "../../../src/repository/questions/lesson-choice.ts";
import { answerParts, answerWidgets } from "../../option-widgets.ts";

const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const payload = {
  target: [{ id: 7 }],
  options: [{ label: "I drink tea", value: "tea" }, { label: "I drink water", value: "dont-know" }],
  correctAnswer: "tea", explanation: "茶 means tea.",
};

function harness() {
  const root = document.createElement("div"), abort = new AbortController();
  const props: MountContext<LessonChoicePayload> = {
    input: { question: "What does 我喝茶 mean?", payload }, questionId: "stable-question", chatId: "c",
    variant: "probe", contractVersion: 1, signal: abort.signal,
  };
  const controls = {
    picks: [] as PluginOptionListProps[], sliders: [] as PluginConfidencePickerProps[],
    answered: [] as PluginAnsweredOptionsProps[], readouts: [] as PluginConfidenceReadoutProps[], focusCount: 0, disposed: 0,
  };
  function collect<T>(to: T[], initial: T) {
    to.push(initial);
    return { update(next: T) { to.push(next); }, dispose() { controls.disposed++; } };
  }
  const ui: Parameters<typeof mountLessonChoiceAnswered>[2] = {
    ...answerWidgets,
    mountOptionList(_element, options) { return { ...collect(controls.picks, options), focus() { controls.focusCount++; } }; },
    mountConfidencePicker(_element, options) { return { ...collect(controls.sliders, options), focus() {} }; },
    mountAnsweredOptions(_element, options) { return collect(controls.answered, options); },
    mountConfidenceReadout(_element, options) { return collect(controls.readouts, options); },
    mountMarkdown(element, options) { element.textContent = options.text; return { update(next) { if (next.text !== undefined) element.textContent = next.text; }, dispose() { element.textContent = ""; } }; },
  };
  function edit(initial: PluginQuestionAnswerState = { status: "empty" }) {
    const states: PluginQuestionAnswerState[] = [];
    const handle = mountLessonChoiceEditor(root, { ...props, active: true, answer: initial, onChange: state => states.push(state) }, ui);
    return { handle, states };
  }
  return { root, abort, props, controls, ui, edit };
}

it("uses the host controls, records the answer key and slider value, and does not expose the explanation while answering", async () => {
  const f = harness(), editor = f.edit();
  const picks = f.controls.picks.at(-1)!;
  assert.equal(picks.mode, "single");
  assert.deepEqual(picks.options.map(row => row.label).sort(), ["I don't know", "I drink tea", "I drink water"].sort());
  assert.ok(picks.options.every(row => !("correct" in row)));
  assert.deepEqual(picks.options.at(-1), { label: "I don't know", key: "dont-know", dontKnow: true });
  assert.deepEqual(picks.options.map(row => row.letter), ["A", "B", undefined]);
  assert.equal(f.root.textContent, "");
  editor.handle.focus();
  assert.equal(f.controls.focusCount, 1);
  assert.equal(f.controls.sliders.at(-1)!.value, 50);
  await f.controls.sliders.at(-1)!.onChange(0);
  assert.deepEqual(editor.states.at(-1), { status: "unready", value: { confidence: 0 } });
  const water = picks.options.find(row => row.label === "I drink water")!.key;
  await f.controls.picks.at(-1)!.onChange([water]);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { choices: ["dont-know"], confidence: 0 } });
  const skip = picks.options.find(row => row.label === "I don't know")!.key;
  assert.notEqual(water, skip, "learner-facing skip has its own identity even when a tutor uses the same value");
  await f.controls.picks.at(-1)!.onChange([skip]);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { dontKnow: true } });
  assert.equal(f.controls.sliders.at(-1)!.disabled, true);
  assert.equal(f.controls.picks.at(-1)!.disabled, false, "the learner can still pick an option");
  await f.controls.picks.at(-1)!.onChange([water]);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { choices: ["dont-know"], confidence: 0 } });
});

it("adopts the host draft without echoing it and rejects callbacks from inactive or departed editors", async () => {
  const f = harness(), editor = f.edit();
  const water = f.controls.picks[0]!.options.find(row => row.label === "I drink water")!.key;
  const state: PluginQuestionAnswerState = { status: "ready", value: { choices: ["dont-know"], confidence: 90 } };
  editor.handle.update({ active: true, answer: state });
  assert.deepEqual(f.controls.picks.at(-1)!.selected, [water]);
  assert.equal(f.controls.sliders.at(-1)!.value, 90);
  assert.deepEqual(editor.states, []);
  editor.handle.update({ active: false, answer: state });
  const stale = f.controls.picks.at(-1)!;
  await stale.onChange([water]);
  assert.deepEqual(editor.states, []);
  f.abort.abort();
  editor.handle.update({ active: true, answer: state });
  await stale.onChange([water]);
  assert.deepEqual(editor.states, []);
  assert.equal(f.root.childElementCount, 0);
  assert.equal(f.controls.disposed, 2);
});

it("reuses question order in the answered view, showing the committed correction and saved confidence", () => {
  const f = harness(), editor = f.edit();
  const orderedLabels = f.controls.picks[0]!.options.slice(0, -1).map(row => row.label);
  editor.handle.dispose();
  const footer = document.createElement("div");
  const dispose = mountLessonChoiceAnswered(f.root, { ...f.props, footerContainer: footer, answer: { choices: ["dont-know"], confidence: 0 } }, f.ui);
  const rows = f.controls.answered[0]!.options;
  assert.deepEqual(rows.map(row => row.label), orderedLabels);
  assert.ok(rows.every(row => row.letter === undefined), "old saves stay unlettered");
  assert.equal(rows.find(row => row.label === "I drink tea")?.correct, true);
  assert.equal(rows.find(row => row.label === "I drink water")?.selected, true);
  assert.equal(f.controls.readouts[0]?.value, 0);
  assert.doesNotMatch(f.root.textContent!, /茶 means tea/);
  assert.equal(footer.querySelector("[data-test-disclosure]")?.getAttribute("data-test-disclosure"), "Why");
  assert.deepEqual(answerParts(footer), [["", "茶 means tea."]]);
  dispose();
  assert.equal(f.root.childElementCount, 0);
  assert.equal(footer.childElementCount, 0);
  mountLessonChoiceAnswered(f.root, { ...f.props, answer: { dontKnow: true }, grading: { result: { dontKnow: true, optionOrder: { A: 2, B: 1 } } } }, f.ui);
  assert.deepEqual(f.controls.answered.at(-1)!.options.map(row => [row.label, row.letter, row.selected]), [["I drink water", "A", false], ["I drink tea", "B", false]]);
  assert.equal(f.root.querySelector(".lh-skipped-answer")?.textContent, "Answered “I don't know”.");
  assert.equal(f.controls.readouts.length, 1, "no new confidence reading for I don't know");
  assert.deepEqual(lessonChoiceGradeBadge({ result: { dontKnow: true } }), { text: "Didn't know" });
  assert.equal(lessonChoiceGradeBadge({ error: "grade failed" }), undefined);
});

it("takes several picks with multiSelect, with I don't know standing alone", async () => {
  const f = harness();
  f.props.input.payload.multiSelect = true;
  f.props.input.payload.correctAnswer = ["tea", "dont-know"];
  const editor = f.edit();
  const picks = () => f.controls.picks.at(-1)!;
  assert.equal(picks().mode, "multiple");
  assert.ok(picks().options.every(row => row.letter === undefined));
  const key = (label: string) => picks().options.find(row => row.label === label)!.key;
  const tea = key("I drink tea"), water = key("I drink water"), skip = key("I don't know");
  await picks().onChange([tea]);
  await picks().onChange([tea, water]);
  const both = editor.states.at(-1) as unknown as { value: { choices: string[] } };
  assert.deepEqual([...both.value.choices].sort(), ["dont-know", "tea"]);
  await picks().onChange([skip]);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { dontKnow: true } });
  assert.deepEqual(picks().selected, [skip]);
  await picks().onChange([tea]);
  assert.deepEqual(editor.states.at(-1), { status: "ready", value: { choices: ["tea"], confidence: 50 } });
  await picks().onChange([]);
  assert.deepEqual(editor.states.at(-1), { status: "unready", value: { confidence: 50 } });
  editor.handle.dispose();
  mountLessonChoiceAnswered(f.root, { ...f.props, answer: { choices: ["tea", "dont-know"], confidence: 70 } }, f.ui);
  const rows = f.controls.answered.at(-1)!.options;
  assert.ok(rows.every(row => row.correct && row.selected));
});

it("restores a pick, leaves Tab for the host's thinking field, and adjusts confidence from the options", async () => {
  const f = harness();
  const empty = f.edit();
  assert.deepEqual(empty.states, [], "nothing to restore, nothing sent");
  empty.handle.dispose();
  const { handle, states } = f.edit({ status: "ready", value: { choices: ["tea"], confidence: 90 } });
  assert.deepEqual(states, [{ status: "ready", value: { choices: ["tea"], confidence: 90 } }]);
  assert.equal(handle.handleKeyDown?.("Tab") ?? "pass", "pass");
  const options = f.root.firstElementChild!;
  const row = document.createElement("button");
  options.append(row);
  const press = (key: string) => {
    const event = Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key });
    row.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(press("ArrowRight"), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choices: ["tea"], confidence: 100 } });
  assert.equal(press("ArrowRight"), true);
  assert.equal(states.length, 2, "clamped arrows do not republish the same confidence");
  assert.equal(press("ArrowLeft"), true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { choices: ["tea"], confidence: 90 } });
  const list = f.controls.picks.at(-1)!;
  await list.onChange([list.options.at(-1)!.key]);
  assert.equal(press("ArrowLeft"), false, "I don't know disables confidence");
  assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
  handle.dispose();
  assert.equal(press("ArrowRight"), false, "the former option list no longer handles keys");
});

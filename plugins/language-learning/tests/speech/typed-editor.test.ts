import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginQuestionAnswerState } from "learnharness-plugin-api";
import { mountTypedEditor } from "../../src/repository/cards/typed-views.ts";
import { newDocument, trackFocus } from "../repository/words-dom.ts";

test("a typed lesson task is only its box: no I don't know button, and a draft saved with the old press is words to edit", () => {
  const doc = newDocument(), focus = trackFocus(doc), editor = doc.createElement("div");
  doc.body.append(editor);
  const states: PluginQuestionAnswerState[] = [];
  const handle = mountTypedEditor(editor, { active: true, signal: new AbortController().signal, answer: { status: "ready", value: { dontKnow: true } }, onChange: state => states.push(state) });
  const box = editor.querySelector("textarea")!;
  assert.equal(editor.querySelector("button"), null);
  assert.deepEqual([box.value, box.disabled], ["I don't know", false]);
  assert.deepEqual(states.at(-1), { status: "ready", value: { text: "I don't know" } });
  handle.focus?.();
  assert.equal(focus(), box);
  assert.equal(handle.handleKeyDown?.("Tab"), "pass");
  for (const [text, status] of [["?", "ready"], ["水", "ready"], [" ", "unready"]] as const) {
    box.value = text; box.dispatchEvent(new doc.defaultView!.Event("input"));
    assert.deepEqual(states.at(-1), { status, value: { text } });
  }
  handle.dispose();
  assert.equal(editor.childElementCount, 0);
});

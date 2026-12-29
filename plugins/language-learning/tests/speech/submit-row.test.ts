import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginQuestionAnswerState } from "learnharness-plugin-api";
import { mountTypedEditor } from "../../src/repository/cards/typed-views.ts";
import { newDocument, trackFocus } from "../repository/words-dom.ts";

function card(withSubmitRow = true, answer: PluginQuestionAnswerState = { status: "empty" }) {
  const doc = newDocument();
  const focus = trackFocus(doc);
  const editor = doc.createElement("div"), row = doc.createElement("div"), abort = new AbortController();
  doc.body.append(editor, row);
  const states: PluginQuestionAnswerState[] = [];
  const handle = mountTypedEditor(editor, { active: true, signal: abort.signal, answer, onChange: state => states.push(state), ...(withSubmitRow ? { submitRowContainer: row } : {}) });
  const box = editor.querySelector("textarea")!, button = (withSubmitRow ? row : editor).querySelector("button")!;
  const key = (node: HTMLElement, key: string, extra?: Partial<KeyboardEvent>) => {
    const event = Object.assign(new doc.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key, ...extra });
    node.dispatchEvent(event);
    return event;
  };
  const input = (text: string, start = text.length, end = start) => {
    Object.assign(box, { value: text, selectionStart: start, selectionEnd: end });
    box.dispatchEvent(new doc.defaultView!.Event("input"));
  };
  return { doc, focus, editor, row, abort, states, handle, box, button, key, input };
}

test("Tab passes the Submit-row toggle; only plain Down at a collapsed end caret visits it, and Up returns", () => {
  const { focus, editor, row, handle, box, button, key, input } = card();
  assert.equal(button.parentElement, row);
  assert.equal(editor.querySelector("button"), null);
  assert.equal(button.getAttribute("tabindex"), "-1");
  assert.equal(button.type, "button");
  handle.focus?.();
  assert.equal(focus(), box);
  assert.equal(handle.handleKeyDown?.("Tab"), "pass");
  input("one\ntwo", 3);
  assert.equal(key(box, "ArrowDown").defaultPrevented, false);
  assert.equal(focus(), box);
  input("one\ntwo", 4, 7);
  assert.equal(key(box, "ArrowDown").defaultPrevented, false);
  input("one\ntwo");
  for (const extra of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    assert.equal(key(box, "ArrowDown", extra).defaultPrevented, false);
    assert.equal(focus(), box);
  }
  assert.equal(key(box, "ArrowDown").defaultPrevented, true);
  assert.equal(focus(), button);
  assert.equal(handle.handleKeyDown?.("Tab"), "pass", "the host takes Tab to the next field");
  assert.equal(key(button, "ArrowUp").defaultPrevented, true);
  assert.equal(focus(), box);
});

test("native Space activates the toggle; Enter matches the editor's existing walked-button and clicked-button rules", () => {
  const { doc, focus, row, handle, box, button, key, input, states } = card();
  input("draft");
  box.focus();
  key(box, "ArrowDown");
  let leaked = false;
  row.addEventListener("keydown", () => { leaked = true; });
  assert.equal(key(button, " ").defaultPrevented, false, "the native Space click is not cancelled");
  assert.equal(leaked, false, "Space is not an app shortcut from the button");
  button.click(); // Linkedom does not synthesize the native click from Space.
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(button.hidden, false);
  assert.equal(box.disabled, true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
  assert.equal(key(button, "ArrowUp").defaultPrevented, false);
  doc.body.focus();
  handle.focus?.();
  assert.equal(focus(), button, "focus returns to the pressed toggle");
  assert.equal(handle.handleKeyDown?.("Enter"), "handled", "keyboard Enter activates the focused button");
  assert.deepEqual(states.at(-1), { status: "ready", value: { text: "draft" } });
  button.dispatchEvent(new doc.defaultView!.Event("pointerdown", { bubbles: true }));
  button.click();
  assert.equal(handle.handleKeyDown?.("Enter"), "pass", "after clicking, Enter is the host's to submit");
  assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
});

test("the typed toggle is disabled outside active editing, falls back inline, and cleans up on dispose and abort", () => {
  for (const end of ["dispose", "abort"] as const) {
    const { editor, row, abort, handle, box, button, key, states } = card(true, { status: "ready", value: { dontKnow: true } });
    assert.ok(row.contains(button));
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
    handle.update({ active: false, answer: { status: "ready", value: { dontKnow: true } } });
    assert.equal(button.disabled, true);
    button.dispatchEvent(new button.ownerDocument.defaultView!.Event("click"));
    assert.equal(states.length, 1, "the inactive control cannot publish");
    if (end === "dispose") handle.dispose(); else abort.abort();
    assert.equal(button.parentElement, null);
    assert.equal(row.childElementCount, 0);
    assert.equal(editor.childElementCount, 0);
    Object.assign(box, { disabled: false, value: "", selectionStart: 0, selectionEnd: 0 });
    assert.equal(key(box, "ArrowDown").defaultPrevented, false);
  }
  const fallback = card(false);
  fallback.input("reply");
  fallback.box.focus();
  assert.equal(fallback.key(fallback.box, "ArrowDown").defaultPrevented, true);
  assert.equal(fallback.focus(), fallback.button);
  fallback.button.click();
  assert.deepEqual(fallback.states.at(-1), { status: "ready", value: { dontKnow: true } });
  fallback.handle.dispose();
});

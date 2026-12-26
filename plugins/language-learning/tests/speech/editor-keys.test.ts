import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { editorKeys } from "../../src/speech/editor-keys.ts";
import { trackFocus } from "../repository/words-dom.ts";

const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
trackFocus(document);
const make = (tag: string, set: object = {}): HTMLElement => Object.assign(document.createElement(tag), set);
// trackFocus stubs some element kinds; the box takes the same stub.
Object.defineProperty(Object.getPrototypeOf(make("textarea")), "focus", { configurable: true, writable: true, value: make("button").focus });

/** A hear drill's editor: the player, two options, "I don't know" and a button that is not offered yet. */
function editor() {
  const root = make("div"), play = make("button"), one = make("input", { type: "radio", name: "o" }), two = make("input", { type: "radio", name: "o" }) as HTMLInputElement, skip = make("button"), later = make("button", { hidden: true });
  root.append(play, one, two, skip, later);
  document.body.append(root);
  return { root, play, one, two, skip, keys: editorKeys(root, () => two.checked ? two : one) };
}
const focused = () => document.activeElement;

test("Tab goes from the answer round to the player before it, then on to the host", () => {
  const { one, two, skip, play, keys } = editor();
  two.checked = true;
  two.focus();
  assert.equal(keys("Tab"), "handled");
  assert.ok(focused() === skip);
  assert.equal(keys("Tab"), "handled");
  assert.ok(focused() === play, "the player is reached from the answer");
  assert.equal(keys("Tab"), "pass", "the whole editor has been walked");
  one.focus();
});

test("Enter presses a button the keyboard walked to, and stays the page's Enter after a click", () => {
  const { root, play, two, keys } = editor();
  let pressed = 0;
  play.click = () => { pressed++; };
  two.focus();
  assert.equal(keys("Enter"), "pass", "Enter on an option sends the answer");
  play.focus();
  assert.equal(keys("Enter"), "handled");
  assert.equal(pressed, 1);
  play.dispatchEvent(new document.defaultView!.Event("pointerdown", { bubbles: true }));
  assert.equal(keys("Enter"), "pass");
  assert.equal(pressed, 1);
  keys("Tab");
  play.focus();
  assert.equal(keys("Enter"), "handled", "walked back to it");
  root.remove();
});

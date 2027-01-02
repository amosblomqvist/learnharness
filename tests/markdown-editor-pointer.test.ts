import assert from "node:assert/strict";
import { test } from "node:test";
import { watchPointerRelease } from "../components/markdown-editor/editor.ts";

test("only the editor's drag or the held pointer's cancellation thaws Markdown without click scrolling", async () => {
  const doc = Object.assign(new EventTarget(), { defaultView: new EventTarget() });
  const editor = Object.assign(new EventTarget(), { ownerDocument: doc });
  const cancel = (pointerId: number) => doc.dispatchEvent(Object.assign(new Event("pointercancel"), { pointerId }));
  const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  const hold = (finish: (allowScroll: boolean) => void) => watchPointerRelease(editor, 17, finish);

  const finishes: boolean[] = [];
  let stop = hold(allowScroll => finishes.push(allowScroll));
  try {
    // Another surface's drag or another device's cancellation is not ours.
    doc.dispatchEvent(new Event("dragend"));
    cancel(18);
    await turn();
    assert.deepEqual([...finishes], []);

    editor.dispatchEvent(new Event("dragend"));
    assert.deepEqual([...finishes], [], "keep the current projection until the gesture handler returns");
    await turn();
    assert.deepEqual([...finishes], [false], "native dragend thaws the projection without mouseup or click scrolling");

    stop = hold(allowScroll => finishes.push(allowScroll));
    cancel(17);
    await turn();
    assert.deepEqual([...finishes], [false, false], "matching pointer cancellation also thaws without click scrolling");

    stop = hold(allowScroll => finishes.push(allowScroll));
    doc.dispatchEvent(new Event("mouseup"));
    assert.deepEqual([...finishes], [false, false]);
    await turn();
    assert.deepEqual([...finishes], [false, false, true], "ordinary mouseup still defers and can scroll the caret into view");
  } finally { stop(); }
});

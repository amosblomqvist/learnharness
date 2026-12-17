// Real CodeMirror mount for the host's keyless right-panel browser proof.
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import type { PluginUi } from "learnharness-plugin-api";

export function mountEditorTabFixture(root: HTMLElement, ui: PluginUi, signal: AbortSignal) {
  const before = document.createElement("button"); before.textContent = "Before";
  const plain = document.createElement("input"); plain.dataset.plainTab = "";
  const after = document.createElement("button"); after.textContent = "After";
  const editorRoot = document.createElement("div");
  root.append(before, plain, after, editorRoot);
  root.dataset.fieldCycles = "0"; root.dataset.thinkingCycles = "0";
  const count = (id: "fieldCycles" | "thinkingCycles") => { root.dataset[id] = String(Number(root.dataset[id]) + 1); };
  window.addEventListener("lh:kbd-cycle-fields", () => count("fieldCycles"), { signal });
  window.addEventListener("lh:kbd-cycle-thinking", () => count("thinkingCycles"), { signal });
  const editor = new EditorView({ parent: editorRoot, state: EditorState.create({ doc: "word", extensions: keymap.of([indentWithTab]) }) });
  const field = editor.contentDOM;
  field.dataset.tabEditor = "";
  ui.registerEditorTabHandler(field, event => runScopeHandlers(editor, event, "editor"), { signal });

  const mode = () => plain.dataset.mode;
  plain.addEventListener("keydown", event => {
    if (event.key !== "Tab") return;
    if (mode() === "stop") event.stopPropagation();
    if (mode() === "stop-immediate") event.stopImmediatePropagation();
    if (mode() === "cancel-bubble") event.cancelBubble = true;
  });
  ui.registerEditorTabHandler(plain, event => {
    if (mode() === "throw") throw new Error("Synthetic Tab handler failure");
    if (mode() === "claim") { event.stopPropagation(); return true; }
    if (mode() === "prevent-only") event.preventDefault();
    return false;
  }, { signal });
  return () => editor.destroy();
}

import type { PluginFrontendContext, PluginUi, PluginWidgetHandle, PluginButtonProps } from "learnharness-plugin-api";
import { createDocuments, type DocumentState, type NoteDocument } from "./documents.ts";
import { mountEditor } from "./editor.ts";
import type { NoteSnapshot, SaveResult } from "./storage.ts";

const sessions = ["teaching", "practice"] as const;
const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="15" height="18" rx="2"/><path d="M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6M10 16h3"/></svg>';

function mountNotes(container: HTMLElement, ui: PluginUi, note: NoteDocument, signal: AbortSignal) {
  if (signal.aborted) return;
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-session-notes";
  const surface = doc.createElement("div");
  surface.className = "lh-session-notes-editor";
  const status = doc.createElement("div");
  status.className = "lh-session-notes-status";
  const feedback = doc.createElement("p");
  feedback.setAttribute("role", "status");
  const controls = doc.createElement("div");
  status.append(feedback, controls);
  root.append(surface, status);
  container.append(root);
  let editor: ReturnType<typeof mountEditor> | undefined;
  let retry: PluginWidgetHandle<PluginButtonProps> | undefined;
  let disposed = false;
  const update = (state: DocumentState) => {
    if (signal.aborted || disposed) return;
    if (state.text !== null) {
      if (editor) editor.update(state.text);
      else editor = mountEditor(surface, ui, state.text, signal, text => note.edit(text));
    }
    const notice = state.error ? `${state.error.kind === "conflict" ? "" : state.error.kind === "read" ? "Could not open notes. " : "Could not save notes. "}${state.error.message}`
      : state.text === null ? "Loading notes…" : "";
    if (feedback.textContent !== notice) feedback.textContent = notice;
    status.hidden = !notice;
    status.classList.toggle("lh-session-notes-error", !!state.error);
    if (state.error) {
      if (!retry) retry = ui.mountButton(controls, { label: "Retry", variant: "outline", size: "sm", disabled: state.saving, onClick() {
        return note.flush().catch(() => { /* The same panel displays the inline error. */ });
      } }, { signal });
      else retry.update({ disabled: state.saving });
    } else if (retry) { retry.dispose(); retry = undefined; }
  };
  const off = note.observe(update);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    editor?.dispose(); retry?.dispose(); root.remove();
    off();
  };
  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

export function activate(ctx: PluginFrontendContext): void {
  const document = createDocuments({
    read: sessionId => ctx.call<NoteSnapshot>("read-note", { sessionId }),
    save: (sessionId, text, expected) => ctx.call<SaveResult>("save-note", { sessionId, text, expected }),
  }, ctx.signal);
  const panel = ctx.registerSidePanel({
    id: "notes", title: "Notes",
    mount(container, context) {
      if (context.surface === "session") return mountNotes(container, ctx.ui, document(context.sessionId), context.signal);
    },
  });
  ctx.registerAction({
    id: "open-notes", name: "Open Notes", icon,
    shortcut: { scope: { sessions } },
    run(context) { if (context.surface === "session") panel.open(context.surfaceTarget); },
  });
  ctx.placeAction({ id: "open-notes", actionId: "open-notes", location: "top-bar", sessions: [...sessions] });
  ctx.registerSelectionAction({ id: "add-to-notes", name: "Add to Notes", icon,
    run: selection => document(selection.sessionId).append(selection.text),
  });
}

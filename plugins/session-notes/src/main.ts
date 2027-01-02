import type { PluginFrontendContext, PluginMarkdownEditorHandle, PluginSurfaceTarget, PluginUi, PluginWidgetHandle, PluginButtonProps } from "learnharness-plugin-api";
import { createDocuments, type DocumentState, type NoteDocument } from "./documents.ts";
import type { NoteSnapshot, SaveResult } from "./storage.ts";

const sessions = ["teaching", "practice"] as const;
// Lucide notebook-pen (ISC; see THIRD-PARTY.md), matching the manifest icon.
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>';

function draftDialog(ui: PluginUi, note: NoteDocument, draft: string, signal: AbortSignal, load: boolean) {
  const title = load ? "Load saved note?" : "Copy unsaved draft";
  const dialog = ui.openDialog({ title, content(container, childSignal) {
    const doc = container.ownerDocument;
    const body = doc.createElement("div"); body.className = "lh-session-notes-recovery";
    const heading = doc.createElement("h2"); heading.textContent = title;
    const description = doc.createElement("p");
    description.textContent = load ? "Copy anything you want to keep. Loading the saved note replaces only this unsaved draft; it does not write to the file."
      : "Clipboard access was unavailable. Select and copy the draft below.";
    const source = doc.createElement("textarea"); source.readOnly = true; source.value = draft;
    source.setAttribute("aria-label", "Unsaved Markdown draft");
    body.append(heading, description, source);
    if (load) ui.mountButton(body, { label: "Replace draft with saved note", variant: "destructive", onClick() {
      dialog.dispose();
      return note.loadSaved(draft);
    } }, { signal: childSignal });
    container.append(body);
    return () => body.remove();
  } }, { signal });
}

function mountNotes(container: HTMLElement, ui: PluginUi, note: NoteDocument, signal: AbortSignal) {
  if (signal.aborted) return;
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-session-notes";
  const surface = doc.createElement("div");
  surface.className = "lh-session-notes-editor";
  const status = doc.createElement("div");
  status.className = "lh-session-notes-error";
  status.hidden = true;
  const feedback = doc.createElement("p");
  feedback.setAttribute("role", "status");
  const controls = doc.createElement("div");
  status.append(feedback, controls);
  root.append(status, surface);
  container.append(root);
  let editor: PluginMarkdownEditorHandle | undefined;
  // The host retains both inactive tabs and the collapsed right panel. A
  // reveal does not remount the editor, and the collapsed panel keeps its
  // inner width during its transition. Observe visibility, not layout size.
  const isVisible = () => surface.isConnected && !surface.closest("[hidden]");
  let wasVisible = false;
  let pendingEnd = false;
  // Before the note loads there is no editor to scroll yet.
  const requestEnd = () => {
    if (editor) editor.scrollToEnd();
    else pendingEnd = true;
  };
  const syncVisibility = () => {
    const visible = isVisible();
    if (visible && !wasVisible) requestEnd();
    if (!visible) pendingEnd = false;
    wasVisible = visible;
  };
  const visibility = new MutationObserver(syncVisibility);
  for (let ancestor: HTMLElement | null = container; ancestor; ancestor = ancestor.parentElement) {
    visibility.observe(ancestor, { attributes: true, attributeFilter: ["hidden"] });
  }
  syncVisibility();
  const win = doc.defaultView;
  let focusRequest: { lifetime: AbortController; frame?: number } | undefined;
  const cancelFocus = () => {
    if (!focusRequest) return;
    if (focusRequest.frame !== undefined) win?.cancelAnimationFrame(focusRequest.frame);
    focusRequest.lifetime.abort();
    focusRequest = undefined;
  };
  const editEvents = ["beforeinput", "input", "compositionstart"];
  const openingInput = new AbortController();
  const userTookOver = () => {
    // Input can arrive before the visibility observer or deferred focus.
    // Remember that reveal now so neither can arm another scroll.
    wasVisible = isVisible();
    pendingEnd = false;
    cancelFocus();
  };
  for (const type of ["pointerdown", "wheel", "keydown", "click", ...editEvents]) {
    root.addEventListener(type, userTookOver, { capture: true, passive: true, signal: openingInput.signal });
  }
  const focusWhenReady = () => {
    const request = focusRequest;
    if (!request || !editor || request.frame !== undefined || !win) return;
    // Let the invoking chrome finish closing its menu and committing layout.
    request.frame = win.requestAnimationFrame(() => {
      cancelFocus();
      if (!signal.aborted && doc.hasFocus() && surface.isConnected && !surface.closest("[hidden], [inert]")) editor?.focus();
    });
  };
  controls.className = "lh-session-notes-controls";
  const buttons = new Map<string, PluginWidgetHandle<PluginButtonProps>>();
  let reset = 0;
  let disposed = false;
  let copied: string | null = null;
  let current: DocumentState;
  const button = (label: string, disabled: boolean, onClick: PluginButtonProps["onClick"]) => {
    const existing = buttons.get(label);
    if (existing) existing.update({ disabled, onClick });
    else buttons.set(label, ui.mountButton(controls, { label, disabled, onClick, variant: "outline", size: "sm" }, { signal }));
  };
  const update = (state: DocumentState) => {
    if (signal.aborted || disposed) return;
    current = state;
    if (reset !== state.reset) { editor?.dispose(); editor = undefined; reset = state.reset; }
    if (state.text !== null) {
      if (editor) editor.update({ value: state.text });
      else {
        editor = ui.mountMarkdownEditor(surface, { label: "Session notes", value: state.text, find: "Find in notes", onChange: text => note.edit(text) }, { signal });
        if (pendingEnd) editor.scrollToEnd();
        pendingEnd = false;
      }
      focusWhenReady();
    }
    const error = state.error;
    if (error?.kind === "read") cancelFocus();
    const conflict = error?.kind === "conflict";
    const notice = conflict ? (copied !== null && copied === state.text ? `Draft copied. ${error.message}` : error.message)
      : error ? `${error.kind === "read" ? "Could not open notes." : "Could not save notes."} ${error.message}` : "";
    status.hidden = !error;
    if (feedback.textContent !== notice) feedback.textContent = notice;
    const retry = error?.kind === "read" ? "Retry load" : "Retry save";
    const labels = conflict ? ["Copy draft", "Load saved note"] : error ? [retry] : [];
    for (const [label, handle] of buttons) if (!labels.includes(label)) { handle.dispose(); buttons.delete(label); }
    if (conflict && state.text !== null) {
      const draft = state.text;
      button("Copy draft", state.reloading, async () => {
        try {
          const clipboard = doc.defaultView?.navigator.clipboard;
          if (!clipboard) throw new Error("Clipboard unavailable");
          await clipboard.writeText(draft);
          if (!signal.aborted) { copied = draft; update(current); }
        } catch { if (!signal.aborted) draftDialog(ui, note, draft, signal, false); }
      });
      button("Load saved note", state.reloading, () => draftDialog(ui, note, draft, signal, true));
    } else if (error) button(retry, state.saving, () => note.flush().catch(() => { /* Inline feedback reports the failure. */ }));
  };
  const off = note.observe(update);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    visibility.disconnect();
    openingInput.abort();
    cancelFocus();
    signal.removeEventListener("abort", dispose);
    editor?.dispose();
    for (const button of buttons.values()) button.dispose();
    root.remove();
    off();
  };
  signal.addEventListener("abort", dispose, { once: true });
  return {
    dispose,
    requestVisibleEnd() {
      syncVisibility();
      if (wasVisible) requestEnd();
    },
    requestFocus() {
      cancelFocus();
      if (disposed || signal.aborted || current.error?.kind === "read" || !win) return;
      const lifetime = new AbortController();
      focusRequest = { lifetime };
      const options = { capture: true, signal: lifetime.signal };
      // New learner input supersedes focus, even if typing or composing in
      // another field produces no keydown. That does not cancel Notes' own
      // opening scroll, and a programmatic focus return does neither.
      for (const event of ["pointerdown", "keydown", ...editEvents]) doc.addEventListener(event, cancelFocus, options);
      win.addEventListener("blur", cancelFocus, { signal: lifetime.signal });
      focusWhenReady();
    },
  };
}

export function activate(ctx: PluginFrontendContext): void {
  const beforeUnload = (event: BeforeUnloadEvent) => {
    notes.flushPending();
    event.preventDefault();
    event.returnValue = true;
  };
  const notes = createDocuments({
    read: sessionId => ctx.call<NoteSnapshot>("read-note", { sessionId }),
    save: (sessionId, text, expected) => ctx.call<SaveResult>("save-note", { sessionId, text, expected }),
  }, ctx.signal, undefined, dirty => {
    if (dirty) window.addEventListener("beforeunload", beforeUnload);
    else window.removeEventListener("beforeunload", beforeUnload);
  });
  const earlyFlush = () => { if (document.visibilityState === "hidden") notes.flushPending(); };
  document.addEventListener("visibilitychange", earlyFlush, { signal: ctx.signal });
  window.addEventListener("pagehide", notes.flushPending, { signal: ctx.signal });
  ctx.cleanup(() => window.removeEventListener("beforeunload", beforeUnload));
  const mounts = new WeakMap<PluginSurfaceTarget, NonNullable<ReturnType<typeof mountNotes>>>();
  const panel = ctx.registerSidePanel({
    id: "notes", title: "Notes",
    mount(container, context) {
      if (context.surface !== "session") return;
      const { sessionId, signal, surfaceTarget } = context;
      const mount = mountNotes(container, ctx.ui, notes(sessionId), signal);
      if (!mount) return;
      mounts.set(surfaceTarget, mount);
      return () => {
        if (mounts.get(surfaceTarget) === mount) mounts.delete(surfaceTarget);
        mount.dispose();
      };
    },
  });
  ctx.registerAction({
    id: "open-notes", name: "Open Notes", icon,
    shortcut: { scope: { sessions }, defaultBinding: "mod+shift+n" },
    run(context) {
      if (context.surface !== "session") return;
      const target = context.surfaceTarget;
      panel.open(target);
      const mount = mounts.get(target);
      if (mount) {
        // Arm immediately; the later focus frame must not renew this intent.
        mount.requestVisibleEnd();
        mount.requestFocus();
      } else {
        // For a new host mount, visibility already requests the scroll.
        queueMicrotask(() => mounts.get(target)?.requestFocus());
      }
    },
  });
  ctx.placeAction({ id: "open-notes", actionId: "open-notes", location: "top-bar", sessions: [...sessions], iconOnly: true });
  ctx.registerSelectionAction({ id: "add-to-notes", name: "Add to Notes", icon, otherPluginSessions: true,
    sources: ["message", "side-message", "plugin-question", "plugin-problem"],
    run: selection => notes(selection.sessionId).append(selection.markdown ?? selection.text),
  });
}

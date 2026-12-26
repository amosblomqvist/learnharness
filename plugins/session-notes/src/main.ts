import type { PluginFrontendContext, PluginSurfaceTarget, PluginUi, PluginWidgetHandle, PluginButtonProps } from "learnharness-plugin-api";
import { createDocuments, type DocumentState, type NoteDocument } from "./documents.ts";
import { mountEditor } from "./editor.ts";
import { onLocaleChange, resolveLocale, t, type HasI18n, type Locale } from "./i18n.ts";
import type { NoteSnapshot, SaveResult } from "./storage.ts";

const sessions = ["teaching", "practice"] as const;
// Lucide notebook-pen (ISC; see THIRD-PARTY.md), matching the manifest icon.
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>';

function draftDialog(ui: PluginUi, note: NoteDocument, draft: string, signal: AbortSignal, load: boolean, locale: Locale) {
  const title = t(locale, load ? "dialog.loadSavedTitle" : "dialog.copyDraftTitle");
  const dialog = ui.openDialog({ title, content(container, childSignal) {
    const doc = container.ownerDocument;
    const body = doc.createElement("div"); body.className = "lh-session-notes-recovery";
    const heading = doc.createElement("h2"); heading.textContent = title;
    const description = doc.createElement("p");
    description.textContent = t(locale, load ? "dialog.loadSavedDescription" : "dialog.copyDraftDescription");
    const source = doc.createElement("textarea"); source.readOnly = true; source.value = draft;
    source.setAttribute("aria-label", t(locale, "dialog.draftAriaLabel"));
    body.append(heading, description, source);
    if (load) ui.mountButton(body, { label: t(locale, "dialog.replaceDraft"), variant: "destructive", onClick() {
      dialog.dispose();
      return note.loadSaved(draft);
    } }, { signal: childSignal });
    container.append(body);
    return () => body.remove();
  } }, { signal });
}

function mountNotes(container: HTMLElement, ui: PluginUi, note: NoteDocument, signal: AbortSignal,
  getLocale: () => Locale) {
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
  let editor: ReturnType<typeof mountEditor> | undefined;
  const win = doc.defaultView;
  let focusRequest: { lifetime: AbortController; frame?: number } | undefined;
  const cancelFocus = () => {
    if (!focusRequest) return;
    if (focusRequest.frame !== undefined) win?.cancelAnimationFrame(focusRequest.frame);
    focusRequest.lifetime.abort();
    focusRequest = undefined;
  };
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
  let current: DocumentState | undefined;
  const button = (id: string, label: string, disabled: boolean, onClick: PluginButtonProps["onClick"]) => {
    const existing = buttons.get(id);
    if (existing) existing.update({ label, disabled, onClick });
    else buttons.set(id, ui.mountButton(controls, { label, disabled, onClick, variant: "outline", size: "sm" }, { signal }));
  };
  const update = (state: DocumentState) => {
    if (signal.aborted || disposed) return;
    const locale = getLocale();
    current = state;
    if (reset !== state.reset) { editor?.dispose(); editor = undefined; reset = state.reset; }
    if (state.text !== null) {
      if (editor) editor.update(state.text);
      else editor = mountEditor(surface, ui, state.text, signal, text => note.edit(text), locale);
      focusWhenReady();
    }
    const error = state.error;
    if (error?.kind === "read") cancelFocus();
    const conflict = error?.kind === "conflict";
    const conflictText = conflict
      ? error.loadError !== undefined
        ? t(locale, "error.conflictLoadFailed", { conflict: t(locale, "error.conflict"), detail: error.loadError })
        : t(locale, "error.conflict")
      : "";
    const notice = conflict
      ? (copied !== null && copied === state.text ? t(locale, "status.draftCopied", { message: conflictText }) : conflictText)
      : error ? t(locale, error.kind === "read" ? "status.readError" : "status.saveError", { message: error.message }) : "";
    status.hidden = !error;
    if (feedback.textContent !== notice) feedback.textContent = notice;
    const retry = t(locale, error?.kind === "read" ? "button.retryLoad" : "button.retrySave");
    const ids = conflict ? ["copy", "load"] : error ? ["retry"] : [];
    for (const [id, handle] of buttons) if (!ids.includes(id)) { handle.dispose(); buttons.delete(id); }
    if (conflict && state.text !== null) {
      const draft = state.text;
      button("copy", t(locale, "button.copyDraft"), state.reloading, async () => {
        try {
          const clipboard = doc.defaultView?.navigator.clipboard;
          if (!clipboard) throw new Error(t(getLocale(), "error.clipboardUnavailable"));
          await clipboard.writeText(draft);
          if (!signal.aborted && current) { copied = draft; update(current); }
        } catch { if (!signal.aborted) draftDialog(ui, note, draft, signal, false, getLocale()); }
      });
      button("load", t(locale, "button.loadSaved"), state.reloading, () => draftDialog(ui, note, draft, signal, true, getLocale()));
    } else if (error) button("retry", retry, state.saving, () => note.flush().catch(() => { /* Inline feedback reports the failure. */ }));
  };
  const off = note.observe(update);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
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
    refreshLocale() {
      if (disposed || signal.aborted) return;
      editor?.setLocale(getLocale());
      if (current) update(current);
    },
    requestFocus() {
      cancelFocus();
      if (disposed || signal.aborted || current?.error?.kind === "read" || !win) return;
      const lifetime = new AbortController();
      focusRequest = { lifetime };
      const options = { capture: true, signal: lifetime.signal };
      // New learner input supersedes this request; a programmatic focus
      // change (such as the host returning focus after Settings) does not.
      for (const event of ["pointerdown", "keydown"]) doc.addEventListener(event, cancelFocus, options);
      win.addEventListener("blur", cancelFocus, { signal: lifetime.signal });
      focusWhenReady();
    },
  };
}

export function activate(ctx: PluginFrontendContext): void {
  const i18nHost = ctx as unknown as HasI18n;
  let locale: Locale = resolveLocale(i18nHost);
  const getLocale = () => locale;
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
  }, getLocale);
  const earlyFlush = () => { if (document.visibilityState === "hidden") notes.flushPending(); };
  document.addEventListener("visibilitychange", earlyFlush, { signal: ctx.signal });
  window.addEventListener("pagehide", notes.flushPending, { signal: ctx.signal });
  ctx.cleanup(() => window.removeEventListener("beforeunload", beforeUnload));
  const mounts = new WeakMap<PluginSurfaceTarget, NonNullable<ReturnType<typeof mountNotes>>>();
  const liveMounts = new Set<NonNullable<ReturnType<typeof mountNotes>>>();
  const unsubscribeLocale = onLocaleChange(i18nHost, next => {
    if (ctx.signal.aborted || next === locale) return;
    locale = next;
    for (const mount of liveMounts) mount.refreshLocale();
    if (typeof ctx.refreshActions === "function") ctx.refreshActions();
  });
  ctx.cleanup(unsubscribeLocale);
  const panel = ctx.registerSidePanel({
    id: "notes",
    get title() { return t(locale, "panel.title"); },
    mount(container, context) {
      if (context.surface !== "session") return;
      const { sessionId, signal, surfaceTarget } = context;
      const mount = mountNotes(container, ctx.ui, notes(sessionId), signal, getLocale);
      if (!mount) return;
      mounts.set(surfaceTarget, mount);
      liveMounts.add(mount);
      return () => {
        if (mounts.get(surfaceTarget) === mount) mounts.delete(surfaceTarget);
        liveMounts.delete(mount);
        mount.dispose();
      };
    },
  });
  ctx.registerAction({
    id: "open-notes",
    get name() { return t(locale, "action.openNotes"); },
    icon,
    shortcut: { scope: { sessions }, defaultBinding: "mod+shift+n" },
    run(context) {
      if (context.surface !== "session") return;
      const target = context.surfaceTarget;
      panel.open(target);
      // The registered mount is deferred by the host. A restored/already
      // mounted panel is looked up by the same exact page target.
      queueMicrotask(() => mounts.get(target)?.requestFocus());
    },
  });
  ctx.placeAction({ id: "open-notes", actionId: "open-notes", location: "top-bar", sessions: [...sessions], iconOnly: true });
  ctx.registerSelectionAction({
    id: "add-to-notes",
    get name() { return t(locale, "action.addToNotes"); },
    icon,
    otherPluginSessions: true,
    run: selection => notes(selection.sessionId).append(selection.markdown ?? selection.text),
  });
}

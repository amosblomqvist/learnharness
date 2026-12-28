import type { PluginAction, PluginActionContext, PluginFrontendContext, PluginPageWindowRegistration, PluginSettingsSchema, PluginSidePanelContext, PluginSurfaceProps, PluginSurfaceTarget, PluginWidgetHandle } from "learnharness-plugin-api";
import { abortable } from "./abort.ts";
import { exportSheet } from "./capture.ts";
import { acceptedPoseKeys, observedPose, parsePoseResponse } from "./poses.ts";
import { questionOccurrence } from "./reference.ts";
import { colorError, imageScaleError, parseSettings, type Settings } from "./settings.ts";
import { mountSheet, type MountedSheet } from "./sheet.ts";
import { Sheets, type Draft, type SessionSheet } from "./state.ts";
import { appendDrawing } from "./submission.ts";
import { PEN } from "./icons.ts";
import { formatNumber, onLocaleChange, resolveLocale, t, type HasI18n, type Locale } from "./i18n.ts";
import { appPalette, recolorReference } from "./theme.ts";
type SessionAction = Extract<PluginActionContext, { surface: "session" }>;
interface OpenPad {
  session: SessionSheet;
  controller: AbortController;
  handle?: PluginWidgetHandle<PluginSurfaceProps>;
  mounted?: MountedSheet;
  closed: boolean;
}
interface PagePad {
  session: SessionSheet;
  signal: AbortSignal;
  mounted: MountedSheet;
}
export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  const i18nHost = ctx as unknown as HasI18n;
  let locale: Locale = resolveLocale(i18nHost);
  let disposed = false, open: OpenPad | undefined, current: Settings | undefined;
  let pageWindow: PluginPageWindowRegistration | undefined;
  const pagePads = new Map<PluginSurfaceTarget, PagePad>();
  const pendingOpens = new WeakSet<PluginSurfaceTarget>();
  let settings: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  const cleanups: (() => void)[] = [];
  const paletteController = new AbortController();
  let appliedPalette = appPalette().key, paletteTask: Promise<void> | undefined;
  // Associate opaque paths only with a contextual action or a fresh host mount.
  // No route parsing or global-current-session inference is used for targeting.
  const pageSessions = new Map<string, string>();
  // Everything the host reads from this plugin: the Draw label (pending),
  // hasPendingInput (pending, plus seenPoses for practice problem targets).
  // Undo/tool shortcut predicates are evaluated at invocation, not on refresh.
  let hostKey: string | undefined;
  const sheets = new Sheets(reason => {
    if (disposed || ctx.signal.aborted || reason === "camera" || reason === "tool") return;
    const key = [...sheets.sessions.values()].map(state => `${state.id}:${sheets.pending(state) ? 1 : 0}:${state.draft ? 1 : 0}:` +
      `${state.draft?.strokes.length ? 1 : 0}:${state.seenPoses.size}`).join("|");
    if (key !== hostKey) { hostKey = key; ctx.refreshActions(); ctx.refreshSubmissions(); }
    if (reason === "sheet" && current && [...sheets.sessions.values()].some(state => state.draft && state.draft.palette !== appPalette().key))
      void refreshPalette().catch(report);
  }, state => {
    if (open?.session === state) close(open);
    for (const [target, pad] of pagePads) if (pad.session === state && !pad.signal.aborted) closeOpening(target);
  }, activeInk);
  function livePagePad(target: PluginSurfaceTarget): PagePad | undefined {
    const pad = pagePads.get(target);
    return pad && !pad.signal.aborted ? pad : undefined;
  }
  function closeOpening(target: PluginSurfaceTarget): void {
    pendingOpens.delete(target);
    pageWindow?.close(target);
  }
  function mountPagePad(container: HTMLElement, context: PluginSidePanelContext): void | (() => void) {
    if (disposed || ctx.signal.aborted || context.signal.aborted) return;
    if (context.surface !== "session") throw new Error(t(locale, "error.requiresSessionView"));
    const { sessionId, kind, surfaceTarget: target, signal, view } = context;
    pendingOpens.delete(target);
    if (kind !== "teaching" && kind !== "practice") return;
    const hadState = sheets.sessions.has(sessionId);
    const state = sheets.session(sessionId, kind, locale);
    const path = ctx.app.pathname();
    const mapped = pageSessions.get(path) === sessionId;
    pageSessions.set(path, sessionId);
    sheets.observePoses(state, acceptedPoseKeys(view.messages), !hadState);
    sheets.dropUntouched(state);
    const mounted = mountSheet(container, ctx, sheets, state, view.input, signal);
    if (signal.aborted || disposed) { mounted.dispose(); return; }
    const pad: PagePad = { session: state, signal, mounted };
    pagePads.set(target, pad);
    const release = () => {
      mounted.dispose();
      if (pagePads.get(target) !== pad) return;
      pagePads.delete(target);
      // Host close and page departure both abort content. Neither is authority
      // to dispose a registered opening here: navigation must retain its pin.
      queueMicrotask(() => {
        if (!disposed && ![...pagePads.values()].some(other => other.session === state && !other.signal.aborted)) sheets.dropUntouched(state);
      });
    };
    signal.addEventListener("abort", release, { once: true });
    if (!mapped && sheets.pending(state)) ctx.refreshActions();
    return () => { signal.removeEventListener("abort", release); release(); };
  }
  function close(pad: OpenPad): void {
    if (pad.closed) return;
    pad.closed = true;
    if (open === pad) open = undefined;
    pad.mounted?.dispose(); pad.controller.abort(); pad.handle?.dispose();
    sheets.dropUntouched(pad.session);
  }
  function toggle(context: SessionAction): void {
    if (context.kind !== "teaching" && context.kind !== "practice") return;
    if (!context.view) throw new Error(t(locale, "error.missingSessionView"));
    if (pageWindow) {
      const target = context.surfaceTarget;
      if (pendingOpens.has(target) || livePagePad(target)) closeOpening(target);
      else {
        pendingOpens.add(target);
        try { pageWindow.open(target); }
        catch (error) { pendingOpens.delete(target); throw error; }
      }
      return;
    }
    const hadState = sheets.sessions.has(context.sessionId);
    const state = sheets.session(context.sessionId, context.kind, locale);
    const wasOpen = open?.session === state;
    pageSessions.set(ctx.app.pathname(), state.id);
    sheets.observePoses(state, acceptedPoseKeys(context.view.messages), !hadState);
    if (wasOpen) { if (open?.session === state) close(open); return; }
    if (open) close(open);
    // Acceptance can empty a sheet while it is closed. Apply the same empty-
    // sheet policy as close before deciding whether this mount needs a reference.
    sheets.dropUntouched(state);
    const pad: OpenPad = { session: state, controller: new AbortController(), closed: false };
    open = pad;
    try {
      pad.handle = ctx.ui.openSurface(context.surfaceTarget, {
        title: t(locale, "windowTitle"), background: "opaque",
        content(container, signal) {
          if (pad.closed || signal.aborted) return;
          const mounted = mountSheet(container, ctx, sheets, state, context.view.input, signal);
          pad.mounted = mounted;
          return () => {
            mounted.dispose();
            // Content mounts can be replayed by the host (e.g. development
            // StrictMode). Only the latest, genuinely departed mount owns close.
            queueMicrotask(() => {
              if (pad.mounted !== mounted) return;
              pad.mounted = undefined;
              close(pad);
            });
          };
        },
        onClose: () => close(pad),
      }, { signal: pad.controller.signal });
      if (pad.closed) pad.handle.dispose();
    } catch (error) { close(pad); throw error; }
  }
  const action: PluginAction = {
    id: "draw", icon: PEN,
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+d" },
    // A readonly string accessor uses the mapping established at action/mount
    // time; no state capture occurs in disabled/render-time predicates.
    get name() {
      const id = pageSessions.get(ctx.app.pathname());
      const state = id ? sheets.sessions.get(id) : undefined;
      return state && sheets.pending(state) ? t(locale, "action.drawUnsent") : t(locale, "action.draw");
    },
    run(context) { if (context.surface === "session") toggle(context); },
  };
  function editingPad(context: PluginActionContext): MountedSheet | undefined {
    if (disposed || ctx.signal.aborted || context.surface !== "session") return;
    const mounted = livePagePad(context.surfaceTarget)?.mounted ??
      (open?.session.id === context.sessionId && open.session.kind === context.kind ? open.mounted : undefined);
    return mounted?.canUseEditingShortcuts() ? mounted : undefined;
  }
  const undoAction: PluginAction = {
    id: "undo",
    get name() { return t(locale, "action.undo"); },
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+z" },
    disabled: context => !editingPad(context)?.canUndo(),
    run(context) { editingPad(context)?.undo(); },
  };
  const toggleToolsAction: PluginAction = {
    id: "toggle-pen-eraser",
    get name() { return t(locale, "action.togglePenEraser"); },
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+e" },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.togglePenEraser(); },
  };
  const penEraserActions: PluginAction[] = ([
    ["pen", "action.pen"], ["eraser", "action.eraser"],
  ] as const).map(([id, nameKey]) => ({
    id,
    get name() { return t(locale, nameKey); },
    shortcut: { scope: { views: ["drawing-pad"] } },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.selectTool(id); },
  }));
  const handAction: PluginAction = {
    id: "hand",
    get name() { return t(locale, "action.hand"); },
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+h" },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.selectTool("hand"); },
  };
  // One-key shortcuts, so they are limited to the pad itself.
  const zoomActions: PluginAction[] = ([
    ["zoom-out", "action.zoomOut", "-", "zoomOut"],
    ["zoom-in", "action.zoomIn", "=", "zoomIn"],
    ["zoom-reset", "action.zoomReset", "0", "resetZoom"],
  ] as const).map(([id, nameKey, defaultBinding, method]) => ({
    id,
    get name() { return t(locale, nameKey); },
    // Holding a step key keeps stepping.
    shortcut: { scope: { views: ["drawing-pad"] }, defaultBinding, repeat: method !== "resetZoom" },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.[method](); },
  }));
  const rows = (value: Settings): PluginSettingsSchema["rows"] => [...([
    { key: "darkInkColor", label: t(locale, "settings.darkInkColor.label") },
    { key: "lightInkColor", label: t(locale, "settings.lightInkColor.label") },
  ] as const).map(({ key, label }) => ({
    key, type: "text" as const, label, value: value[key],
    description: t(locale, "settings.inkColor.description"), validate: (input: string) => colorError(input, locale),
    async onChange(color: string) { applySettings(await ctx.call("set-ink-color", { [key]: color })); },
  })), {
    key: "imageScale", type: "number", label: t(locale, "settings.imageScale.label"), value: value.imageScale, min: 0, max: 100,
    description: t(locale, "settings.imageScale.description").replace("2000 × 2000", `${formatNumber(i18nHost, 2000)} × ${formatNumber(i18nHost, 2000)}`).replace("50%", `${formatNumber(i18nHost, 50)}%`),
    validate: (input: number) => imageScaleError(input, locale),
    async onChange(imageScale) { applySettings(await ctx.call("set-image-scale", { imageScale })); },
  }, {
    key: "showQuestion", type: "toggle", label: t(locale, "settings.showQuestion.label"), value: value.showQuestion,
    description: t(locale, "settings.showQuestion.description"),
    onChange: setShowQuestion,
  }];
  async function setShowQuestion(showQuestion: boolean): Promise<void> {
    applySettings(await ctx.call("set-show-question", { showQuestion }));
  }
  function applySettings(value: unknown): void {
    if (disposed || ctx.signal.aborted) return;
    const next = parseSettings(value, locale);
    if (current && next.revision <= current.revision) return;
    current = next; sheets.setImageScale(next.imageScale); sheets.setShowQuestion(next.showQuestion);
    const palette = appPalette();
    sheets.setInkForPalette(activeInk(), palette.key);
    if (palette.key !== appliedPalette || [...sheets.sessions.values()].some(state => state.draft && state.draft.palette !== palette.key))
      void refreshPalette().catch(report);
    if (settings) settings.update({ rows: rows(next) });
    else settings = ctx.registerSettings({ rows: rows(next) });
  }
  function activeInk(): string { return appPalette().mode === "light" ? current!.lightInkColor : current!.darkInkColor; }
  function refreshPalette(): Promise<void> {
    if (paletteTask) return paletteTask;
    paletteTask = (async () => {
      while (!disposed && !ctx.signal.aborted && current) {
        const palette = appPalette();
        const backgrounds = new Map<SessionSheet, { id: number; background: string; backgroundColor: string }>();
        for (const state of sheets.sessions.values()) {
          const draft = state.draft;
          if (draft && draft.palette !== palette.key) backgrounds.set(state, { id: draft.id, ...await repaint(draft) });
        }
        if (disposed || ctx.signal.aborted) return;
        if (palette.key !== appPalette().key) continue;
        appliedPalette = palette.key;
        sheets.setPalette(activeInk(), palette.key, backgrounds);
        if (palette.key === appPalette().key) return;
      }
    })().finally(() => { paletteTask = undefined; });
    return paletteTask;
  }
  /** Only a question on screen is rendered again. A hidden or failed one is dropped,
   * for the pad to render when shown, so it can never hold up sending ink. */
  async function repaint(draft: Draft): Promise<Pick<Draft, "background" | "backgroundColor">> {
    const signal = paletteController.signal;
    if (sheets.showQuestion && draft.background) {
      try { return await recolorReference(draft, ctx, signal); }
      catch { signal.throwIfAborted(); }
    }
    // Without a reference this only reads the new paper color.
    return recolorReference({ ...draft, reference: undefined }, ctx, signal);
  }
  let settingsRead: Promise<void> = Promise.resolve();
  function refreshSettings(): Promise<void> {
    settingsRead = settingsRead.catch(() => {}).then(async () => {
      if (!disposed && !ctx.signal.aborted) applySettings(await ctx.call("get-settings"));
    });
    return settingsRead;
  }
  async function refreshPoses(state: SessionSheet, signal: AbortSignal): Promise<void> {
    const ticket = ++state.readTicket;
    const value = await abortable(ctx.call("get-session-poses", { sessionId: state.id }), signal);
    signal.throwIfAborted();
    if (disposed || sheets.sessions.get(state.id) !== state || ticket !== state.readTicket) return;
    sheets.observePoses(state, parsePoseResponse(value, state.id, locale));
  }
  const report = (error: unknown) => { if (!disposed && !ctx.signal.aborted) console.error("Drawing Pad resync failed; retaining existing work.", error); };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    paletteController.abort();
    if (open) close(open);
    for (const cleanup of cleanups.splice(0)) cleanup();
    settings?.dispose(); sheets.dispose(); pagePads.clear(); pageSessions.clear();
  };
  ctx.cleanup(dispose);
  cleanups.push(ctx.onNotification(event => {
    if (event.pluginId === ctx.manifest.id && event.topic === "settings-changed") applySettings(event.data);
  }));
  cleanups.push(ctx.onAppEvent(event => {
    if (event.type !== "turn-settled" && event.type !== "record-changed") return;
    const state = sheets.sessions.get(event.chatId);
    if (state?.kind === "practice") void refreshPoses(state, ctx.signal).catch(report);
  }));
  cleanups.push(ctx.onResync(() => {
    void refreshSettings().catch(report);
    for (const state of sheets.sessions.values()) if (state.kind === "practice") void refreshPoses(state, ctx.signal).catch(report);
  }));
  cleanups.push(onLocaleChange(i18nHost, next => {
    if (disposed || ctx.signal.aborted || next === locale) return;
    locale = next;
    if (current && settings) settings.update({ rows: rows(current) });
    ctx.refreshActions();
  }));
  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => { void refreshPalette().catch(report); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    cleanups.push(() => observer.disconnect());
  }
  try {
    await refreshSettings();
    if (disposed || ctx.signal.aborted) return dispose;
    if (typeof ctx.registerPageWindow === "function") {
      const registration = ctx.registerPageWindow({ id: "drawing-pad", get title() { return t(locale, "windowTitle"); }, presentation: "surface", background: "opaque", dockable: true, mount: mountPagePad });
      // Earlier development hosts offered registered windows without close;
      // they cannot toggle a passively restored pad without revealing its tab.
      if (typeof registration.close === "function") {
        pageWindow = registration;
        cleanups.push(() => registration.dispose());
      } else registration.dispose();
    }
    cleanups.push(ctx.registerAction(action));
    cleanups.push(ctx.registerAction(undoAction));
    cleanups.push(ctx.registerAction(toggleToolsAction));
    for (const action of penEraserActions) cleanups.push(ctx.registerAction(action));
    cleanups.push(ctx.registerAction(handAction));
    for (const zoomAction of zoomActions) cleanups.push(ctx.registerAction(zoomAction));
    cleanups.push(ctx.placeAction({ id: "session-draw", actionId: "draw", location: "top-bar", sessions: ["teaching", "practice"], iconOnly: true }));
    cleanups.push(ctx.registerSubmissionInterceptor({
      id: "drawing", priority: 0,
      hasPendingInput(target) {
        const state = sheets.sessions.get(target.sessionId);
        if (!state || !sheets.pending(state)) return false;
        if (state.kind === "practice" && (target.type === "thinking" || target.type === "plugin-problem-submission") &&
          !observedPose(state.seenPoses, target.problem.occurrence)) return false;
        return target.type === "text" || target.type === "thinking" || (target.type === "answer" && target.question.mode === "text");
      },
      async intercept(input, context) {
        const state = sheets.sessions.get(context.sessionId);
        if (!state) return;
        context.signal.throwIfAborted();
        if (open?.session === state) open.mounted?.flush();
        else livePagePad(context.surfaceTarget)?.mounted.flush();
        if (state.kind === "practice") {
          sheets.observePoses(state, acceptedPoseKeys(context.messages));
          await refreshPoses(state, context.signal);
        }
        // Pose reads and palette rendering are asynchronous. Recheck the live
        // palette after the last await, immediately before freezing the attempt.
        do {
          await abortable(refreshPalette(), context.signal);
          paletteController.signal.throwIfAborted();
        } while (appPalette().key !== appliedPalette || (state.draft && state.draft.palette !== appliedPalette));
        context.signal.throwIfAborted();
        const answering = questionOccurrence(context);
        const captured = sheets.capture(state, answering, context.messages);
        if (!captured) return;
        const result = captured.sendImage ? appendDrawing(input, await exportSheet(captured, context.signal, locale)) : input;
        context.signal.throwIfAborted();
        if (state.draft?.id !== captured.draft.id) throw new Error(t(locale, "error.sheetReset"));
        context.onAccepted(() => { if (!disposed && !ctx.signal.aborted) sheets.accepted(captured, answering); });
        return result;
      },
    }));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

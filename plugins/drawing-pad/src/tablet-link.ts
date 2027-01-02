import type { PluginFrontendContext, PluginNotification } from "learnharness-plugin-api";
import type { MountedSheet } from "./sheet.ts";
import type { SessionSheet, Sheets } from "./state.ts";
import type { Stroke } from "./strokes.ts";
import { DEFAULT_TABLET_THEME, newWindow, parseOp, wireDraftId, type PublishMessage, type TabletOp, type TabletStatus, type TabletTheme } from "./tablet-protocol.ts";

/** Read per publish: a theme change repaints the sheet, which publishes it. */
function appTheme(): TabletTheme {
  if (typeof document === "undefined") return DEFAULT_TABLET_THEME;
  const style = getComputedStyle(document.documentElement), read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return { background: read("--background", DEFAULT_TABLET_THEME.background), foreground: read("--foreground", DEFAULT_TABLET_THEME.foreground),
    muted: read("--muted-foreground", DEFAULT_TABLET_THEME.muted), border: read("--border", DEFAULT_TABLET_THEME.border) };
}
export interface OpenTarget { session: SessionSheet; mounted?: MountedSheet }

/** Connects the desktop pad to the tablet companion in the plugin backend.
 * The desktop sheet stays the only writer: it publishes its history to the backend
 * (a splice of the append-only stroke list) and applies the operations a tablet sends. */
export class TabletLink {
  status: TabletStatus | undefined;
  private last: { draftId: number; strokes: readonly Stroke[]; background: string; metaKey: string } | undefined;
  private sentNone = false;
  private needFull = true;
  private running = false;
  private dirty = false;
  private disposed = false;
  private touched = false;
  readonly window = newWindow();
  private readonly acks: string[] = [];
  private readonly off: () => void;
  private readonly listeners = new Set<(status: TabletStatus) => void>();

  constructor(private readonly ctx: PluginFrontendContext, private readonly sheets: Sheets,
    private readonly current: () => OpenTarget | undefined, private readonly report: (error: unknown) => void) {
    this.off = sheets.onChange(reason => { if (reason === "sheet" || reason === "ink") this.publish(); });
  }
  subscribe(listener: (status: TabletStatus) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  get active(): boolean { return !!this.status?.enabled && !!this.status.listening; }

  async refresh(): Promise<void> {
    const status = await this.ctx.call("tablet-status") as TabletStatus;
    this.setStatus(status);
  }
  /** After missed notifications or a restarted backend, which knows nothing about the sheet: send all of it. */
  async resync(): Promise<void> { await this.refresh(); this.needFull = true; this.publish(); }
  private setStatus(status: TabletStatus): void {
    if (this.disposed) return;
    const wasActive = this.active;
    this.status = status;
    // A listener that just (re)started knows nothing about the sheet.
    if (this.active && !wasActive) { this.needFull = true; this.sentNone = false; }
    for (const listener of this.listeners) listener(status);
    if (this.active && !wasActive) this.publish();
  }
  /** The learner used this window's pad: take the tablet back from another window. */
  touch(): void { if (this.active) { this.touched = true; this.publish(); } }
  /** Returns true when the notification belonged to the tablet companion. */
  handleNotification(event: PluginNotification): boolean {
    if (event.pluginId !== this.ctx.manifest.id) return false;
    if (event.topic === "tablet-state") { this.setStatus(event.data as TabletStatus); return true; }
    // Another window closed its pad or came up without one: whoever has a pad open shows it again.
    if (event.topic === "tablet-check") { if (this.current()?.session.draft) { this.needFull = true; this.publish(); } return true; }
    if (event.topic !== "tablet-op") return false;
    let op: TabletOp;
    try { op = parseOp(event.data); } catch (error) { this.report(error); return true; }
    this.apply(op);
    return true;
  }
  /** A tablet's operation, applied through the same Sheets methods the toolbar uses. */
  private apply(op: TabletOp): void {
    const open = this.current(), state = open?.session, draft = state?.draft;
    if (!open || !state || !draft || wireDraftId(this.window, draft.id) !== op.draftId) return;
    if (op.kind === "live") { open.mounted?.paintRemote(op.points, op.reset); return; }
    if (op.kind === "live-cancel") { open.mounted?.cancelRemote(); return; }
    // Acknowledge before the change: updating the sheet publishes synchronously.
    this.acks.push(op.id);
    if (op.kind === "stroke") this.sheets.update(state, [...draft.strokes, op.stroke]);
    else if (op.kind === "undo") this.sheets.undo(state);
    else this.sheets.clear(state);
    this.publish();
  }
  publish(): void {
    if (this.disposed || !this.active) return;
    this.dirty = true;
    if (!this.running) void this.run();
  }
  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.dirty && !this.disposed && this.active) {
        this.dirty = false;
        const built = this.build();
        if (!built) continue;
        this.needFull = false; // Before the call: a resync that arrives during it must stick.
        const result = await this.ctx.call("tablet-publish", built.message) as { resync?: boolean };
        // What was sent, not what the sheet holds now: edits made during the call publish again.
        this.last = built.sent; this.sentNone = !built.sent;
        if (result?.resync) { this.needFull = true; this.dirty = true; }
      }
    } catch (error) { this.needFull = true; this.report(error); }
    finally { this.running = false; }
  }
  private build(): { message: PublishMessage; sent: TabletLink["last"] } | undefined {
    const draft = this.current()?.session.draft;
    if (!draft) return this.sentNone && !this.needFull ? undefined : { message: { kind: "none", window: this.window }, sent: undefined };
    // The tablet shows what the pad shows: no question while Show question is off.
    const background = this.sheets.showQuestion ? draft.background : "";
    const meta = { draftId: wireDraftId(this.window, draft.id), width: background ? draft.width : 0, height: background ? draft.height : 0, pixelRatio: draft.pixelRatio, color: draft.color,
      backgroundColor: draft.backgroundColor, hasBackground: !!background, anchored: draft.anchored, theme: appTheme() };
    const metaKey = JSON.stringify(meta), last = this.last;
    const full = this.needFull || !last || last.draftId !== draft.id || last.background !== background;
    let from = 0;
    if (!full) while (from < last.strokes.length && from < draft.strokes.length && last.strokes[from] === draft.strokes[from]) from++;
    const tail = draft.strokes.slice(from);
    const acks = this.acks.splice(0), touched = this.touched;
    this.touched = false;
    if (!full && !tail.length && from === last.strokes.length && metaKey === last.metaKey && !acks.length && !touched) return undefined;
    return { message: { kind: "sheet", meta, revision: draft.revision, from, tail, total: draft.strokes.length, acks, ...(full ? { background } : {}) },
      sent: { draftId: draft.id, strokes: draft.strokes, background, metaKey } };
  }
  dispose(): void { this.disposed = true; this.off(); this.listeners.clear(); }
}

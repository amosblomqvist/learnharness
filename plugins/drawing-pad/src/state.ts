import type { PluginSubmissionOccurrence } from "learnharness-plugin-api";
import { occurrenceIdentity } from "./poses.ts";
import { DEFAULT_DARK_INK_COLOR, DEFAULT_IMAGE_SCALE } from "./settings.ts";
import type { Reference } from "./reference.ts";
import { endsInClear, inkSignature, visibleStrokes, type Stroke, type Tool } from "./strokes.ts";

export interface Draft {
  id: number;
  revision: number;
  /** Raster of the reference alone; empty until it is shown and rendered. No viewport baked in. */
  background: string;
  backgroundColor: string;
  /** Ink paired with this raster, independent of other pending sheet repaints. */
  color: string;
  /** Original learner-visible content and the palette used for this raster. */
  reference?: Reference;
  /** Which question `reference` shows. */
  question?: PluginSubmissionOccurrence;
  /** Opened for a question: fixes the camera anchor for the sheet's lifetime. */
  anchored: boolean;
  palette?: string;
  width: number;
  height: number;
  pixelRatio: number;
  strokes: Stroke[];
  hasInk: boolean;
}
export interface SessionSheet {
  readonly id: string;
  readonly kind: "teaching" | "practice";
  draft?: Draft;
  tool: Tool;
  toolBeforeZoom: Tool;
  pan: { x: number; y: number };
  zoom: number;
  readonly seenPoses: Set<string>;
  sentSignature: string;
  readTicket: number;
}
export type PublishReason = "sheet" | "ink" | "camera" | "tool";
export interface Capture { session: SessionSheet; draft: Draft; signature: string; color: string; imageScale: number; sendImage: boolean;
  includeQuestion: boolean }

/** Window-owned only. No storage, navigation parsing, or host input reconstruction. */
export class Sheets {
  readonly sessions = new Map<string, SessionSheet>();
  color = DEFAULT_DARK_INK_COLOR;
  imageScale = DEFAULT_IMAGE_SCALE;
  /** Hiding keeps each sheet's question and placement, so ink does not move. */
  showQuestion = false;
  private nextId = 0;
  private readonly listeners = new Set<(reason: PublishReason) => void>();
  private readonly signatures = new WeakMap<Draft, string>();
  constructor(private readonly changed: (reason: PublishReason) => void, private readonly newProblem: (session: SessionSheet) => void,
    private readonly currentColor: () => string = () => this.color) {}
  onChange(listener: (reason: PublishReason) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private publish(reason: PublishReason): void { this.changed(reason); for (const listener of this.listeners) listener(reason); }
  session(id: string, kind: SessionSheet["kind"]): SessionSheet {
    let state = this.sessions.get(id);
    if (!state) {
      state = { id, kind, tool: "pen", toolBeforeZoom: "pen", pan: { x: 0, y: 0 }, zoom: 1, seenPoses: new Set(), sentSignature: "", readTicket: 0 };
      this.sessions.set(id, state);
    }
    if (state.kind !== kind) throw new Error("Drawing session kind changed.");
    return state;
  }
  setColor(color: string): void {
    if (this.color === color && [...this.sessions.values()].every(state => !state.draft || state.draft.color === color)) return;
    this.color = color;
    for (const state of this.sessions.values()) if (state.draft && state.draft.color !== color)
      state.draft = { ...state.draft, color, revision: state.draft.revision + 1 };
    this.publish("sheet");
  }
  /** Accepted preferences can recolor already-current sheets without waiting
   * for unrelated reference work. Older rasters retain their own paired ink. */
  setInkForPalette(color: string, palette: string): void {
    let changed = false;
    for (const state of this.sessions.values()) if (state.draft?.palette === palette && state.draft.color !== color) {
      state.draft = { ...state.draft, color, revision: state.draft.revision + 1 }; changed = true;
    }
    if (changed) this.publish("sheet");
  }
  /** Atomically pair re-rendered reference backgrounds with their matching ink.
   * Merge into the latest draft so work drawn during rasterization is retained. */
  setPalette(color: string, palette: string, backgrounds: ReadonlyMap<SessionSheet, { id: number; background: string; backgroundColor: string }>): void {
    const recolor = this.color !== color;
    let changed = recolor;
    this.color = color;
    for (const state of this.sessions.values()) {
      const draft = state.draft, background = backgrounds.get(state);
      if (!draft) continue;
      const repaint = background?.id === draft.id && draft.palette !== palette;
      if (repaint || (draft.palette === palette && draft.color !== color)) {
        // A repaint that started before the question left the sheet must not bring it back.
        state.draft = { ...draft, color, ...(repaint ? { background: draft.background && background.background,
          backgroundColor: background.backgroundColor, palette } : {}), revision: draft.revision + 1 };
        changed = true;
      }
    }
    if (changed) this.publish("sheet");
  }
  setShowQuestion(showQuestion: boolean): void {
    if (this.showQuestion === showQuestion) return;
    this.showQuestion = showQuestion;
    this.publish("sheet");
  }
  /** Delivery resolution is not a drawing edit and does not trigger practice resends. */
  setImageScale(imageScale: number): void { this.imageScale = imageScale; }
  create(state: SessionSheet, sheet: Omit<Draft, "id" | "revision" | "strokes" | "hasInk" | "color" | "anchored">): Draft {
    const draft = { ...sheet, anchored: !!sheet.reference, color: this.currentColor(), id: ++this.nextId, revision: 0, strokes: [], hasInk: false };
    state.draft = draft;
    state.pan = { x: 0, y: 0 }; state.zoom = 1;
    this.publish("sheet");
    return draft;
  }
  /** Attach a late question picture. Not a drawing edit: an acceptance in flight still applies. */
  setQuestion(state: SessionSheet, id: number, palette: string, raster: Pick<Draft, "background" | "width" | "height">): void {
    const draft = state.draft;
    if (draft?.id !== id || draft.palette !== palette || !draft.reference) return;
    state.draft = { ...draft, background: raster.background, width: raster.width, height: raster.height };
    this.publish("sheet");
  }
  update(state: SessionSheet, strokes: Stroke[]): void {
    if (!state.draft) return;
    state.draft = { ...state.draft, revision: state.draft.revision + 1, strokes, hasInk: visibleStrokes(strokes).length > 0 };
    this.publish("ink");
  }
  setTool(state: SessionSheet, tool: Tool): void { state.tool = tool; this.publish("tool"); }
  /** Box zoom is a one-shot tool: choosing it again, or zooming, returns the one before. */
  toggleBoxZoom(state: SessionSheet): void {
    if (state.tool === "zoom") { this.setTool(state, state.toolBeforeZoom); return; }
    state.toolBeforeZoom = state.tool; this.setTool(state, "zoom");
  }
  /** Camera movement is not a content edit and cannot invalidate an acceptance. */
  setCamera(state: SessionSheet, pan: SessionSheet["pan"], zoom = state.zoom): void { state.pan = pan; state.zoom = zoom; this.publish("camera"); }
  undo(state: SessionSheet): void { if (state.draft?.strokes.length) this.update(state, state.draft.strokes.slice(0, -1)); }
  /** Clear is an Undo-able history entry. Nothing to clear on an empty history or right after a Clear. */
  canClear(state: SessionSheet): boolean { return !!state.draft?.strokes.length && !endsInClear(state.draft.strokes); }
  clear(state: SessionSheet): void { if (this.canClear(state)) this.update(state, [...state.draft!.strokes, { tool: "clear", points: [] }]); }
  /** A sheet left empty or explicitly cleared is dropped, so reopening captures a fresh reference. */
  dropUntouched(state: SessionSheet): void {
    if (state.draft && (!state.draft.strokes.length || endsInClear(state.draft.strokes))) { state.draft = undefined; this.publish("sheet"); }
  }
  signature(state: SessionSheet): string {
    const draft = state.draft;
    if (!draft?.hasInk) return "";
    const cached = this.signatures.get(draft);
    if (cached !== undefined) return cached;
    const ink = inkSignature(draft.strokes, draft.color);
    const signature = ink ? `${draft.id}:${draft.palette ?? ""}:${ink}` : "";
    this.signatures.set(draft, signature);
    return signature;
  }
  pending(state: SessionSheet): boolean {
    const signature = this.signature(state);
    return !!signature && (state.kind === "teaching" || signature !== state.sentSignature);
  }
  /** `answering` is the question or problem being submitted; another one's picture is
   * left out. A plain message has none: in teaching any question still on the sheet
   * is then out of date, while a practice problem stays the subject of follow-ups.
   * `messages` is the session history, which tells occurrences apart. */
  capture(state: SessionSheet, answering?: PluginSubmissionOccurrence, messages: readonly unknown[] = []): Capture | undefined {
    const draft = state.draft;
    if (!draft) return undefined;
    const signature = this.signature(state);
    return { session: state, draft, color: draft.color, imageScale: this.imageScale, signature,
      sendImage: !!signature && (state.kind === "teaching" || signature !== state.sentSignature),
      includeQuestion: this.showQuestion && (answering ? !!draft.question &&
        occurrenceIdentity(messages, draft.question) === occurrenceIdentity(messages, answering) : state.kind === "practice") };
  }
  accepted(captured: Capture, answering?: PluginSubmissionOccurrence): void {
    const state = captured.session;
    if (state.draft?.id !== captured.draft.id) return; // A new problem/sheet supersedes this acceptance.
    if (state.kind === "practice") {
      if (captured.sendImage) { state.sentSignature = captured.signature; this.publish("ink"); }
      return;
    }
    if (state.draft.revision === captured.draft.revision) this.update(state, []);
    // A sent or answered question is no longer current. The anchor stays, so
    // newer and later ink stays put.
    if (state.draft.reference && (captured.sendImage || answering)) {
      state.draft = { ...state.draft, background: "", reference: undefined, question: undefined, revision: state.draft.revision + 1 };
      this.publish("sheet");
    }
  }
  /** Only accepted pose identities count. Conclusion/dismissal never reach this reset. */
  observePoses(state: SessionSheet, poses: readonly string[], baseline = false): boolean {
    if (state.kind !== "practice") return false;
    const latest = poses.at(-1);
    const newLatest = latest !== undefined && !state.seenPoses.has(latest);
    for (const pose of poses) state.seenPoses.add(pose);
    if (!newLatest || baseline) return false;
    state.draft = undefined;
    state.sentSignature = "";
    state.tool = "pen";
    state.pan = { x: 0, y: 0 }; state.zoom = 1;
    this.newProblem(state);
    this.publish("sheet");
    return true;
  }
  dispose(): void { this.sessions.clear(); this.listeners.clear(); }
}

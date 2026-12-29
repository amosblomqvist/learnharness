import type { PluginAction, PluginActionPlacement, PluginSelectionAction } from "learnharness-plugin-api";
import { decodeAudio } from "./bridge-audio.ts";
import { createSpeechPlayer, type PlaybackSlot, type PlayerMedia, type SpeechPlayer } from "./player.ts";
import { codePointLength, normalizeSpokenText } from "./engine/limits.ts";

const SPEAKER = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/></svg>';
const STOP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';

export interface ReadAloudDeps {
  call(method: string, input?: unknown): Promise<unknown>;
  onNotification(listener: (event: { topic: string; data?: unknown }) => void): () => void;
  openSettings(): void;
  placeAction(placement: PluginActionPlacement): () => void;
  /** The activation's one-player slot, shared with question audio. */
  slot: PlaybackSlot;
  audio(): PlayerMedia;
  createURL(blob: Blob): string;
  revokeURL(url: string): void;
}

/** What Read aloud needs from the backend status: listening readiness and the saved model's text limit. */
interface ReadAloudStatus { ready: boolean; maxTextLength?: number }

function readStatus(value: unknown): ReadAloudStatus {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const model = record.model && typeof record.model === "object" ? record.model as Record<string, unknown> : {};
  return { ready: record.ready === true, ...(typeof model.maxTextLength === "number" ? { maxTextLength: model.maxTextLength } : {}) };
}

/**
 * Read aloud: a selection action that speaks the selected tutor text with the listening voice
 * and model, at 1×, with no language (the provider detects it). It plays through the
 * activation's one-player slot, so a new read, or question audio, stops the one before.
 * "Stop reading" appears in the session top bar only while read-aloud audio loads or plays;
 * pressed while loading, it cancels the read before it plays.
 */
export function createReadAloud(deps: ReadAloudDeps) {
  let status: ReadAloudStatus | undefined;
  const unsubscribe = deps.onNotification(event => { if (event.topic === "status-changed") status = readStatus(event.data); });
  // Settles once the saved settings are known; a status that can't be read counts as not set up.
  const loaded = deps.call("get-status").then(value => { status ??= readStatus(value); }, () => {});
  let player: SpeechPlayer | undefined;
  let active = false, scheduled = false, disposed = false;
  let unplaceStop: (() => void) | undefined;
  const stopPlacement: PluginActionPlacement = { id: "stop-reading-top-bar", actionId: "stop-reading", location: "top-bar", sessions: ["teaching", "practice"] };
  const setActive = (next: boolean) => {
    active = next;
    if (scheduled) return;
    scheduled = true;
    // Loading briefly passes through ready before playback starts. Keep the same placement through that transition.
    queueMicrotask(() => {
      scheduled = false;
      if (disposed || active === !!unplaceStop) return;
      if (active) unplaceStop = deps.placeAction(stopPlacement);
      else { unplaceStop?.(); unplaceStop = undefined; }
    });
  };

  const selectionAction: PluginSelectionAction = {
    id: "read-aloud",
    name: "Read aloud",
    ariaLabel: "Read the selection aloud",
    icon: SPEAKER,
    // Counted as the backend counts it. When not set up, the click opens settings instead.
    disabledLabel: selection => status?.ready && status.maxTextLength !== undefined && codePointLength(normalizeSpokenText(selection.text)) > status.maxTextLength ? "Shorten selection" : null,
    async run(selection) {
      await loaded;
      // The learner left the page, or the plugin went, while the saved settings were read.
      if (disposed || selection.signal.aborted) return;
      if (!status?.ready) { deps.openSettings(); return; }
      player?.dispose();
      const current = createSpeechPlayer({
        load: async () => decodeAudio(await deps.call("synthesize", { text: selection.text })),
        audio: deps.audio, createURL: deps.createURL, revokeURL: deps.revokeURL, slot: deps.slot,
        changed: state => { if (player === current) setActive(state.phase === "loading" || state.phase === "playing"); },
        startFailedMessage: "Audio could not start. Select the text and try again.",
      });
      player = current;
      // Audio still on its way when the learner leaves doesn't start; a reading already playing goes on.
      const leave = () => { if (current.state().phase === "loading") current.stop(); };
      selection.signal.addEventListener("abort", leave, { once: true });
      await current.play(1);
      selection.signal.removeEventListener("abort", leave);
      // The player keeps load errors as its state; rejecting shows them in the plugin error report.
      const state = current.state();
      if (player === current && state.phase === "error") throw new Error(state.message ?? "Text-to-speech is unavailable. Try again.");
    },
  };

  const stopAction: PluginAction = {
    id: "stop-reading",
    name: "Stop reading",
    icon: STOP,
    disabled: () => !active,
    run: () => { player?.stop(); },
  };

  return {
    selectionAction, stopAction,
    dispose() {
      unsubscribe();
      const last = player;
      player = undefined;
      active = false;
      disposed = true;
      try { unplaceStop?.(); } finally { unplaceStop = undefined; last?.dispose(); }
    },
  };
}

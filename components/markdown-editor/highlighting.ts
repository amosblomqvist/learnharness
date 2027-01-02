import type { PluginCodeHighlightRange, PluginUi } from "../../src/core/plugin-ui.ts";

export type CodeSource = Readonly<{ text: string; language: string }>;
const keyOf = ({ language, text }: CodeSource) => `${language.length}:${language}${text}`;
const noColors: readonly PluginCodeHighlightRange[] = [];
const maxVisible = 16;
const maxCached = 24;

/** A bounded cache per editor, keyed by complete source and language, never
 * by absolute document position. Only call the host after the learner pauses. */
export function codeHighlighting(highlight: PluginUi["highlightCode"], signal: AbortSignal, repaint: () => void, debounceMs = 180) {
  const cache = new Map<string, readonly PluginCodeHighlightRange[]>();
  let visible = new Map<string, CodeSource>();
  let pending: { key: string; controller: AbortController } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quietUntil = 0;
  let disposed = false;

  function schedule() {
    clearTimeout(timer);
    if (disposed || signal.aborted || pending) return;
    const next = [...visible].find(([key]) => !cache.has(key));
    if (next) timer = setTimeout(() => { void request(...next); }, Math.max(0, quietUntil - Date.now()));
  }

  async function request(key: string, snapshot: CodeSource) {
    const job = pending = { key, controller: new AbortController() };
    let colors = noColors;
    try {
      const result = await highlight(snapshot, { signal: job.controller.signal });
      if (result.status === "highlighted") colors = result.ranges;
    } catch { /* An aborted or unavailable highlighter leaves the source editable. */ }
    if (pending !== job || job.controller.signal.aborted || signal.aborted || disposed) return;
    pending = undefined;
    cache.set(key, colors);
    for (const old of cache.keys()) {
      if (cache.size <= maxCached) break;
      if (!visible.has(old)) cache.delete(old);
    }
    if (colors.length) repaint();
    schedule();
  }

  function dispose() {
    disposed = true;
    clearTimeout(timer);
    pending?.controller.abort();
    pending = undefined;
    cache.clear();
    visible.clear();
    signal.removeEventListener("abort", dispose);
  }
  signal.addEventListener("abort", dispose, { once: true });
  return {
    update(sources: readonly CodeSource[], editing: boolean) {
      if (disposed || signal.aborted) return;
      visible = new Map(sources.slice(0, maxVisible).map(source => [keyOf(source), source]));
      if (pending && !visible.has(pending.key)) {
        pending.controller.abort();
        pending = undefined;
      }
      if (editing) quietUntil = Date.now() + debounceMs;
      schedule();
    },
    get(source: CodeSource) { return cache.get(keyOf(source)) ?? noColors; },
    dispose,
  };
}

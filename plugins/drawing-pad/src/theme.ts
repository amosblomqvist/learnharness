import type { PluginFrontendContext } from "learnharness-plugin-api";
import { captureBackground } from "./capture.ts";
import { captureKey, recallCapture, rememberCapture } from "./recent.ts";
import { mountReference } from "./reference.ts";
import type { Draft } from "./state.ts";

// Read the selected app palette, not the operating system's color preference.
const colors = ["--background", "--foreground", "--muted-foreground", "--border", "--lh-ink-strong", "--lh-ink-italic",
  "--lh-ink-code", "--lh-accent", "--card", "--lh-error", "--lh-success", "--lh-warning"];
export function appPalette(): { key: string; mode: "dark" | "light" } {
  const root = typeof document === "undefined" ? undefined : document.documentElement;
  const mode = root?.classList.contains("light") ? "light" : "dark";
  const style = root ? getComputedStyle(root) : undefined;
  return { mode, key: JSON.stringify([mode, ...colors.map(name => style?.getPropertyValue(name).trim() ?? "")]) };
}

/** Repaint only the saved original reference, never the current session input.
 * Offscreen mounts are temporary; the sheet's dimensions and camera stay fixed. */
export async function recolorReference(draft: Draft, ctx: PluginFrontendContext, signal: AbortSignal, session: string): Promise<Pick<Draft, "background" | "backgroundColor">> {
  const root = document.createElement("div"); root.className = "drawing-pad-root";
  root.style.cssText = "position:fixed;inset:auto;left:-100000px;top:0;pointer-events:none";
  // The original was laid out inside the session page, whose reading rules
  // (inline math and code that never wraps) are scoped to this attribute.
  root.setAttribute("aria-hidden", "true"); root.setAttribute("data-session-surface", ""); document.body.append(root);
  let mounted: ReturnType<typeof mountReference> | undefined;
  try {
    const backgroundColor = getComputedStyle(root).backgroundColor;
    if (!draft.reference) return { background: "", backgroundColor };
    const frozenSize = { width: draft.width, height: draft.height, pixelRatio: draft.pixelRatio };
    const palette = appPalette().key, key = captureKey(session, draft.reference, palette, backgroundColor, frozenSize);
    let captured = recallCapture(key);
    if (!captured) {
      const reference = document.createElement("div"); reference.className = "drawing-pad-reference";
      reference.style.width = `${draft.width}px`; root.append(reference);
      mounted = mountReference(reference, ctx, draft.reference, signal);
      captured = await captureBackground(reference, mounted.slots, draft.width, draft.height, backgroundColor, signal, frozenSize);
      if (palette === appPalette().key && backgroundColor === getComputedStyle(root).backgroundColor) rememberCapture(key, captured);
    }
    return { background: captured.background, backgroundColor: captured.backgroundColor };
  } finally { mounted?.dispose(); root.remove(); }
}

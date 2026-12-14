import type { PluginFrontendContext } from "learnharness-plugin-api";
import { captureBackground } from "./capture.ts";
import { mountReference } from "./reference.ts";
import type { Draft } from "./state.ts";
import type { Translate } from "learnharness-plugin-api";
import { enDefault } from "./i18n-defaults.ts";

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
export async function recolorReference(draft: Draft, ctx: PluginFrontendContext, signal: AbortSignal): Promise<Pick<Draft, "background" | "backgroundColor">> {
  // i18n seam: scope host-provided translations under this plugin's namespace prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const tr = hostT ? (key: string, values?: Record<string, unknown>) => hostT('pluginDrawingPad.' + key, values) : enDefault;
  const root = document.createElement("div"); root.className = "drawing-pad-root";
  root.style.cssText = "position:fixed;inset:auto;left:-100000px;top:0;pointer-events:none";
  // The original was laid out inside the session page, whose reading rules
  // (inline math and code that never wraps) are scoped to this attribute.
  root.setAttribute("aria-hidden", "true"); root.setAttribute("data-session-surface", ""); document.body.append(root);
  let mounted: ReturnType<typeof mountReference> | undefined;
  try {
    const backgroundColor = getComputedStyle(root).backgroundColor;
    if (!draft.reference) return { background: "", backgroundColor };
    const reference = document.createElement("div"); reference.className = "drawing-pad-reference";
    reference.style.width = `${draft.wrap ?? draft.width}px`; root.append(reference);
    mounted = mountReference(reference, ctx, draft.reference, signal);
    const captured = await captureBackground(reference, mounted.slots, draft.width, draft.height, backgroundColor, signal,
      { width: draft.width, height: draft.height, pixelRatio: draft.pixelRatio }, tr);
    return { background: captured.background, backgroundColor: captured.backgroundColor };
  } finally { mounted?.dispose(); root.remove(); }
}

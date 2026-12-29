import { toSvg } from "html-to-image";
import { abortable, frame } from "./abort.ts";
import { paintInk } from "./strokes.ts";
import { referenceFontCSS } from "./fonts.ts";
import { cloneStyleProperties } from "./clone-styles.ts";
import { exportBounds, exportRaster, referenceBounds } from "./geometry.ts";
import type { Capture, Draft } from "./state.ts";

export function hasVisibleInk(canvas: HTMLCanvasElement): boolean {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not read the drawing canvas.");
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  return pixels.some((value, index) => index % 4 === 3 && value > 0);
}
/** Observe only the plugin-owned reference and generic browser/ARIA readiness.
 * No native dock selectors, private Markdown classes, timer polling or timeouts. */
async function waitForReference(root: HTMLElement, slots: readonly HTMLElement[], signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    let running = false, revision = 0, settled = false;
    const cleanup = () => {
      settled = true; observer.disconnect(); signal.removeEventListener("abort", abort);
      root.removeEventListener("load", schedule, true); root.removeEventListener("error", schedule, true);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const abort = () => fail(signal.reason);
    const check = async () => {
      if (running || settled) return;
      running = true;
      try {
        const before = revision;
        await frame(signal);
        if (slots.some(slot => !slot.hasChildNodes()) || root.querySelector('[aria-busy="true"]')) { running = false; return; }
        await abortable(document.fonts.ready, signal);
        await abortable(Promise.all([...root.querySelectorAll("img")].map(image => image.decode())), signal);
        await frame(signal); await frame(signal);
        running = false;
        if (revision !== before) { schedule(); return; }
        cleanup(); resolve();
      } catch (error) { fail(error); }
    };
    const schedule = () => { if (!settled) void check(); };
    const observer = new MutationObserver(() => { revision++; schedule(); });
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    root.addEventListener("load", schedule, true); root.addEventListener("error", schedule, true);
    signal.addEventListener("abort", abort, { once: true });
    schedule();
  });
}
function overflowRatio(unit: HTMLElement): number {
  if (unit.clientWidth > 0 && unit.scrollWidth > unit.clientWidth + 1) return unit.clientWidth / unit.scrollWidth;
  let box = unit.parentElement!;
  while (!box.clientWidth && box.parentElement) box = box.parentElement;
  const style = getComputedStyle(box);
  const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const width = unit.getBoundingClientRect().width;
  return width > room + 1 ? room / width : 1;
}
/** A formula, code block, table or picture cannot wrap. Shrink one that is wider
 * than its room, as a picture of a scrolled box would cut it off. */
function shrinkWide(root: HTMLElement): void {
  // A display formula's number is laid over the end of its line. Put it in the
  // line when the formula reaches it, so the two stay apart and shrink together.
  for (const tag of root.querySelectorAll<HTMLElement>(".katex-display .katex-tag")) {
    const end = Math.max(...[...tag.parentElement!.querySelectorAll(":scope > .katex-base")].map(base => base.getBoundingClientRect().right));
    if (end < tag.getBoundingClientRect().left) continue;
    tag.style.position = "static"; tag.style.paddingLeft = "1em";
  }
  // The app keeps a formula and the punctuation touching it in one .lh-nobreak group.
  for (const unit of root.querySelectorAll<HTMLElement>(".katex-display, .lh-nobreak, .katex, pre, table, img, svg")) {
    // The parts of a group, formula or drawing shrink with the whole.
    if (unit.parentElement?.closest(".lh-nobreak, .katex, .katex-display, svg")) continue;
    for (let pass = 0; pass < 2; pass++) {
      const ratio = overflowRatio(unit);
      if (ratio >= 1) break;
      unit.style.zoom = String((Number(unit.style.zoom) || 1) * ratio);
    }
  }
}
/** An SVG image fetches a unicode-range font subset only when its first layout
 * meets one of that subset's characters, so that layout falls back to another
 * font. Fonts this page already loaded from the same URLs are ready for it. */
function loadEmbeddedFonts(css: string): Promise<unknown> {
  const sheet = new CSSStyleSheet(); sheet.replaceSync(css);
  return Promise.allSettled([...sheet.cssRules].flatMap(rule =>
    rule instanceof CSSFontFaceRule ? [new FontFace("drawing-pad-reference-font", rule.style.getPropertyValue("src")).load()] : []));
}
export async function captureBackground(root: HTMLElement | undefined, slots: readonly HTMLElement[], width: number, height: number,
  background: string, signal: AbortSignal, frozenSize?: { width: number; height: number; pixelRatio: number }): Promise<Omit<Draft, "id" | "revision" | "strokes" | "hasInk" | "color" | "anchored">> {
  signal.throwIfAborted();
  if (width <= 0 || height <= 0) throw new Error("The drawing sheet is not visible.");
  const pixelRatio = frozenSize?.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
  if (!root) return { background: "", backgroundColor: background, width: 0, height: 0, pixelRatio };
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Drawing is unavailable in this browser.");
  {
    await waitForReference(root, slots, signal);
    const questionWidth = root.clientWidth, questionHeight = root.scrollHeight;
    if (!questionWidth || !questionHeight) throw new Error("The question reference is not visible.");
    let changed = false;
    const observer = new MutationObserver(() => { changed = true; });
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    let svg: string, fontEmbedCSS = "", layoutWidth = 0, svgWidth = 0, svgHeight = 0;
    try {
      do {
        changed = false;
        await waitForReference(root, slots, signal);
        fontEmbedCSS = await referenceFontCSS(root, signal);
        shrinkWide(root); observer.takeRecords();
        // Anything still too wide widens the picture, to be panned to, instead of being cut off.
        layoutWidth = root.clientWidth;
        svgWidth = frozenSize?.width ?? (root.scrollWidth > layoutWidth + 1 ? root.scrollWidth : layoutWidth);
        svgHeight = frozenSize?.height ?? root.scrollHeight;
        svg = await abortable(toSvg(root, { fontEmbedCSS, width: svgWidth, height: svgHeight,
          includeStyleProperties: cloneStyleProperties(window.getComputedStyle(document.documentElement)),
          style: { position: "static", left: "0", top: "0", width: `${layoutWidth}px`, height: `${svgHeight}px`, maxHeight: "none", overflow: "visible" } }), signal);
      } while (changed);
    } finally { observer.disconnect(); }
    await abortable(loadEmbeddedFonts(fontEmbedCSS), signal);
    const image = new Image(); image.src = svg!;
    await abortable(image.decode(), signal);
    // Freeze the reference at the CSS-pixel size it was serialized at. Never fit it to a viewport.
    width = svgWidth; height = svgHeight;
    canvas.width = Math.max(1, Math.round(width * pixelRatio));
    canvas.height = Math.max(1, Math.round(height * pixelRatio));
    context.fillStyle = background; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  }
  signal.throwIfAborted();
  const raster = canvas.toDataURL("image/png");
  if (!raster.startsWith("data:image/png;base64,")) throw new Error("Could not capture the complete question reference.");
  return { background: raster, backgroundColor: background, width, height, pixelRatio };
}
/** Freeze both layers from one immutable attempt snapshot. No toolbar/chrome. */
export async function exportSheet(captured: Capture, signal: AbortSignal): Promise<{ type: "image"; mimeType: "image/png"; data: string }> {
  signal.throwIfAborted();
  const draft = captured.draft;
  const question = captured.includeQuestion ? draft.background : "";
  const bounds = exportBounds(question ? draft.width : 0, question ? draft.height : 0, draft.strokes);
  if (!bounds) throw new Error("No visible ink could be captured. Your drawing has been kept.");
  const raster = exportRaster(bounds, draft.pixelRatio, captured.imageScale);
  const ink = document.createElement("canvas"); ink.width = raster.width; ink.height = raster.height;
  paintInk(ink, bounds.width, bounds.height, draft.strokes, captured.color, { x: -bounds.x, y: -bounds.y });
  if (!hasVisibleInk(ink)) throw new Error("No visible ink could be captured at the export resolution. Your drawing has been kept.");
  const combined = document.createElement("canvas"); combined.width = raster.width; combined.height = raster.height;
  const context = combined.getContext("2d");
  if (!context) throw new Error("Could not export your drawing. Your drawing has been kept.");
  context.fillStyle = draft.backgroundColor; context.fillRect(0, 0, combined.width, combined.height);
  if (question) {
    const image = new Image(); image.src = question;
    await abortable(image.decode(), signal);
    const reference = referenceBounds(draft.width, draft.height);
    const sx = raster.width / bounds.width, sy = raster.height / bounds.height;
    context.setTransform(sx, 0, 0, sy, -bounds.x * sx, -bounds.y * sy);
    context.drawImage(image, reference.x, reference.y, reference.width, reference.height);
    context.resetTransform();
  }
  context.drawImage(ink, 0, 0);
  signal.throwIfAborted();
  const data = combined.toDataURL("image/png").split(",")[1];
  if (!data) throw new Error("Could not encode your drawing. Your drawing has been kept.");
  return { type: "image", mimeType: "image/png", data };
}

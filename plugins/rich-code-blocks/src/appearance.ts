import type { Language } from "./contract.ts";

// Distinct variables retain the original paint when a definition is used by a
// mask, while ordinary visible ink inherits the host's theme Text color.
const NEUTRALS = [
  { color: "rgb(0, 0, 0)", original: "#000000", variable: "--rich-code-blocks-black" },
  { color: "rgb(34, 34, 34)", original: "#222222", variable: "--rich-code-blocks-carbon" },
  { color: "rgb(102, 102, 102)", original: "#666666", variable: "--rich-code-blocks-hydrogen" },
] as const;

const TIKZ_BLUE = { original: "#0000b3", variable: "--rich-code-blocks-tikz-blue" } as const;
const THEME_BLACK = `var(${NEUTRALS[0].variable})`;
const THEME_BLUE = `var(${TIKZ_BLUE.variable})`;
const INK_ON_LIGHT = "var(--rich-code-blocks-ink-on-light)";

/** Theme only a freshly sanitized tree. No model-authored CSS is admitted.
 * TikZ gradients/patterns are intentional artwork, not ordinary neutral ink;
 * SMILES gradients instead carry the bond/atom palette and must follow its ink.
 */
export function prepareInk(svg: SVGSVGElement, language: Language): void {
  const elements = [svg, ...svg.querySelectorAll<SVGElement>("*")];
  const protectedElements = new Set<Element>();
  function inherited(element: Element, name: string, fallback: string): string {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const value = node.getAttribute(name);
      if (!value || ["inherit", "unset"].includes(value.toLowerCase())) continue;
      if (value.toLowerCase() === "currentcolor") {
        if (name === "color") continue;
        return inherited(element, "color", "#000000");
      }
      return value.toLowerCase() === "initial" ? fallback : value;
    }
    return fallback;
  }
  // Capture all original inherited paints BEFORE modifying any ancestor. Mask
  // luminance must not change when visible ink follows theme Text. Freezing
  // paint-server inheritance also preserves authored gradients and patterns.
  const protectedRoots = elements.filter(element => element.localName === "mask" ||
    (language !== "smiles" && ["linearGradient", "radialGradient", "pattern"].includes(element.localName)))
    .map(element => ({ element, color: inherited(element, "color", "#000000"), fill: inherited(element, "fill", "#000000"), stroke: inherited(element, "stroke", "none") }));
  for (const { element, color, fill, stroke } of protectedRoots) {
    protectedElements.add(element);
    for (const child of element.querySelectorAll("*")) protectedElements.add(child);
    element.setAttribute("color", color);
    // currentColor needs the frozen original color, not the transcript ink.
    if (!element.hasAttribute("fill")) element.setAttribute("fill", fill);
    if (!element.hasAttribute("stroke")) element.setAttribute("stroke", stroke);
    for (const neutral of NEUTRALS) element.style.setProperty(neutral.variable, neutral.original);
    if (language === "tikz") element.style.setProperty(TIKZ_BLUE.variable, TIKZ_BLUE.original);
  }
  const parser = svg.ownerDocument.createElement("span").style;
  const palette = language === "smiles" ? NEUTRALS : NEUTRALS.slice(0, 1);
  for (const element of elements) {
    if (protectedElements.has(element)) continue;
    for (const attribute of ["fill", "stroke", "color", "stop-color"]) {
      const paint = element.getAttribute(attribute);
      if (!paint) continue;
      if (language === "tikz" && (attribute === "fill" || attribute === "stroke") && paint.toLowerCase() === TIKZ_BLUE.original) {
        element.setAttribute(attribute, THEME_BLUE);
        continue;
      }
      parser.color = ""; parser.color = paint;
      const canonical = parser.color === "black" ? "rgb(0, 0, 0)" : parser.color;
      const neutral = palette.find(entry => entry.color === canonical);
      if (neutral) element.setAttribute(attribute, `var(${neutral.variable})`);
    }
  }
  // SVG's implicit fill is black, regardless of inherited CSS color.
  if (!svg.hasAttribute("fill")) svg.setAttribute("fill", THEME_BLACK);
}

// Secondary limits for optional, synchronous browser work, not SVG admission
// limits. Over-budget diagrams still render with the ordinary palette.
const MAX_LAYOUT_BYTES = 256 * 1024;
const MAX_LAYOUT_ELEMENTS = 2_400;
const MAX_HIT_TEST_WORK = 100_000;
const GEOMETRY_TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline"]);
const NON_RENDERED = new Set(["defs", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "marker"]);

type Point = { x: number; y: number };
// Chromium's SVG getScreenCTM() and its inverse can be legacy SVGMatrix
// objects: affine coefficients, but no DOMMatrix is2D property.
type SVGScreenMatrix = Pick<DOMMatrixReadOnly, "a" | "b" | "c" | "d" | "e" | "f"> & {
  readonly is2D?: boolean;
  inverse(): SVGScreenMatrix;
};
type Bounds = { left: number; top: number; right: number; bottom: number };
type Layer = Bounds & {
  // A <use> is an uncertain backdrop: its bounds can veto a match but cannot
  // establish what is painted by the referenced graphics.
  shape?: SVGGeometryElement;
  matrix?: SVGScreenMatrix;
  inverse?: SVGScreenMatrix;
  light: boolean;
  hitCost: number;
};
type Paint = { fill: string; stroke: string; opacity: number; fillOpacity: number; clipped: boolean; reused: boolean };
const DEFAULT_PAINT: Paint = { fill: "#000000", stroke: "none", opacity: 1, fillOpacity: 1, clipped: false, reused: false };

function inheritedPaint(element: SVGElement, name: string, parent: string, initial: string): string {
  const raw = element.getAttribute(name)?.toLowerCase();
  if (!raw || raw === "inherit" || raw === "unset") return parent;
  return raw === "initial" ? initial : raw;
}

function opacity(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  if (!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?%?$/i.test(value)) return NaN;
  const n = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : NaN;
}

function isLightFill(fill: string, parser: CSSStyleDeclaration): boolean {
  // Only the plugin's real blue substitution counts as brightened; do not
  // resolve contextual CSS paints (like currentColor) against the probe.
  if (fill === THEME_BLUE || fill === "white") return true;
  parser.color = ""; parser.color = fill;
  const rgb = /^rgb\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\s*\)$/.exec(parser.color);
  if (!rgb) return false;
  const linear = (channel: string) => {
    const s = Number(channel) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(rgb[1]!) + 0.7152 * linear(rgb[2]!) + 0.0722 * linear(rgb[3]!);
  return (luminance + 0.05) / 0.05 >= 4.5;
}

function transform(matrix: SVGScreenMatrix, x: number, y: number): Point {
  return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
}

function finiteMatrix(matrix: SVGScreenMatrix): boolean {
  return (!("is2D" in matrix) || matrix.is2D === true) &&
    [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].every(Number.isFinite);
}

/** Optional TikZ contrast pass. Only call with a detached rebuilt tree after
 * ordinary theming and the hard expanded-reference check. The input byte and
 * element caps bound layout; the hit-test budget bounds repeated layer work.
 */
export function prepareTikzInkOnLight(svg: SVGSVGElement, expandedBytes: number): boolean {
  if (expandedBytes > MAX_LAYOUT_BYTES || svg.parentNode !== null || !svg.ownerDocument.body) return false;
  const descendants = svg.querySelectorAll<SVGElement>("*");
  if (descendants.length + 1 > MAX_LAYOUT_ELEMENTS) return false;
  const elements = [svg, ...descendants];
  const usedIds = new Set([...svg.querySelectorAll("use[href]")].map(node => node.getAttribute("href")!.slice(1)));
  const paints = new Map<Element, Paint>();
  const lightFills = new Map<string, boolean>();
  const parser = svg.ownerDocument.createElement("span").style;
  const entries: { element: SVGElement; candidate: boolean; layer: boolean; light: boolean }[] = [];
  let hasLight = false, hasCandidate = false;
  for (const element of elements) {
    const parent = element === svg ? DEFAULT_PAINT : element.parentElement && paints.get(element.parentElement);
    if (!parent || NON_RENDERED.has(element.localName)) continue;
    const paint: Paint = {
      fill: inheritedPaint(element, "fill", parent.fill, "#000000"),
      stroke: inheritedPaint(element, "stroke", parent.stroke, "none"),
      opacity: parent.opacity * opacity(element.getAttribute("opacity"), 1),
      fillOpacity: opacity(element.getAttribute("fill-opacity"), parent.fillOpacity),
      clipped: parent.clipped || (element !== svg && element.localName === "svg") || element.hasAttribute("clip-path") || element.hasAttribute("mask"),
      // A geometry-specific override on a <use> target would also follow it to
      // unrelated positions. Keep the ordinary palette for shared graphics.
      reused: parent.reused || usedIds.has(element.id),
    };
    paints.set(element, paint);
    const tag = element.localName;
    const use = tag === "use";
    if (paint.opacity === 0 || (!use && (paint.fillOpacity === 0 || paint.fill === "none" || paint.fill === "transparent"))) continue;
    const geometry = GEOMETRY_TAGS.has(tag);
    const layer = use || geometry;
    // TikZ emits drawn shapes as paths; its fraction rules are thin rects.
    // Don't mistake arbitrary filled black artwork for neutral label ink.
    const candidate = !paint.reused && !paint.clipped && paint.opacity === 1 && paint.fillOpacity === 1 && paint.fill === THEME_BLACK &&
      (tag === "text" || (tag === "rect" && paint.stroke === "none"));
    let light = false;
    if (geometry && paint.opacity === 1 && paint.fillOpacity === 1 && !paint.clipped && paint.fill !== THEME_BLACK) {
      if (!lightFills.has(paint.fill)) lightFills.set(paint.fill, isLightFill(paint.fill, parser));
      light = lightFills.get(paint.fill)!;
    }
    if (candidate || layer) entries.push({ element, candidate, layer, light });
    hasLight ||= light;
    hasCandidate ||= candidate;
  }
  if (!hasLight || !hasCandidate) return false;

  const matches = new Set<Element>();
  const probe = svg.ownerDocument.createElement("div");
  probe.className = "rich-code-blocks rich-code-blocks--rendered";
  probe.dataset.language = "tikz";
  probe.setAttribute("aria-hidden", "true");
  probe.setAttribute("inert", "");
  probe.style.cssText = "position:fixed;left:-99999px;top:-99999px;visibility:hidden;pointer-events:none;";
  try {
    probe.append(svg);
    svg.ownerDocument.body.append(probe);
    const layers: Layer[] = [];
    let remaining = MAX_HIT_TEST_WORK;
    let hasEarlierLight = false;
    function backdropAt(point: Point): Layer | undefined {
      for (let i = layers.length - 1; i >= 0; i--) {
        if (--remaining < 0) throw new Error("TikZ contrast work limit");
        const layer = layers[i]!;
        if (point.x < layer.left || point.x > layer.right || point.y < layer.top || point.y > layer.bottom) continue;
        if (!layer.shape || !layer.matrix) return undefined;
        layer.inverse ??= layer.matrix.inverse();
        if (!finiteMatrix(layer.inverse)) return undefined;
        remaining -= layer.hitCost;
        if (remaining < 0) throw new Error("TikZ contrast work limit");
        if (layer.shape.isPointInFill(transform(layer.inverse, point.x, point.y))) return layer.light ? layer : undefined;
      }
    }
    for (const { element, candidate, layer, light } of entries) {
      if (element.localName === "use") {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        if (right > left || bottom > top) layers.push({ left, top, right, bottom, light: false, hitCost: 0 });
        continue;
      }
      if (!layer && !(candidate && hasEarlierLight)) continue;
      const graphic = element as SVGGraphicsElement;
      const { x, y, width, height } = graphic.getBBox();
      const matrix = graphic.getScreenCTM();
      if (!matrix || !finiteMatrix(matrix) || ![x, y, width, height].every(Number.isFinite) || !(width > 0 && height > 0)) continue;
      const x1 = x + width, y1 = y + height;
      if (candidate && hasEarlierLight && (element.localName === "text" || Math.max(width, height) >= 4 * Math.min(width, height))) {
        const cx = x + width / 2, cy = y + height / 2;
        const center = backdropAt(transform(matrix, cx, cy));
        if (center) {
          const ends = element.localName === "text" || width >= height
            ? [transform(matrix, x, cy), transform(matrix, x1, cy)]
            : [transform(matrix, cx, y), transform(matrix, cx, y1)];
          if (ends.every(point => backdropAt(point) === center)) matches.add(element);
        }
      }
      if (layer) {
        const corners = [transform(matrix, x, y), transform(matrix, x1, y), transform(matrix, x, y1), transform(matrix, x1, y1)];
        layers.push({
          left: Math.min(...corners.map(p => p.x)) - 1e-6, right: Math.max(...corners.map(p => p.x)) + 1e-6,
          top: Math.min(...corners.map(p => p.y)) - 1e-6, bottom: Math.max(...corners.map(p => p.y)) + 1e-6,
          shape: element as SVGGeometryElement, matrix, light,
          hitCost: 4 + Math.ceil((element.getAttribute("d") ?? element.getAttribute("points") ?? "").length / 128),
        });
        hasEarlierLight ||= light;
      }
    }
  } catch {
    // Fail closed on unsupported measurement or budget exhaustion. Commit no
    // partial classifications; the already themed SVG is still usable.
    return false;
  } finally {
    svg.remove();
    probe.remove();
  }
  if (matches.size === 0) return false;
  for (const element of matches) element.setAttribute("fill", INK_ON_LIGHT);
  for (const span of svg.querySelectorAll("tspan")) {
    const text = span.closest("text");
    if (text && matches.has(text) && span.getAttribute("fill") === THEME_BLACK && paints.get(span)?.reused === false) {
      span.setAttribute("fill", INK_ON_LIGHT);
    }
  }
  return true;
}
